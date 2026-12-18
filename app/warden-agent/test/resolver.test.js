import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "./kvs-memory.js";
import { addIssue, jira, reset, world } from "./jira-memory.js";

vi.mock("@forge/kvs", () => import("./kvs-memory.js"));
vi.mock("../src/jira.js", async () => (await import("./jira-memory.js")).jira);
vi.mock("../src/graph.js", async (importOriginal) => ({ ...(await importOriginal()), linkedGoals: vi.fn() }));

const { linkedGoals } = await import("../src/graph.js");
const { assignIssue, commentIssue, explainMandate, handler, issueStatus, previewChange, searchIssues, setPriority, transitionIssue } = await import("../src/index.js");
const { defaultMandate } = await import("../src/policy/defaults.js");
const { appendLedger, listLedger, listPending } = await import("../src/store.js");

const realPermissions = jira.myPermissions.getMockImplementation();
const ADMIN_ONLY = { ok: false, message: "Only a Jira admin can do this." };
const HIDDEN = "Details are hidden, because you cannot open this issue in Jira.";
const need = (name) => `Warden needs “${name}” to do this. Ask the user for it.`;

/** Calls a resolver function the way Forge does. `world.me` decides what Jira says about the caller's rights. */
const call = (functionKey, payload = {}, { accountId = "somebody", issue = "PAY-1" } = {}) =>
  handler({ call: { functionKey, payload }, context: { cloudId: "site", extension: { issue: { key: issue } } } }, { principal: { accountId } });
const boss = { accountId: "boss" };

const setMandate = (over = {}) => db.set("mandate:default", { ...defaultMandate(), projects: ["PAY"], ...over });
const stored = () => db.get("mandate:default");
/** A pause first, so every ledger entry gets its own millisecond and "oldest first" has one right answer. */
const ask = async (accountId, issueKey, toStatus) => {
  await new Promise((resolve) => setTimeout(resolve, 2));
  return transitionIssue({ issueKey, toStatus }, { accountId });
};
const codes = (list) => list.map((r) => r.code);

/** Two cleared changes (PAY-1 by alice, PAY-2 by bob) and two held ones (PAY-3 by alice, PAY-4 by bob). */
async function seed() {
  await ask("alice", "PAY-1", "In Progress");
  await ask("bob", "PAY-2", "In Progress");
  await ask("alice", "PAY-3", "Done");
  await ask("bob", "PAY-4", "Done");
}

beforeEach(() => {
  vi.clearAllMocks();
  db.clear();
  reset();
  setMandate();
  jira.myPermissions.mockImplementation(realPermissions);
  linkedGoals.mockImplementation(async () => ({ ok: true, goals: [] }));
});

