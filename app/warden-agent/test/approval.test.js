import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db, kvs } from "./kvs-memory.js";
import { addIssue, jira, reset, world } from "./jira-memory.js";

vi.mock("@forge/kvs", () => import("./kvs-memory.js"));
vi.mock("../src/jira.js", async () => (await import("./jira-memory.js")).jira);
vi.mock("../src/graph.js", () => ({ linkedGoals: vi.fn(async () => ({ ok: true, goals: [] })), protectedMatch: vi.fn() }));

const { approve, decline, guardedWrite, receiptText, runIdFor, undo } = await import("../src/guard.js");
const { defaultMandate } = await import("../src/policy/defaults.js");
const { getApproval, getLedgerEntry, issueHistory, listLedger, listPending, recentUsage, saveApproval, updateLedger } = await import("../src/store.js");

const setMandate = (over = {}) => db.set("mandate:default", { ...defaultMandate(), projects: ["PAY"], ...over });
const write = (kind, issueKey, args, accountId = "agent-user") => guardedWrite({ kind, issueKey, args, accountId, source: "rovo", cloudId: "site" });
const move = (issueKey, toStatus) => write("transition", issueKey, { toStatus });
const codes = (entry) => entry.verdict.reasons.map((r) => r.code);

/** An error as the Jira helpers throw it: with the HTTP status when Jira answered, without one when it did not. */
const jiraError = (status, message = `Jira answered ${status}`) => Object.assign(new Error(message), status ? { status } : {});

/** Makes every storage write to a key that starts with `prefix` fail, until the returned function is called. */
function breakStorage(prefix) {
  const set = kvs.set;
  const spy = vi.spyOn(kvs, "set").mockImplementation(async (key, ...rest) => {
    if (key.startsWith(prefix)) throw new Error("storage is down");
    return set(key, ...rest);
  });
  return () => spy.mockRestore();
}

/** A change that waits for a person: moving PAY-4 to Done. */
const hold = async () => {
  const entry = await move("PAY-4", "Done");
  return { entry, id: entry.approvalId };
};

/** An approval whose run is cut off in the middle of the Jira write: Jira never answers. */
async function approveAndCutOff(id, by) {
  jira.runTransition.mockImplementationOnce(() => new Promise(() => {}));
  approve(id, by).catch(() => {});
  await vi.waitFor(() => expect(jira.runTransition).toHaveBeenCalled(), { interval: 5 });
}

beforeEach(() => {
  vi.clearAllMocks();
  db.clear();
  reset();
  setMandate();
});

afterEach(() => vi.useRealTimers());

