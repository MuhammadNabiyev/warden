import { beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "./kvs-memory.js";
import { addIssue, jira, reset, world } from "./jira-memory.js";

vi.mock("@forge/kvs", () => import("./kvs-memory.js"));
vi.mock("../src/jira.js", async () => (await import("./jira-memory.js")).jira);
vi.mock("../src/graph.js", async (importOriginal) => ({ ...(await importOriginal()), linkedGoals: vi.fn() }));

const { linkedGoals } = await import("../src/graph.js");
const { defaultMandate } = await import("../src/policy/defaults.js");
const { runIdFor } = await import("../src/guard.js");
const { issueStanding, judgePlan, planText } = await import("../src/plan.js");
const { reserveWrite, saveApproval } = await import("../src/store.js");

const mandate = (over = {}) => ({ ...defaultMandate(), projects: ["PAY"], ...over });
const plan = (m, input) => judgePlan(m, { jql: "project = PAY", ...input }, { accountId: "alice", cloudId: "site" });
const codes = (row) => row.reasons.map((r) => r.code);
const only = (...issues) => {
  world.issues = {};
  for (const i of issues) addIssue(i.key || i, i.over);
};
const facts = (over = {}) => ({ issueKey: "PAY-1", issueId: "1", projectKey: "PAY", issueType: "Task", labels: [], ...over });
const standingOf = async (over, m = mandate()) => (await issueStanding(m, facts(over), "site")).standing;

beforeEach(() => {
  vi.clearAllMocks();
  db.clear();
  reset();
  linkedGoals.mockImplementation(async () => ({ ok: true, goals: [] }));
});

describe("judgePlan", () => {
  it("throws a clear error for a status this site does not have, before searching", async () => {
    await expect(plan(mandate(), { toStatus: "Nope" })).rejects.toThrow("This site has no status named “Nope”.");
    expect(jira.searchIssues).not.toHaveBeenCalled();
  });

  it("holds a status Jira counts as Done, whatever it is called", async () => {
    only("PAY-1");
    const released = (await plan(mandate(), { toStatus: "released" })).rows[0];
    expect(released.decision).toBe("hold");
    expect(released.reasons[0]).toMatchObject({ code: "SENSITIVE_STATUS", message: expect.stringMatching(/Released counts as Done/) });
    expect((await plan(mandate(), { toStatus: "In Progress" })).rows[0].decision).toBe("allow");
  });

  it("refuses what is past the per-run limit in a 40-issue plan and writes nothing", async () => {
    const { rows, summary } = await plan(mandate({ holdAboveRun: 100 }), { toStatus: "In Progress" });
    expect(rows).toHaveLength(40);
    expect(summary).toEqual({ allow: 10, hold: 0, deny: 30 });
    expect(rows.slice(10).every((r) => codes(r).includes("RUN_LIMIT"))).toBe(true);
    expect(world.writes).toEqual([]);
    expect(jira.runTransition).not.toHaveBeenCalled();
    expect(db.size).toBe(0);
  });

  it("never plans more than 50 issues", async () => {
    expect((await plan(mandate(), { kind: "comment", max: 999 })).rows).toHaveLength(50);
  });

  it("counts the writes already made this hour", async () => {
    for (let i = 0; i < 3; i += 1) await reserveWrite({ id: `u${i}`, runId: "other", now: new Date(), judge: () => ({}), accepts: () => true });
    only("PAY-1", "PAY-2");
    const { rows } = await plan(mandate({ limits: { perHour: 3, perDay: 60, perRun: 10 } }), { kind: "comment" });
    expect(rows.map(codes)).toEqual([["HOURLY_LIMIT"], ["HOURLY_LIMIT"]]);
  });

  it("counts the writes this person's agent already made in the current run", async () => {
    for (let i = 0; i < 2; i += 1) await reserveWrite({ id: `u${i}`, runId: runIdFor("alice"), now: new Date(), judge: () => ({}), accepts: () => true });
    only("PAY-1");
    const m = mandate({ limits: { perHour: 20, perDay: 60, perRun: 2 } });
    expect((await plan(m, { kind: "comment" })).rows.map(codes)).toEqual([["RUN_LIMIT"]]);
    expect((await judgePlan(m, { jql: "x", kind: "comment" }, { accountId: "bob", cloudId: "site" })).rows[0].decision).toBe("allow");
  });

  it("searches the last 30 days when no JQL is given", async () => {
    await judgePlan(mandate(), { kind: "comment" }, { accountId: "alice", cloudId: "site" });
    expect(jira.searchIssues).toHaveBeenCalledWith(jira.RECENT, 40, { steps: false });
    await judgePlan(mandate(), { toStatus: "Done" }, { accountId: "alice", cloudId: "site" });
    expect(jira.searchIssues).toHaveBeenLastCalledWith(jira.RECENT, 40, { steps: true });
  });

  it("counts requests that waited over a day and the held ones in the window against the queue cap", async () => {
    const old = new Date(Date.now() - 30 * 3_600_000).toISOString();
    await saveApproval({ id: "apr_1", status: "pending", createdAt: old });
    await saveApproval({ id: "apr_recent", status: "pending", createdAt: new Date().toISOString() });
    only("PAY-1", "PAY-2");
    const m = mandate({ maxPending: 2 });
    expect((await plan(m, { toStatus: "Done" })).rows.map((r) => r.decision)).toEqual(["hold", "deny"]);
    await reserveWrite({ id: "dec_held", runId: "other", now: new Date(), judge: () => ({ decision: "hold" }), accepts: () => true });
    const { rows } = await plan(m, { toStatus: "Done" });
    expect(rows.map(codes)).toEqual([["APPROVAL_QUEUE_FULL"], ["APPROVAL_QUEUE_FULL"]]);
  });

  it("trims the new priority and judges the one it replaces", async () => {
    only({ key: "PAY-1", over: { priority: "Highest" } }, "PAY-2");
    const lower = (await plan(mandate(), { kind: "set_priority", priority: " High " })).rows;
    expect(lower.map((r) => r.decision)).toEqual(["hold", "allow"]);
    expect(lower[0].reasons[0].message).toMatch(/Lowering the priority from Highest/);
    const raise = await plan(mandate(), { kind: "set_priority", priority: " Highest" });
    expect(raise.rows.map(codes)).toEqual([["SENSITIVE_PRIORITY"]]);
    expect(raise.notes).toEqual(["1 issue already has this value."]);
  });

  it("only counts issues that have the value already, and gives them no share of the limits", async () => {
    only({ key: "PAY-1", over: { status: "In Progress" } }, { key: "PAY-2", over: { status: "In Progress" } }, "PAY-3");
    const { rows, summary, notes } = await plan(mandate({ limits: { perRun: 1, perHour: 60, perDay: 300 } }), { toStatus: "In Progress" });
    expect(rows.map((r) => r.issueKey)).toEqual(["PAY-3"]);
    expect(summary.allow).toBe(1);
    expect(notes).toEqual(["2 issues already have this value."]);
  });

  it("only counts issues Jira offers no step to the status for, and gives them no share of the limits", async () => {
    only({ key: "PAY-1", over: { next: ["Done"] } }, "PAY-2", "PAY-3");
    const { rows, notes } = await plan(mandate({ limits: { perRun: 2, perHour: 60, perDay: 300 } }), { toStatus: "In Progress" });
    expect(rows.map((r) => [r.issueKey, r.decision])).toEqual([["PAY-2", "allow"], ["PAY-3", "allow"]]);
    expect(notes).toEqual(["Jira offers no step to In Progress for 1 issue."]);
  });

  it("says when more issues match than were checked, and keeps the notes in order", async () => {
    only({ key: "PAY-1", over: { status: "In Progress" } }, { key: "PAY-2", over: { next: [] } }, { key: "PAY-3", over: { next: [] } }, "PAY-4");
    world.more = true;
    const { notes } = await plan(mandate(), { toStatus: "In Progress" });
    expect(notes).toEqual(["1 issue already has this value.", "Jira offers no step to In Progress for 2 issues.", "More issues match. Only the first 40 were checked."]);
    const comment = await plan(mandate(), { kind: "comment" });
    expect(comment.notes).toEqual(["More issues match. Only the first 40 were checked."]);
  });

  it("throws a clear error for a priority this site does not have", async () => {
    await expect(plan(mandate(), { kind: "set_priority", priority: "Urgent" })).rejects.toThrow("Jira has no priority named “Urgent”. Available: Highest");
  });

  it("asks the Teamwork Graph only when the mandate protects goals", async () => {
    only("PAY-1", "PAY-2", "PAY-3");
    linkedGoals.mockImplementation(async (_site, id) => ({ "PAY-1": { ok: true, goals: [{ id: "g1", name: "Q4 Launch" }] }, "PAY-2": { ok: false, error: "down" }, "PAY-3": { ok: true, goals: [{ id: "g2", name: "Hiring" }] } })[id]);
    expect((await plan(mandate(), { kind: "comment" })).summary.allow).toBe(3);
    expect(linkedGoals).not.toHaveBeenCalled();
    const { rows } = await plan(mandate({ protectedGoals: ["q4 launch"] }), { kind: "comment" });
    expect(rows.map(codes)).toEqual([["PROTECTED_GOAL"], ["CONTEXT_UNAVAILABLE"], []]);
  });
});

describe("planText", () => {
  it("says so when no issue matches", () => {
    expect(planText({ rows: [], summary: { allow: 0, hold: 0, deny: 0 } })).toBe("No issues match, so there is nothing to change.");
  });

  it("says what the totals leave out, with or without issues to show", () => {
    const empty = { rows: [], summary: { allow: 0, hold: 0, deny: 0 } };
    expect(planText({ ...empty, notes: ["3 issues already have this value.", "More issues match. Only the first 40 were checked."] })).toBe("Nothing to change. 3 issues already have this value. More issues match. Only the first 40 were checked.");
    const one = { rows: [{ issueKey: "PAY-1", decision: "allow", reasons: [] }], summary: { allow: 1, hold: 0, deny: 0 }, notes: ["1 issue already has this value."] };
    expect(planText(one).split("\n")).toEqual(["Preview of 1 change. Nothing was written.", "1 would be cleared, 0 would wait for a person, 0 would be refused.", "- CLEARED: PAY-1", "1 issue already has this value."]);
  });

  it("puts the totals first and groups issues by verdict and rule", () => {
    const row = (issueKey, decision, ...rules) => ({ issueKey, decision, reasons: rules.map((code) => ({ code })) });
    const rows = [row("PAY-1", "allow"), row("PAY-2", "deny", "BLOCKED_LABEL", "RUN_LIMIT"), row("PAY-3", "allow"), row("PAY-4", "hold", "SENSITIVE_STATUS"), row("PAY-5", "deny", "BLOCKED_LABEL", "RUN_LIMIT")];
    expect(planText({ rows, summary: { allow: 2, hold: 1, deny: 2 } }).split("\n")).toEqual([
      "Preview of 5 changes. Nothing was written.",
      "2 would be cleared, 1 would wait for a person, 2 would be refused.",
      "- CLEARED: PAY-1, PAY-3",
      "- REFUSED (BLOCKED_LABEL, RUN_LIMIT): PAY-2, PAY-5",
      "- HOLD (SENSITIVE_STATUS): PAY-4",
    ]);
  });
});

describe("issueStanding", () => {
  it("denies an issue with a blocked label, in any case", async () => {
    const standing = await standingOf({ labels: ["Security"] });
    expect(standing.decision).toBe("deny");
    expect(standing.reasons.map((r) => r.code)).toEqual(["BLOCKED_LABEL"]);
  });

  it("holds an issue with a sensitive label", async () => {
    const standing = await standingOf({ labels: ["release-critical"] });
    expect(standing.decision).toBe("hold");
    expect(standing.reasons.map((r) => r.code)).toEqual(["SENSITIVE_LABEL"]);
  });

  it("denies an issue outside the mandate's projects and says it is out of scope", async () => {
    const { standing, inScope } = await issueStanding(mandate(), facts({ projectKey: "WEB" }), "site");
    expect(standing.reasons.map((r) => r.code)).toEqual(["PROJECT_OUTSIDE_MANDATE"]);
    expect(inScope).toBe(false);
    expect((await issueStanding(mandate({ projects: ["pay"] }), facts(), "site")).inScope).toBe(true);
  });

  it("ignores limits and the queue cap but not the state of the mandate", async () => {
    const tight = { limits: { perRun: 0, perHour: 0, perDay: 0 }, holdAboveRun: 0, maxPending: 0 };
    expect(await standingOf({}, mandate(tight))).toEqual({ decision: "allow", reasons: [] });
    expect((await standingOf({ labels: ["release-critical"] }, mandate(tight))).decision).toBe("hold");
    expect((await standingOf({}, mandate({ status: "paused" }))).reasons.map((r) => r.code)).toEqual(["MANDATE_PAUSED"]);
  });

  it("holds work linked to a protected goal", async () => {
    linkedGoals.mockImplementation(async () => ({ ok: true, goals: [{ id: "g1", name: "Q4 launch" }] }));
    const standing = await standingOf({}, mandate({ protectedGoals: ["Q4 launch"] }));
    expect(standing.reasons.map((r) => r.code)).toEqual(["PROTECTED_GOAL"]);
  });
});