describe("functions only a Jira admin may call", () => {
  it.each([
    ["saveMandate", { mandate: { ...defaultMandate(), name: "Hijacked", projects: ["HR"] } }],
    ["setStatus", { status: "revoked" }],
    ["renewMandate", { days: 365 }],
    ["seedDemo", { projectKey: "PAY" }],
    ["exportLedger", {}],
  ])("%s refuses everybody else and changes nothing", async (name, payload) => {
    await seed();
    const before = structuredClone([...db]);
    for (const me of ["somebody", "lead"]) {
      world.me = me;
      expect(await call(name, payload)).toEqual(ADMIN_ONLY);
    }
    expect([...db]).toEqual(before);
    expect(jira.createIssues).not.toHaveBeenCalled();
  });

  it("saves every admin change as the next version, with the admin's id on it", async () => {
    expect(await call("setStatus", { status: "paused" }, boss)).toMatchObject({ ok: true, mandate: { status: "paused", version: 2, updatedBy: "boss" } });
    expect((await call("renewMandate", { days: 90 }, boss)).mandate).toMatchObject({ version: 3, expiresInDays: 90 });
    const saved = await call("saveMandate", { mandate: { ...stored(), name: "Night shift", projects: "pay, web" } }, boss);
    expect(saved).toMatchObject({ ok: true, mandate: { name: "Night shift", projects: ["PAY", "WEB"], version: 4 } });
    expect(stored()).toMatchObject({ version: 4, name: "Night shift", status: "paused", updatedBy: "boss" });
  });

  it("saveMandate reports a bad form and keeps the stored mandate", async () => {
    expect(await call("saveMandate", { mandate: { ...stored(), expiresAt: "soon" } }, boss)).toEqual({ ok: false, message: "Choose a valid expiry date." });
    const hourlyOverDaily = await call("saveMandate", { mandate: { ...stored(), limits: { perHour: 100, perDay: 10, perRun: 5 } } }, boss);
    expect(hourlyOverDaily.message).toMatch(/hourly limit cannot be higher/);
    expect(stored().version).toBe(1);
  });

  it("setStatus knows only active, paused and revoked", async () => {
    expect(await call("setStatus", { status: "deleted" }, boss)).toEqual({ ok: false, message: "Unknown status." });
    expect(stored().status).toBe("active");
  });

  it("renewMandate keeps the term between 1 and 365 days and defaults to 30", async () => {
    const days = async (payload) => (await call("renewMandate", payload, boss)).mandate.expiresInDays;
    expect(await days({ days: 9999 })).toBe(365);
    expect(await days({ days: -3 })).toBe(1);
    expect(await days({})).toBe(30);
  });

  it("exportLedger returns the whole ledger as CSV, oldest first, with a count and the word that it is complete", async () => {
    await seed();
    const { csv, count, complete, message } = await call("exportLedger", {}, boss);
    expect({ count, complete, message }).toEqual({ count: 4, complete: true, message: "4 decisions exported." });
    const [header, ...rows] = csv.trim().split("\r\n");
    expect(header).toMatch(/^decided_at,decision_id/);
    expect(rows.map((r) => r.split(",")[4])).toEqual(["PAY-1", "PAY-2", "PAY-3", "PAY-4"]);
  });

  it("exportLedger says when only the newest 5000 decisions are in the file", async () => {
    const decision = (n) => ({ id: `dec_${String(n).padStart(5, "0")}`, at: new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString(), source: "mcp", actor: "alice", kind: "comment", issueKey: "PAY-1", args: {}, change: "", status: "refused", verdict: { decision: "deny", reasons: [] } });
    await Promise.all(Array.from({ length: 5000 }, (_, n) => appendLedger(decision(n))));
    expect(await call("exportLedger", {}, boss)).toMatchObject({ count: 5000, complete: true, message: "5000 decisions exported." });
    await appendLedger(decision(5000));
    const { csv, count, complete, message } = await call("exportLedger", {}, boss);
    expect({ count, complete }).toEqual({ count: 5000, complete: false });
    expect(message).toBe("The newest 5000 decisions were exported. Older ones are not in this file.");
    const ids = csv.trim().split("\r\n").slice(1).map((row) => row.split(",")[1]);
    expect(ids).toHaveLength(5000);
    expect(ids[0]).toBe("dec_00001");
    expect(ids.at(-1)).toBe("dec_05000");
  });

  it("getOptions gives anybody the four lists Jira offers them, because the simulator needs them", async () => {
    const options = { projects: [{ key: "PAY", name: "Payments" }], statuses: ["Done"], priorities: ["High"], issueTypes: ["Task"] };
    jira.mandateOptions.mockResolvedValueOnce(options);
    world.me = "somebody";
    const result = await call("getOptions");
    expect(result).toEqual(options);
    expect(Object.keys(result).sort()).toEqual(["issueTypes", "priorities", "projects", "statuses"]);
  });

  it("seedDemo creates the demo issues and adds the project to the mandate", async () => {
    setMandate({ projects: [] });
    const first = await call("seedDemo", { projectKey: " pay " }, boss);
    expect(first).toMatchObject({ ok: true, message: expect.stringContaining("Created 24 demo issues (PAY-1 to PAY-24) and added PAY to the mandate.") });
    expect(stored()).toMatchObject({ projects: ["PAY"], version: 2 });
  });

  it("seedDemo explains a bad project key and a Jira failure", async () => {
    expect(await call("seedDemo", { projectKey: "x" }, boss)).toEqual({ ok: false, message: "Enter a project key such as PAY." });
    jira.createIssues.mockRejectedValueOnce(new Error("Jira answered 400"));
    expect(await call("seedDemo", { projectKey: "PAY" }, boss)).toEqual({ ok: false, message: "Could not create demo issues in PAY: Jira answered 400" });
    expect(stored().version).toBe(1);
  });
});