describe("a guarded write", () => {
  it("clears, writes once and records what happened", async () => {
    const entry = await move("pay-1", "in progress");
    expect(entry).toMatchObject({ status: "executed", issueKey: "PAY-1", change: "Status: To Do → In Progress", result: { status: "In Progress" } });
    expect(world.writes).toEqual(["PAY-1 transition 2"]);
    expect(await getLedgerEntry(entry.id)).toEqual(entry);
  });

  it("judges the status the issue would land in, not the name of the button", async () => {
    const resolve = await move("PAY-1", "Resolve");
    expect(resolve.status).toBe("pending");
    expect(resolve.change).toBe("Status: To Do → Done");
    const ship = await move("PAY-2", "Ship it");
    expect(codes(ship)).toEqual(["SENSITIVE_STATUS"]);
    expect(ship.verdict.reasons[0].message).toMatch(/Released counts as Done/);
    expect(world.writes).toEqual([]);
  });

  it("holds lowering a Highest priority, not only raising to it", async () => {
    addIssue("PAY-1", { priority: "Highest" });
    expect(codes(await write("set_priority", "PAY-1", { priority: "Low" }))).toEqual(["SENSITIVE_PRIORITY"]);
  });

  it("keeps the limits when many writes arrive at the same moment", async () => {
    setMandate({ holdAboveRun: 100, limits: { perRun: 10, perHour: 20, perDay: 60 } });
    const entries = await Promise.all(Array.from({ length: 30 }, (_, i) => move(`PAY-${i + 1}`, "In Progress")));
    expect(world.writes).toHaveLength(10);
    expect(entries.filter((e) => e.status === "executed")).toHaveLength(10);
    expect(entries.filter((e) => codes(e).includes("RUN_LIMIT"))).toHaveLength(20);
    expect(await recentUsage(new Date())).toHaveLength(10);
  });

  it("gives the slot back and says FAILED when Jira refuses the change with a 4xx", async () => {
    jira.runTransition.mockRejectedValueOnce(jiraError(403));
    const entry = await move("PAY-1", "In Progress");
    expect(entry).toMatchObject({ status: "failed", error: "Jira answered 403" });
    expect(receiptText(entry)).toMatch(/^Warden verdict for PAY-1: FAILED/);
    expect(await recentUsage(new Date())).toHaveLength(0);
  });

  it.each([
    ["a 500", jiraError(500)],
    ["a network error", jiraError(undefined, "fetch failed")],
  ])("keeps the slot and says UNKNOWN when Jira gives no clear answer (%s)", async (_name, error) => {
    jira.runTransition.mockRejectedValueOnce(error);
    const entry = await move("PAY-1", "In Progress");
    expect(entry).toMatchObject({ status: "interrupted", error: error.message });
    expect(receiptText(entry)).toMatch(/^Warden verdict for PAY-1: UNKNOWN[\s\S]*Do not repeat it/);
    expect(await getLedgerEntry(entry.id)).toMatchObject({ status: "interrupted" });
    expect(await recentUsage(new Date())).toHaveLength(1);
  });

  it("does not touch Jira when the decision cannot be recorded", async () => {
    const { kvs } = await import("./kvs-memory.js");
    const set = kvs.set;
    kvs.set = async (key, ...rest) => {
      if (key.startsWith("ledger:")) throw new Error("storage is down");
      return set(key, ...rest);
    };
    await expect(move("PAY-1", "In Progress")).rejects.toThrow(/it was not made/);
    kvs.set = set;
    expect(world.writes).toEqual([]);
    expect(await recentUsage(new Date())).toHaveLength(0);
  });

  it("says so when there is nothing to change or no such step, without using the budget", async () => {
    expect(codes(await move("PAY-1", "To Do"))).toEqual(["ALREADY_SET"]);
    expect(codes(await move("PAY-1", "Back to start"))).toEqual(["ALREADY_SET"]);
    expect(codes(await move("PAY-1", "Nowhere"))).toEqual(["UNKNOWN_STATUS"]);
    expect(codes(await write("assign", "PAY-1", { assignee: "nobody" }))).toEqual(["UNKNOWN_USER"]);
    expect(await recentUsage(new Date())).toHaveLength(0);
  });

  it("reports the broken rule even when the request itself makes no sense", async () => {
    addIssue("PAY-1", { labels: ["security"] });
    expect(codes(await move("PAY-1", "Nowhere"))).toEqual(["BLOCKED_LABEL"]);
  });

  it("sets a priority by its id, in the site's name for it, and lists the priorities when there is no such one", async () => {
    const raised = await write("set_priority", "PAY-1", { priority: " high " });
    expect(raised).toMatchObject({ status: "executed", args: { priority: "High", priorityId: "2" }, change: "Priority: Medium → High" });
    expect(jira.setPriority).toHaveBeenCalledWith("PAY-1", "2");
    const unknown = await write("set_priority", "PAY-2", { priority: "Urgent" });
    expect(codes(unknown)).toEqual(["UNKNOWN_PRIORITY"]);
    expect(unknown.verdict.reasons[0].message).toMatch(/Available: Highest, High, Medium, Low, Lowest/);
    expect(await recentUsage(new Date())).toHaveLength(1);
  });

  it("refuses text that is not one issue key, never asks Jira about it, and keeps it out of any issue's history", async () => {
    for (const key of ["PAY-1:0", "PAY-1, PAY-2", "https://example.atlassian.net/browse/PAY-1", "PAY-1\nPAY-2", "PAY"]) {
      const entry = await move(key, "In Progress");
      expect(entry).toMatchObject({ status: "failed" });
      expect(codes(entry)).toEqual(["NOT_AN_ISSUE_KEY"]);
    }
    expect(jira.issueFacts).not.toHaveBeenCalled();
    expect(world.writes).toEqual([]);
    expect(await issueHistory("PAY-1")).toEqual([]);
    expect(codes(await move("PAY-999", "In Progress"))).toEqual(["ISSUE_UNREADABLE"]);
    expect(await issueHistory("PAY-999")).toEqual([]);
  });

  it("refuses a comment over 5,000 characters, and writes one of exactly 5,000", async () => {
    const long = await write("comment", "PAY-1", { text: "x".repeat(5001) });
    expect(long).toMatchObject({ status: "failed" });
    expect(codes(long)).toEqual(["COMMENT_TOO_LONG"]);
    expect(long.verdict.reasons[0].message).toMatch(/at most 5000 characters; this one has 5001/);
    expect(world.writes).toEqual([]);
    expect(await recentUsage(new Date())).toHaveLength(0);
    expect((await write("comment", "PAY-1", { text: "x".repeat(5000) })).status).toBe("executed");
    expect(jira.addComment).toHaveBeenCalledWith("PAY-1", "x".repeat(5000));
  });

  it("assigns to the one person whose name is exactly what was asked, even when others match in part", async () => {
    world.people.push({ accountId: "alice-jr", displayName: "Alice Adamson", accountType: "atlassian" });
    expect(await write("assign", "PAY-1", { assignee: "Alice Adams" })).toMatchObject({ status: "executed", args: { assigneeId: "alice", assigneeName: "Alice Adams" } });
  });

  it("refuses to guess between people: two with the same name, or a fragment that fits several", async () => {
    world.people.push({ accountId: "alice-b", displayName: "Alice Adams", accountType: "atlassian" }, { accountId: "alina", displayName: "Alina Ko", accountType: "atlassian" });
    const same = await write("assign", "PAY-1", { assignee: "Alice Adams" });
    expect(codes(same)).toEqual(["AMBIGUOUS_USER"]);
    expect(same.verdict.reasons[0].message).toMatch(/matches 2 people: Alice Adams, Alice Adams\. Use the full name or e-mail/);
    const fragment = await write("assign", "PAY-1", { assignee: "Ali" });
    expect(fragment.verdict.reasons[0].message).toMatch(/matches 3 people: Alice Adams, Alice Adams, Alina Ko/);
    expect(world.writes).toEqual([]);
    expect(await recentUsage(new Date())).toHaveLength(0);
  });

  it.each([
    ["a new version", { version: 2 }],
    ["it runs out", { expiresAt: "2020-01-01T00:00:00Z" }],
  ])("refuses the write and gives the slot back when the mandate changes while Jira is read (%s)", async (_name, change) => {
    const real = jira.findTransition.getMockImplementation();
    jira.findTransition.mockImplementationOnce(async (...args) => {
      setMandate(change);
      return real(...args);
    });
    const entry = await move("PAY-1", "In Progress");
    expect(entry.status).toBe("refused");
    expect(codes(entry)).toEqual(["MANDATE_CHANGED"]);
    expect(world.writes).toEqual([]);
    expect(await recentUsage(new Date())).toHaveLength(0);
  });

  it("throws, leaves nothing pending and gives the slot back when a request cannot be saved", async () => {
    const restore = breakStorage("approval:");
    await expect(move("PAY-1", "Done")).rejects.toThrow(/nobody can approve it\. Nothing was changed: storage is down/);
    restore();
    expect(await listPending()).toEqual([]);
    expect(await recentUsage(new Date())).toEqual([]);
    expect((await listLedger()).find((e) => e.issueKey === "PAY-1")).toMatchObject({ status: "failed", error: "storage is down" });
    expect(world.writes).toEqual([]);
    expect((await move("PAY-1", "Done")).status).toBe("pending");
  });

  it("keeps the slot and makes the write when the usage head cannot be saved", async () => {
    const restore = breakStorage("usage:head");
    expect((await move("PAY-1", "In Progress")).status).toBe("executed");
    expect((await move("PAY-2", "In Progress")).status).toBe("executed");
    restore();
    expect(await recentUsage(new Date())).toHaveLength(2);
    expect(world.writes).toHaveLength(2);
  });
});