describe("saving the mandate at the same time as somebody else", () => {
  it("never loses a revoke or a save: every success is one more version and every failure says why", async () => {
    for (let round = 0; round < 15; round += 1) {
      setMandate();
      const [revoked, saved] = await Promise.all([call("setStatus", { status: "revoked" }, boss), call("saveMandate", { mandate: { ...stored(), name: `Round ${round}` } }, boss)]);
      const results = [revoked, saved];
      for (const failed of results.filter((r) => !r.ok)) expect(failed.message).toMatch(/Somebody else is saving|changed while you were editing/);
      expect(stored().version).toBe(1 + results.filter((r) => r.ok).length);
      if (revoked.ok) expect(stored().status).toBe("revoked");
    }
  });

  it("refuses a form that was filled in from an older version", async () => {
    const form = { ...stored(), name: "From the old form" };
    await call("setStatus", { status: "paused" }, boss);
    const refused = await call("saveMandate", { mandate: form }, boss);
    expect(refused).toMatchObject({ ok: false, message: expect.stringMatching(/changed while you were editing \(it is now version 2\)/) });
    expect(stored()).toMatchObject({ status: "paused", version: 2, name: "Triage Steward" });
    expect((await call("saveMandate", { mandate: { ...stored(), name: "From the new form" } }, boss)).ok).toBe(true);
  });

  it("says somebody else is saving while another admin holds the mandate, and takes over a claim left by a crash", async () => {
    db.set("claim:mandate", { by: "other", at: new Date().toISOString() });
    expect(await call("setStatus", { status: "paused" }, boss)).toMatchObject({ ok: false, message: expect.stringMatching(/Somebody else is saving/) });
    expect(await call("seedDemo", { projectKey: "WEB" }, boss)).toMatchObject({ ok: false, message: expect.stringContaining("WEB is not in the mandate yet") });
    expect(stored()).toMatchObject({ status: "active", version: 1, projects: ["PAY"] });
    db.set("claim:mandate", { by: "crashed", at: new Date(Date.now() - 120_000).toISOString() });
    expect((await call("setStatus", { status: "paused" }, boss)).ok).toBe(true);
  });
});

describe("getState", () => {
  it("shows a person only their own ledger entries and requests, and why they cannot decide", async () => {
    await seed();
    world.me = "somebody";
    const state = await call("getState", {}, { accountId: "alice" });
    expect(state).toMatchObject({ scope: "mine", viewer: { accountId: "alice", isAdmin: false }, usage: { hour: 4, day: 4 } });
    expect(state.ledger.map((e) => e.issueKey).sort()).toEqual(["PAY-1", "PAY-3"]);
    expect(state.approvals).toHaveLength(1);
    expect(state.approvals[0]).toMatchObject({ issueKey: "PAY-3", requestedBy: "alice", canDecide: false, cannotDecideReason: expect.stringMatching(/Only a Jira admin or an admin of PAY/) });
    expect(state.ledger.find((e) => e.issueKey === "PAY-1")).toMatchObject({ canUndo: true, undoChange: "Status: In Progress → To Do" });
    expect(state.ledger.find((e) => e.issueKey === "PAY-3")).toMatchObject({ canUndo: false });
  });

  it("also shows a project admin the held changes they may decide, but none of the ledger", async () => {
    await seed();
    world.me = "lead";
    const state = await call("getState", {}, { accountId: "carol" });
    expect(state.scope).toBe("mine");
    expect(state.ledger).toEqual([]);
    expect(state.approvals.map((a) => [a.issueKey, a.canDecide]).sort()).toEqual([["PAY-3", true], ["PAY-4", true]]);
  });

  it("tells a requester they may see but not decide their own change when a second person is required", async () => {
    setMandate({ secondPerson: true });
    await seed();
    world.me = "lead";
    const { approvals } = await call("getState", {}, { accountId: "alice" });
    expect(approvals.find((a) => a.issueKey === "PAY-3")).toMatchObject({ canDecide: false, cannotDecideReason: expect.stringMatching(/second person/) });
    expect(approvals.find((a) => a.issueKey === "PAY-4")).toMatchObject({ canDecide: true });
  });

  it("shows an admin everything, with what undoing each change would do", async () => {
    await seed();
    const state = await call("getState", {}, boss);
    expect(state).toMatchObject({ scope: "all", viewer: { accountId: "boss", isAdmin: true } });
    expect(state.ledger).toHaveLength(4);
    expect(state.approvals.map((a) => a.canDecide)).toEqual([true, true]);
    const entry = (key) => state.ledger.find((e) => e.issueKey === key);
    expect(entry("PAY-2")).toMatchObject({ actor: "bob", canUndo: true, undoChange: "Status: In Progress → To Do" });
    expect(entry("PAY-4")).toMatchObject({ status: "pending", canUndo: false });
    expect(entry("PAY-4").undoChange).toBeUndefined();
  });

  it("keeps an undone change in the ledger with who undid it, and cannot undo it twice", async () => {
    await ask("alice", "PAY-1", "In Progress");
    const { id } = (await call("getState", {}, boss)).ledger[0];
    world.me = "somebody";
    expect((await call("undo", { id }, { accountId: "mallory" })).ok).toBe(false);
    world.me = "admin";
    expect((await call("undo", { id }, boss)).ok).toBe(true);
    expect((await call("getState", {}, boss)).ledger[0]).toMatchObject({ status: "undone", undoneBy: "boss", canUndo: false, undoChange: "Status: In Progress → To Do" });
    const row = (await call("exportLedger", {}, boss)).csv.split("\r\n")[1].split(",");
    expect(row.at(-2)).toBe("boss");
    expect(row.at(-1)).toMatch(/^\d{4}-\d\d-\d\dT/);
  });

  it("starts from the conservative default on first use and fills in settings an older mandate lacks", async () => {
    db.clear();
    expect((await call("getState")).mandate).toMatchObject({ name: "Triage Steward", version: 1, projects: [], maxPending: 25, secondPerson: false });
    expect(stored()).toBeDefined();
    const { maxPending, secondPerson, ...older } = defaultMandate();
    db.set("mandate:default", older);
    expect((await call("getState")).mandate).toMatchObject({ maxPending: 25, secondPerson: false });
  });
});

describe("a long ledger", () => {
  it("shows the page only the newest 100 decisions, however many there are", async () => {
    const decision = (n) => ({ id: `dec_${String(n).padStart(3, "0")}`, at: new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString(), source: "mcp", actor: "alice", kind: "comment", issueKey: "PAY-1", args: {}, change: "", status: "refused", verdict: { decision: "deny", reasons: [] } });
    await Promise.all(Array.from({ length: 130 }, (_, n) => appendLedger(decision(n))));
    const { ledger } = await call("getState", {}, boss);
    expect(ledger).toHaveLength(100);
    expect(ledger[0].id).toBe("dec_129");
    expect(ledger.at(-1).id).toBe("dec_030");
  });
});

describe("getState for issues the viewer cannot open", () => {
  /** PAY-2 (cleared, bob) is deleted and PAY-3 (held, alice) is hidden from the person looking. */
  const hide = () => {
    world.hidden.add("PAY-3");
    delete world.issues["PAY-2"];
  };
  const keys = (records) => records.map((r) => r.issueKey).sort();

  it("drops those records, requests included, for everybody who is not a Jira admin", async () => {
    await seed();
    hide();
    world.me = "somebody";
    const alice = await call("getState", {}, { accountId: "alice" });
    expect(keys(alice.ledger)).toEqual(["PAY-1"]);
    expect(alice.approvals).toEqual([]);
    const bob = await call("getState", {}, { accountId: "bob" });
    expect(keys(bob.ledger)).toEqual(["PAY-4"]);
    expect(keys(bob.approvals)).toEqual(["PAY-4"]);
    world.me = "lead";
    expect(keys((await call("getState", {}, { accountId: "carol" })).approvals)).toEqual(["PAY-4"]);
  });

  it("shows a Jira admin that the decision happened, without any of its content", async () => {
    await seed();
    const open = await call("getState", {}, boss);
    const reasonCodes = (key) => open.ledger.find((e) => e.issueKey === key).verdict.reasons.map((r) => r.code);
    hide();
    const state = await call("getState", {}, boss);
    expect(state.ledger).toHaveLength(4);
    const held = state.ledger.find((e) => e.issueKey === "PAY-3");
    const cleared = state.ledger.find((e) => e.issueKey === "PAY-2");
    expect(held).toMatchObject({ hidden: true, actor: "alice", kind: "transition", status: "pending", args: {}, change: "", mandateVersion: 1 });
    expect(cleared).toMatchObject({ hidden: true, actor: "bob", status: "executed", args: {}, change: "" });
    expect(held.verdict).toMatchObject({ decision: "hold" });
    expect(held.verdict.reasons.map((r) => r.code)).toEqual(reasonCodes("PAY-3"));
    expect(held.verdict.reasons.length).toBeGreaterThan(0);
    expect(held.verdict.reasons.every((r) => r.message === HIDDEN)).toBe(true);
    for (const record of [held, cleared]) for (const field of ["before", "goals", "result", "error"]) expect(record).not.toHaveProperty(field);
    const approval = state.approvals.find((a) => a.issueKey === "PAY-3");
    expect(approval).toMatchObject({ hidden: true, requestedBy: "alice", args: {}, change: "" });
    expect(approval).not.toHaveProperty("before");
    expect(approval.reasons.map((r) => r.code)).toEqual(open.approvals.find((a) => a.issueKey === "PAY-3").reasons.map((r) => r.code));
    expect(approval.reasons.every((r) => r.message === HIDDEN)).toBe(true);
    expect(JSON.stringify([held, cleared, approval])).not.toMatch(/Issue PAY-[23]|To Do|Done/);
    // The records of issues that can still be opened are shown in full.
    expect(state.ledger.find((e) => e.issueKey === "PAY-1")).toMatchObject({ canUndo: true, change: expect.any(String), before: { summary: "Issue PAY-1" } });
    expect(state.approvals.find((a) => a.issueKey === "PAY-4")).toMatchObject({ canDecide: true, before: { summary: "Issue PAY-4" } });
  });

  it("keeps a record of an issue that was never read, because it holds no content", async () => {
    await ask("alice", "PAY-999", "Done");
    await ask("alice", "PAY-1", "In Progress");
    hide();
    world.hidden.add("PAY-1");
    world.me = "somebody";
    const forAlice = await call("getState", {}, { accountId: "alice" });
    expect(keys(forAlice.ledger)).toEqual(["PAY-999"]);
    expect(forAlice.ledger[0]).toMatchObject({ status: "failed" });
    expect(forAlice.ledger[0]).not.toHaveProperty("hidden");
    world.me = "admin";
    const forAdmin = await call("getState", {}, boss);
    expect(forAdmin.ledger.find((e) => e.issueKey === "PAY-999")).not.toHaveProperty("hidden");
    expect(forAdmin.ledger.find((e) => e.issueKey === "PAY-1")).toMatchObject({ hidden: true });
  });

  it("asks Jira once about each issue, however many records it has", async () => {
    await seed();
    await ask("alice", "PAY-1", "Done");
    await call("getState", {}, boss);
    const ids = jira.visibleIssues.mock.calls.at(-1)[0];
    expect(ids.sort()).toEqual(["PAY-1", "PAY-2", "PAY-3", "PAY-4"]);
  });
});