describe("the approval queue", () => {
  it("keeps one request when the agent asks for the same change again", async () => {
    const first = await move("PAY-1", "Done");
    const second = await move("PAY-1", "Done");
    expect(second).toMatchObject({ id: first.id, repeated: true });
    expect(await listPending()).toHaveLength(1);
  });

  it("counts waiting changes against the limits and gives the slot back when one is declined", async () => {
    setMandate({ limits: { perRun: 2, perHour: 20, perDay: 60 } });
    const first = await move("PAY-1", "Done");
    await move("PAY-2", "Done");
    expect(codes(await move("PAY-3", "Done"))).toEqual(["RUN_LIMIT"]);
    expect(await move("PAY-1", "Done")).toMatchObject({ repeated: true });
    await decline(first.approvalId, "alice");
    expect((await move("PAY-3", "Done")).status).toBe("pending");
    expect(await recentUsage(new Date())).toHaveLength(2);
  });

  it("stops taking requests at the cap, so a long queue is never approved unread", async () => {
    setMandate({ maxPending: 2 });
    await move("PAY-1", "Done");
    await move("PAY-2", "Done");
    const third = await move("PAY-3", "Done");
    expect(third.status).toBe("refused");
    expect(codes(third)).toEqual(["APPROVAL_QUEUE_FULL"]);
  });

  it("keeps the cap when 30 requests that need a person arrive at the same moment", async () => {
    setMandate({ maxPending: 5, holdAboveRun: 100, limits: { perRun: 100, perHour: 100, perDay: 100 } });
    const entries = await Promise.all(Array.from({ length: 30 }, (_, i) => move(`PAY-${i + 1}`, "Done")));
    expect(entries.filter((e) => e.status === "pending")).toHaveLength(5);
    expect(entries.filter((e) => codes(e).includes("APPROVAL_QUEUE_FULL"))).toHaveLength(25);
    expect(await listPending()).toHaveLength(5);
    const usage = await recentUsage(new Date());
    expect(usage).toHaveLength(5);
    expect(usage.every((u) => u.held)).toBe(true);
    expect(world.writes).toEqual([]);
  });

  it("leaves exactly one waiting request when three identical requests arrive at the same moment", async () => {
    const results = await Promise.all([move("PAY-1", "Done"), move("PAY-1", "Done"), move("PAY-1", "Done")]);
    const original = results.filter((r) => r.status === "pending" && !r.repeated);
    expect(original).toHaveLength(1);
    expect(results.filter((r) => r !== original[0]).every((r) => r.id === original[0].id || codes(r).includes("ALREADY_ASKED"))).toBe(true);
    expect(await listPending()).toMatchObject([{ decisionId: original[0].id }]);
    expect(await recentUsage(new Date())).toHaveLength(1);
  });

  it("returns the same request when a change held for LARGE_RUN is asked for again", async () => {
    setMandate({ holdAboveRun: 2, limits: { perRun: 3, perHour: 20, perDay: 60 } });
    await move("PAY-1", "In Progress");
    await move("PAY-2", "In Progress");
    const held = await move("PAY-3", "In Progress");
    expect(codes(held)).toEqual(["LARGE_RUN"]);
    expect(await move("PAY-3", "In Progress")).toMatchObject({ id: held.id, status: "pending", repeated: true });
    expect(codes(await move("PAY-4", "In Progress"))).toEqual(["RUN_LIMIT"]);
    expect(await listPending()).toHaveLength(1);
  });

  it("counts requests that waited over a day with the held ones: one old request and a cap of 2 leave exactly 2 pending", async () => {
    await saveApproval({ id: "apr_old", status: "pending", createdAt: new Date(Date.now() - 30 * 3_600_000).toISOString(), issueKey: "PAY-50", kind: "comment", args: {} });
    setMandate({ maxPending: 2, holdAboveRun: 100, limits: { perRun: 100, perHour: 100, perDay: 100 } });
    const entries = await Promise.all([move("PAY-1", "Done"), move("PAY-2", "Done")]);
    expect(entries.map((e) => e.status).sort()).toEqual(["pending", "refused"]);
    expect(await listPending()).toHaveLength(2);
  });

  it("keeps counting a request after its slot has aged out of the window, and never counts one twice", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    setMandate({ maxPending: 2 });
    expect((await move("PAY-1", "Done")).status).toBe("pending");
    expect((await move("PAY-2", "Done")).status).toBe("pending");
    vi.setSystemTime(Date.now() + 25 * 3_600_000);
    expect(await recentUsage(new Date())).toEqual([]);
    expect(codes(await move("PAY-3", "Done"))).toEqual(["APPROVAL_QUEUE_FULL"]);
  });
});