describe("an expired mandate", () => {
  it("is reported as expired, refuses every write, and renewMandate fixes it", async () => {
    setMandate({ expiresAt: "2020-01-01T00:00:00Z" });
    expect((await call("getState")).mandate).toMatchObject({ status: "active", expired: true, expiresInDays: 0 });
    expect(await ask("alice", "PAY-1", "In Progress")).toMatch(/REFUSED[\s\S]*MANDATE_EXPIRED/);
    const renewed = await call("renewMandate", { days: 30 }, boss);
    expect(renewed.mandate).toMatchObject({ expired: false, expiresInDays: 30, version: 2 });
    expect((await call("getState")).mandate.expired).toBe(false);
    expect(await ask("alice", "PAY-1", "In Progress")).toContain("CLEARED · executed");
  });
});

describe("a failed Jira permission lookup", () => {
  it("counts as no rights at all", async () => {
    await seed();
    jira.myPermissions.mockRejectedValue(new Error("Jira answered 503"));
    expect(await call("setStatus", { status: "revoked" }, boss)).toEqual(ADMIN_ONLY);
    expect(stored().status).toBe("active");
    const state = await call("getState", {}, boss);
    expect(state).toMatchObject({ scope: "mine", viewer: { isAdmin: false }, ledger: [], approvals: [] });
    const alice = await call("getState", {}, { accountId: "alice" });
    expect(alice.approvals).toMatchObject([{ issueKey: "PAY-3", canDecide: false }]);
  });

  it("stops a project admin from deciding when only the project lookup fails", async () => {
    await seed();
    world.me = "lead";
    jira.myPermissions.mockImplementation(async (keys, project) => {
      if (project) throw new Error("Jira answered 503");
      return realPermissions(keys, project);
    });
    expect((await call("getState", {}, { accountId: "carol" })).approvals).toEqual([]);
  });
});

describe("getIssue", () => {
  it("shows the standing, waiting changes and history of that issue only", async () => {
    await seed();
    await ask("bob", "PAY-10", "In Progress");
    const held = await call("getIssue", {}, { ...boss, issue: "PAY-3" });
    expect(held).toMatchObject({ issueKey: "PAY-3", inScope: true, standing: { decision: "allow", reasons: [] } });
    expect(held.pending).toMatchObject([{ issueKey: "PAY-3", canDecide: true }]);
    expect(held.history).toMatchObject([{ issueKey: "PAY-3", status: "pending" }]);
    const moved = await call("getIssue", {}, { ...boss, issue: "PAY-1" });
    expect(moved.pending).toEqual([]);
    expect(moved.history).toMatchObject([{ issueKey: "PAY-1", canUndo: true, undoChange: "Status: In Progress → To Do" }]);
  });

  it("tells a person who cannot decide why", async () => {
    await seed();
    world.me = "somebody";
    const panel = await call("getIssue", {}, { accountId: "alice", issue: "PAY-3" });
    expect(panel.viewer.isAdmin).toBe(false);
    expect(panel.pending[0]).toMatchObject({ canDecide: false, cannotDecideReason: expect.stringMatching(/Only a Jira admin or an admin of PAY/) });
  });

  it("marks an issue outside the mandate, and fails for one the person cannot read", async () => {
    addIssue("WEB-1");
    const outside = await call("getIssue", {}, { issue: "WEB-1" });
    expect(outside).toMatchObject({ inScope: false, standing: { decision: "deny" } });
    expect(codes(outside.standing.reasons)).toEqual(["PROJECT_OUTSIDE_MANDATE"]);
    await expect(call("getIssue", {}, { issue: "PAY-404" })).rejects.toThrow("Jira answered 404");
  });
});

describe("issueStatus", () => {
  const label = (key) => issueStatus({ extension: { issue: { key } } });

  it("shows nothing unless a change waits on that issue", async () => {
    expect(await label("PAY-3")).toEqual({});
    await seed();
    expect(await label("PAY-1")).toEqual({});
    expect(await issueStatus({})).toEqual({});
    expect(await issueStatus()).toEqual({});
  });

  it("shows a lozenge with how many changes wait on that issue", async () => {
    await seed();
    expect(await label("PAY-3")).toEqual({ status: { type: "lozenge", value: { label: "1 waiting", type: "moved" } } });
    await setPriority({ issueKey: "PAY-3", priority: "Highest" }, { accountId: "alice" });
    expect((await label("PAY-3")).status.value.label).toBe("2 waiting");
  });
});