describe("deciding a held change", () => {
  it("writes once when two people approve at the same moment", async () => {
    const { id, entry } = await hold();
    const results = await Promise.all([approve(id, "alice"), approve(id, "bob")]);
    expect(world.writes).toEqual(["PAY-4 transition 3"]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await getLedgerEntry(entry.id)).toMatchObject({ status: "approved", source: "rovo", verdict: { decision: "hold" }, result: { status: "Done" } });
    expect(await listPending()).toHaveLength(0);
  });

  it("does not write when a decline wins the race", async () => {
    const { id } = await hold();
    await decline(id, "alice");
    expect((await approve(id, "bob")).ok).toBe(false);
    expect(world.writes).toEqual([]);
  });

  it("is only for admins of the site or of the project", async () => {
    const { id } = await hold();
    world.me = "somebody";
    expect((await approve(id, "somebody")).message).toMatch(/Only a Jira admin/);
    expect((await decline(id, "somebody")).ok).toBe(false);
    expect(world.writes).toEqual([]);
    world.me = "lead";
    expect((await approve(id, "lead")).ok).toBe(true);
  });

  it("asks for a second person when the mandate says so", async () => {
    setMandate({ secondPerson: true });
    const { id } = await hold();
    expect((await approve(id, "agent-user")).message).toMatch(/second person/);
    expect((await approve(id, "alice")).ok).toBe(true);
  });

  it("lets the person who asked withdraw the request", async () => {
    const { id } = await hold();
    world.me = "somebody";
    expect((await decline(id, "agent-user")).ok).toBe(true);
  });

  it("refuses when the mandate now forbids the change, even after a hold", async () => {
    const { id } = await hold();
    setMandate({ projects: ["WEB"] });
    expect((await approve(id, "alice")).ok).toBe(false);
    expect(world.writes).toEqual([]);
    expect((await getApproval(id)).status).toBe("refused");
  });

  it("writes nothing when the issue changed while the request waited", async () => {
    const { id } = await hold();
    world.issues["PAY-4"].status = "In Progress";
    expect((await approve(id, "alice")).ok).toBe(false);
    expect(world.writes).toEqual([]);
    expect((await getApproval(id)).status).toBe("stale");
  });

  it("keeps the request waiting when the mandate expired or a limit is used up", async () => {
    const { id } = await hold();
    setMandate({ expiresAt: "2020-01-01T00:00:00Z" });
    expect((await approve(id, "alice")).message).toMatch(/expired/);
    setMandate({ limits: { perRun: 10, perHour: 0, perDay: 10 } });
    expect((await approve(id, "alice")).message).toMatch(/still waiting/);
    setMandate();
    expect((await approve(id, "alice")).ok).toBe(true);
  });

  it("still approves a request that waits when the cap is set to 0 afterwards", async () => {
    const { id } = await hold();
    setMandate({ maxPending: 0 });
    expect((await approve(id, "alice")).ok).toBe(true);
    expect(world.writes).toEqual(["PAY-4 transition 3"]);
  });

  it("does not void a held change of another kind on the same issue when one of them is approved", async () => {
    const raise = await write("set_priority", "PAY-1", { priority: "Highest" });
    const done = await move("PAY-1", "Done");
    expect([raise.status, done.status]).toEqual(["pending", "pending"]);
    expect((await approve(raise.approvalId, "alice")).ok).toBe(true);
    expect((await approve(done.approvalId, "alice")).ok).toBe(true);
    expect(world.issues["PAY-1"]).toMatchObject({ priority: "Highest", status: "Done" });
  });

  it("writes nothing when the issue was moved to another project while the request waited", async () => {
    setMandate({ projects: ["PAY", "WEB"] });
    const { id } = await hold();
    world.issues["PAY-4"] = { ...world.issues["PAY-4"], issueKey: "WEB-9", projectKey: "WEB" };
    expect((await approve(id, "alice")).ok).toBe(false);
    expect(world.writes).toEqual([]);
    expect((await getApproval(id)).status).toBe("stale");
  });

  it("gives the slot back when a request goes stale or Jira refuses the approved change", async () => {
    const stale = await hold();
    world.issues["PAY-4"].status = "In Progress";
    await approve(stale.id, "alice");
    expect(await recentUsage(new Date())).toHaveLength(0);

    const refused = await move("PAY-5", "Done");
    jira.runTransition.mockRejectedValueOnce(jiraError(403));
    expect((await approve(refused.approvalId, "alice")).message).toMatch(/Jira refused the change: Jira answered 403/);
    expect(await getApproval(refused.approvalId)).toMatchObject({ status: "failed", error: "Jira answered 403" });
    expect(await recentUsage(new Date())).toHaveLength(0);
    expect(await listPending()).toHaveLength(0);
  });

  it("closes the request as interrupted and keeps its slot when Jira gives no clear answer", async () => {
    const { id, entry } = await hold();
    jira.runTransition.mockRejectedValueOnce(jiraError(503));
    expect((await approve(id, "alice")).message).toMatch(/Jira did not answer.*Check PAY-4/);
    expect(await getApproval(id)).toMatchObject({ status: "interrupted", error: "Jira answered 503" });
    expect(await getLedgerEntry(entry.id)).toMatchObject({ status: "interrupted" });
    expect(await recentUsage(new Date())).toHaveLength(1);
    expect(await listPending()).toEqual([]);
  });

  it("keeps the run of the request when it is approved, so the per-run limit still counts it", async () => {
    setMandate({ holdAboveRun: 100, limits: { perRun: 2, perHour: 20, perDay: 60 } });
    const first = await move("PAY-1", "Done");
    const second = await move("PAY-2", "Done");
    expect((await approve(first.approvalId, "alice")).ok).toBe(true);
    expect((await approve(second.approvalId, "bob")).ok).toBe(true);
    const usage = await recentUsage(new Date());
    expect(usage.map((u) => u.runId)).toEqual([runIdFor("agent-user"), runIdFor("agent-user")]);
    expect(usage.some((u) => u.held)).toBe(false);
    expect(codes(await move("PAY-3", "In Progress"))).toEqual(["RUN_LIMIT"]);
  });

  it("uses the step that leads to the saved status now, when the old step id leads elsewhere", async () => {
    const { id } = await hold();
    expect((await getApproval(id)).args).toMatchObject({ toStatus: "Done", toStatusId: "12", transitionId: "3" });
    const done = world.workflow.find((t) => t.name === "Resolve").to;
    const released = world.workflow.find((t) => t.name === "Ship it").to;
    world.workflow = [...world.workflow.map((t) => (t.name === "Resolve" ? { ...t, to: released } : t)), { id: "9", name: "Finish", to: done }];
    expect((await approve(id, "alice")).ok).toBe(true);
    expect(world.writes).toEqual(["PAY-4 transition 9"]);
    expect(world.issues["PAY-4"].status).toBe("Done");
  });

  it("keeps the request waiting and writes nothing when Jira no longer offers a step to the status", async () => {
    const { id } = await hold();
    const workflow = world.workflow;
    world.workflow = workflow.filter((t) => t.to.name !== "Done");
    expect((await approve(id, "alice")).message).toMatch(/Jira does not offer that step\. Nothing was written; the request is still waiting/);
    expect(world.writes).toEqual([]);
    expect((await getApproval(id)).status).toBe("pending");
    world.workflow = workflow;
    expect((await approve(id, "alice")).ok).toBe(true);
  });

  it("keeps the request waiting when the mandate changed while it was being approved", async () => {
    const { id } = await hold();
    const real = jira.issueFacts.getMockImplementation();
    jira.issueFacts.mockImplementationOnce(async (...args) => {
      setMandate({ version: 2 });
      return real(...args);
    });
    expect((await approve(id, "alice")).message).toMatch(/The mandate changed a moment ago\. Nothing was written; the request is still waiting/);
    expect(world.writes).toEqual([]);
    expect((await getApproval(id)).status).toBe("pending");
    expect((await approve(id, "alice")).ok).toBe(true);
    expect(world.writes).toEqual(["PAY-4 transition 3"]);
  });
});

describe("a run that is cut off while it writes", () => {
  it("never writes the same approval twice: the next decision closes it as interrupted", async () => {
    const { id, entry } = await hold();
    vi.useFakeTimers({ toFake: ["Date"] });
    await approveAndCutOff(id, "alice");
    expect((await getApproval(id)).status).toBe("pending");
    expect(await getLedgerEntry(entry.id)).toMatchObject({ status: "running", approvedBy: "alice" });
    expect((await approve(id, "bob")).message).toMatch(/already deciding/);
    expect((await decline(id, "bob")).message).toMatch(/already deciding/);

    vi.setSystemTime(Date.now() + 61_000);
    expect((await listLedger()).find((e) => e.id === entry.id).status).toBe("interrupted");
    expect(await approve(id, "bob")).toMatchObject({ ok: false, message: expect.stringMatching(/was cut off.*It was not repeated/) });
    expect(jira.runTransition).toHaveBeenCalledTimes(1);
    expect(world.writes).toEqual([]);
    expect(await getApproval(id)).toMatchObject({ status: "interrupted", decidedBy: "alice" });
    expect(await getLedgerEntry(entry.id)).toMatchObject({ status: "interrupted" });
    expect(await listPending()).toEqual([]);
    expect(await recentUsage(new Date())).toHaveLength(1);
    expect((await decline(id, "bob")).message).toMatch(/already processed/);
  });

  it("closes it the same way when the next person declines, even if the change did land", async () => {
    const { id, entry } = await hold();
    vi.useFakeTimers({ toFake: ["Date"] });
    await approveAndCutOff(id, "alice");
    world.issues["PAY-4"].status = "Done";
    vi.setSystemTime(Date.now() + 61_000);
    expect(await decline(id, "bob")).toMatchObject({ ok: false, message: expect.stringMatching(/was cut off/) });
    expect(await getApproval(id)).toMatchObject({ status: "interrupted" });
    expect(await getLedgerEntry(entry.id)).toMatchObject({ status: "interrupted" });
    expect(jira.runTransition).toHaveBeenCalledTimes(1);
  });

  it("says it was already written when the ledger already shows the approval", async () => {
    const { id, entry } = await hold();
    vi.useFakeTimers({ toFake: ["Date"] });
    await approveAndCutOff(id, "alice");
    await updateLedger(entry, { status: "approved" });
    vi.setSystemTime(Date.now() + 61_000);
    expect(await approve(id, "bob")).toEqual({ ok: false, message: "This request was already approved and written." });
    expect(await getApproval(id)).toMatchObject({ status: "approved", decidedBy: "alice" });
    expect(await getLedgerEntry(entry.id)).toMatchObject({ status: "approved" });
    expect(world.writes).toEqual([]);
  });

  it("lets a decision that was cut off before the write began be taken over after a minute, and not before", async () => {
    const { id } = await hold();
    db.set(`claim:approval:${id}`, { by: "alice", at: new Date(Date.now() - 30_000).toISOString() });
    expect((await approve(id, "bob")).message).toMatch(/already deciding/);
    expect(world.writes).toEqual([]);
    db.set(`claim:approval:${id}`, { by: "alice", at: new Date(Date.now() - 120_000).toISOString() });
    expect((await approve(id, "bob")).ok).toBe(true);
    expect(world.writes).toEqual(["PAY-4 transition 3"]);
  });
});