describe("the Rovo actions", () => {
  it.each([
    ["transitionIssue", transitionIssue, "toStatus"],
    ["setPriority", setPriority, "priority"],
    ["assignIssue", assignIssue, "assignee"],
    ["commentIssue", commentIssue, "text"],
  ])("%s asks for what is missing and writes nothing", async (_name, action, field) => {
    expect(await action({}, {})).toBe(need("issueKey"));
    expect(await action({ issueKey: "PAY-1" }, {})).toBe(need(field));
    expect(world.writes).toEqual([]);
    expect(await listLedger()).toEqual([]);
  });

  it("answers CLEARED, HOLD and REFUSED in plain words", async () => {
    const as = { accountId: "alice" };
    addIssue("PAY-5", { labels: ["security"] });
    expect(await ask("alice", "PAY-1", "In Progress")).toContain("Warden verdict for PAY-1: CLEARED · executed");
    expect(await setPriority({ issueKey: "PAY-2", priority: "High" }, as)).toContain("CLEARED · executed");
    expect(await assignIssue({ issueKey: "PAY-3", assignee: "alice" }, as)).toContain("CLEARED · executed");
    expect(await commentIssue({ issueKey: "PAY-4", text: "Looked at this" }, as)).toContain("CLEARED · executed");
    expect(world.writes).toEqual(["PAY-1 transition 2", "PAY-2 priority High", "PAY-3 assign alice", "PAY-4 comment"]);

    expect(await ask("alice", "PAY-6", "Done")).toMatch(/PAY-6: HOLD · waiting for a person[\s\S]*SENSITIVE_STATUS/);
    expect(await ask("alice", "PAY-6", "Done")).toContain("HOLD · this exact change is already waiting");
    expect(await ask("alice", "PAY-5", "In Progress")).toMatch(/PAY-5: REFUSED · nothing was written[\s\S]*BLOCKED_LABEL[\s\S]*Do not retry/);
    expect(world.writes).toHaveLength(4);
  });

  it("finds the person, the site and the source wherever Rovo or MCP put them", async () => {
    setMandate({ protectedGoals: ["Q4 launch"] });
    await transitionIssue({ issueKey: "PAY-1", toStatus: "In Progress" }, { principal: { accountId: "p1" }, installContext: "ari:cloud:jira::site/abc-123", moduleKey: "warden-mcp-move" });
    await transitionIssue({ issueKey: "PAY-2", toStatus: "In Progress", cloudId: "c-payload", context: { accountId: "p2" } }, {});
    await transitionIssue({ issueKey: "PAY-3", toStatus: "In Progress" }, { accountId: "p3", cloudId: "c-context", moduleKey: "warden-rovo-move" });
    const entry = async (key) => (await listLedger()).find((e) => e.issueKey === key);
    expect(await entry("PAY-1")).toMatchObject({ actor: "p1", source: "mcp" });
    expect(await entry("PAY-2")).toMatchObject({ actor: "p2", source: "rovo" });
    expect(await entry("PAY-3")).toMatchObject({ actor: "p3", source: "rovo" });
    expect(linkedGoals.mock.calls.map(([site]) => site).sort()).toEqual(["abc-123", "c-context", "c-payload"]);
  });
});

describe("searchIssues", () => {
  it("searches the last 30 days when no JQL is given, and lists what it finds", async () => {
    world.issues = {};
    addIssue("PAY-1", { labels: ["ui"], priority: "High" });
    expect(await searchIssues({})).toBe("PAY-1 · Issue PAY-1 · To Do · High · labels: ui");
    expect(jira.searchIssues).toHaveBeenCalledWith(jira.RECENT, 20);
    world.issues = {};
    expect(await searchIssues({ jql: "project = PAY" })).toBe("No issues match.");
    jira.searchIssues.mockRejectedValueOnce(new Error("Jira answered 400"));
    expect(await searchIssues({ jql: "nonsense" })).toBe("Search failed: Jira answered 400");
  });
});

describe("searchIssues when more issues match", () => {
  it("says that only the first 20 are listed", async () => {
    const lines = (await searchIssues({})).split("\n");
    expect(lines).toHaveLength(21);
    expect(lines.at(-1)).toBe("More issues match. These are the first 20.");
    expect(lines[0]).toMatch(/^PAY-1 · /);
    addIssue("PAY-1", { labels: [] });
    world.issues = { "PAY-1": world.issues["PAY-1"] };
    expect(await searchIssues({})).not.toMatch(/More issues match/);
  });
});