describe("undo", () => {
  it("puts each kind of change back", async () => {
    const moved = await move("PAY-1", "In Progress");
    const raised = await write("set_priority", "PAY-2", { priority: "High" });
    const assigned = await write("assign", "PAY-3", { assignee: "alice" });
    const comment = await write("comment", "PAY-4", { text: "hello" });
    for (const entry of [moved, raised, assigned, comment]) expect((await undo(entry.id, "admin")).ok).toBe(true);
    expect(world.issues["PAY-1"].status).toBe("To Do");
    expect(world.issues["PAY-2"].priority).toBe("Medium");
    expect(world.issues["PAY-3"].assignee).toBe(null);
    expect(world.writes.at(-1)).toBe("PAY-4 delete comment c1");
    expect(await getLedgerEntry(moved.id)).toMatchObject({ status: "undone", undoneBy: "admin", verdict: { decision: "allow" } });
  });

  it("leaves the issue alone when a person changed it afterwards", async () => {
    const entry = await move("PAY-1", "In Progress");
    world.issues["PAY-1"].status = "Done";
    expect((await undo(entry.id, "admin")).message).toMatch(/left it alone/);
    expect(world.writes).toHaveLength(1);
  });

  it("runs once, and only for the requester or an admin", async () => {
    const entry = await move("PAY-1", "In Progress");
    world.me = "somebody";
    expect((await undo(entry.id, "somebody")).ok).toBe(false);
    const results = await Promise.all([undo(entry.id, "agent-user"), undo(entry.id, "agent-user")]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect((await undo(entry.id, "agent-user")).message).toMatch(/cannot be undone/);
  });

  it("goes back to the old priority by its id", async () => {
    const raised = await write("set_priority", "PAY-2", { priority: "High" });
    expect((await undo(raised.id, "admin")).ok).toBe(true);
    expect(jira.setPriority).toHaveBeenLastCalledWith("PAY-2", "3");
    expect(world.issues["PAY-2"].priority).toBe("Medium");
  });

  it("tells the person when the change was undone but the record could not be updated", async () => {
    const entry = await move("PAY-1", "In Progress");
    const restore = breakStorage("ledger:");
    const result = await undo(entry.id, "admin");
    restore();
    expect(result).toMatchObject({ ok: true, message: expect.stringMatching(/Undone on PAY-1 \(Status: In Progress → To Do\)\. Warden could not update its record, which still shows the change as written\./) });
    expect(world.issues["PAY-1"].status).toBe("To Do");
    expect(await getLedgerEntry(entry.id)).toMatchObject({ status: "executed" });
  });

  it("says plainly what it undid", async () => {
    const entry = await move("PAY-1", "In Progress");
    expect((await undo(entry.id, "admin")).message).toBe("Undone on PAY-1 (Status: In Progress → To Do).");
  });

  it("never goes back through a button that only shares the name of the old status", async () => {
    const entry = await move("PAY-1", "In Progress");
    const back = world.workflow.find((t) => t.name === "Back to start");
    world.workflow = [{ id: "7", name: "To Do", to: { id: "13", name: "Released", statusCategory: { key: "done" } } }, ...world.workflow.filter((t) => t !== back)];
    const result = await undo(entry.id, "admin");
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/no step back to To Do/);
    expect(jira.findStepTo).toHaveBeenCalledWith("PAY-1", expect.objectContaining({ statusId: "10", status: "To Do" }));
    expect(world.issues["PAY-1"].status).toBe("In Progress");
    expect(world.writes).toEqual(["PAY-1 transition 2"]);
    world.workflow.push(back);
    expect((await undo(entry.id, "admin")).ok).toBe(true);
  });
});