describe("previewChange", () => {
  it("names what it still needs, and rejects a status the site does not have", async () => {
    expect(await previewChange({}, {})).toBe(need("jql"));
    expect(await previewChange({ jql: "x", change: "delete" }, {})).toBe("Warden can preview three kinds of change: transition, set_priority and comment.");
    expect(await previewChange({ jql: "x" }, {})).toBe(need("value (the target status)"));
    expect(await previewChange({ jql: "x", change: "priority" }, {})).toBe(need("value (the new priority)"));
    expect(await previewChange({ jql: "x", change: "comment" }, {})).toMatch(/^Preview of \d+ changes/);
    expect(await previewChange({ jql: "x", value: "Nope" }, {})).toBe("Preview failed: This site has no status named “Nope”.");
  });

  it("shows CLEARED, HOLD and REFUSED per issue and writes nothing", async () => {
    world.issues = {};
    addIssue("PAY-1");
    addIssue("PAY-2", { labels: ["security"] });
    addIssue("PAY-3", { labels: ["release-critical"] });
    const text = await previewChange({ jql: "project = PAY", change: "status", value: "In Progress" }, { accountId: "alice" });
    expect(text.split("\n")).toEqual([
      "Preview of 3 changes. Nothing was written.",
      "1 would be cleared, 1 would wait for a person, 1 would be refused.",
      "- CLEARED: PAY-1",
      "- REFUSED (BLOCKED_LABEL): PAY-2",
      "- HOLD (SENSITIVE_LABEL): PAY-3",
    ]);
    expect(await previewChange({ jql: "project = PAY", change: "priority", value: "Highest" }, {})).toContain("- HOLD (SENSITIVE_PRIORITY): PAY-1");
    expect(world.writes).toEqual([]);
    expect(await listLedger()).toEqual([]);
  });
});

describe("explainMandate", () => {
  it("says what is allowed, and what to do when nothing is", async () => {
    expect(await explainMandate()).toContain("Mandate “Triage Steward” (v1, active, expires");
    setMandate({ status: "paused", projects: [] });
    const paused = await explainMandate();
    expect(paused).toContain("Every change is refused until a Jira admin resumes the mandate");
    expect(paused).toContain("Projects: none yet");
    setMandate({ expiresAt: "2020-01-01T00:00:00Z" });
    expect(await explainMandate()).toMatch(/EXPIRED on 2020-01-01[\s\S]*until a Jira admin renews the mandate/);
  });
});

describe("the other resolver functions", () => {
  it("approve, decline and undo run as the person who calls", async () => {
    await seed();
    const held = Object.fromEntries((await listPending()).map((a) => [a.issueKey, a.id]));
    world.me = "somebody";
    expect((await call("approve", { id: held["PAY-3"] }, { accountId: "alice" })).message).toMatch(/Only a Jira admin/);
    expect((await call("decline", { id: held["PAY-4"] }, { accountId: "alice" })).ok).toBe(false);
    expect((await call("decline", { id: held["PAY-3"] }, { accountId: "alice" })).ok).toBe(true);
    world.me = "admin";
    expect((await call("approve", { id: held["PAY-4"] }, boss)).ok).toBe(true);
    expect(world.writes.at(-1)).toMatch(/^PAY-4 transition/);
    expect(await listPending()).toEqual([]);
  });

  it("simulate judges a plan for anyone and writes nothing", async () => {
    world.me = "somebody";
    const { rows, summary } = await call("simulate", { jql: "project = PAY", kind: "transition", toStatus: "Done", max: 3 }, { accountId: "alice" });
    expect(rows.map((r) => r.issueKey)).toEqual(["PAY-1", "PAY-2", "PAY-3"]);
    expect(summary).toEqual({ allow: 0, hold: 3, deny: 0 });
    expect(world.writes).toEqual([]);
  });

  it("simulate returns the error instead of throwing", async () => {
    expect(await call("simulate", { jql: "project = PAY", kind: "transition", toStatus: "Nope" })).toEqual({ error: "This site has no status named “Nope”." });
  });

  it("checkGraph says which goals the Teamwork Graph links to an issue", async () => {
    linkedGoals.mockResolvedValueOnce({ ok: true, goals: [{ id: "g1", name: "Q4 launch" }, { id: "g2", name: "SOC 2" }] });
    expect(await call("checkGraph", { issueKey: " pay-1 " })).toEqual({ ok: true, message: "PAY-1 is linked to: Q4 launch, SOC 2." });
    expect(linkedGoals).toHaveBeenCalledWith("site", "PAY-1");
    expect((await call("checkGraph", { issueKey: "PAY-1" })).message).toBe("Teamwork Graph answered: PAY-1 has no linked goals.");
    linkedGoals.mockResolvedValueOnce({ ok: false, error: "boom" });
    expect(await call("checkGraph", { issueKey: "PAY-1" })).toEqual({ ok: false, message: "Teamwork Graph could not be checked: boom" });
    expect(await call("checkGraph", { issueKey: "PAY-404" })).toEqual({ ok: false, message: "Jira answered 404" });
  });
});
