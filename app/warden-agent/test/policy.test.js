import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { defaultMandate, expiryIn, expiryState, sanitizeMandate } from "../src/policy/defaults.js";
import { ACTION_KINDS, evaluate, evaluatePlan } from "../src/policy/evaluate.js";

const NOW = new Date("2026-11-10T12:00:00Z");

const mandate = (over = {}) => ({ ...defaultMandate(new Date("2026-11-01T00:00:00Z")), projects: ["PAY", "WEB"], ...over });

const proposal = (over = {}) => ({
  kind: "transition",
  projectKey: "PAY",
  issueKey: "PAY-12",
  issueType: "Bug",
  labels: [],
  toStatus: "In Progress",
  runId: "run-1",
  ...over,
});

const usage = (n, minutesAgo = 5, runId = "other") =>
  Array.from({ length: n }, (_, i) => ({ at: new Date(NOW.getTime() - (minutesAgo + i) * 60_000).toISOString(), runId }));

const codes = (v) => v.reasons.map((r) => r.code);

describe("evaluate", () => {
  it("clears an ordinary in-scope write", () => {
    expect(evaluate(mandate(), proposal(), [], NOW)).toEqual({ decision: "allow", reasons: [] });
  });

  it("refuses a revoked, paused or expired mandate", () => {
    expect(codes(evaluate(mandate({ status: "revoked" }), proposal(), [], NOW))).toContain("MANDATE_REVOKED");
    expect(codes(evaluate(mandate({ status: "paused" }), proposal(), [], NOW))).toContain("MANDATE_PAUSED");
    expect(codes(evaluate(mandate({ expiresAt: "2026-11-01T00:00:00Z" }), proposal(), [], NOW))).toContain("MANDATE_EXPIRED");
  });

  it("refuses actions, projects, blocked labels and protected types outside the mandate", () => {
    expect(codes(evaluate(mandate({ kinds: ["comment"] }), proposal(), [], NOW))).toContain("ACTION_NOT_ALLOWED");
    expect(codes(evaluate(mandate(), proposal({ projectKey: "HR" }), [], NOW))).toContain("PROJECT_OUTSIDE_MANDATE");
    expect(codes(evaluate(mandate(), proposal({ labels: ["Security"] }), [], NOW))).toContain("BLOCKED_LABEL");
    expect(codes(evaluate(mandate(), proposal({ issueType: "epic" }), [], NOW))).toContain("PROTECTED_ISSUE_TYPE");
  });

  it("reports every broken rule at once", () => {
    const v = evaluate(mandate(), proposal({ projectKey: "HR", labels: ["security"], issueType: "Epic" }), [], NOW);
    expect(v.decision).toBe("deny");
    expect(codes(v)).toEqual(expect.arrayContaining(["PROJECT_OUTSIDE_MANDATE", "BLOCKED_LABEL", "PROTECTED_ISSUE_TYPE"]));
  });

  it("enforces rolling hourly, daily and per-run limits from real timestamps", () => {
    expect(codes(evaluate(mandate(), proposal(), usage(20), NOW))).toContain("HOURLY_LIMIT");
    expect(codes(evaluate(mandate(), proposal(), usage(60, 90), NOW))).toContain("DAILY_LIMIT");
    expect(codes(evaluate(mandate(), proposal(), usage(10, 5, "run-1"), NOW))).toContain("RUN_LIMIT");
    expect(evaluate(mandate(), proposal(), usage(20, 120), NOW).decision).not.toBe("deny");
  });

  it("holds sensitive labels, priorities, statuses, outside assignees and big runs", () => {
    expect(codes(evaluate(mandate(), proposal({ labels: ["release-critical"] }), [], NOW))).toEqual(["SENSITIVE_LABEL"]);
    expect(codes(evaluate(mandate(), proposal({ kind: "set_priority", priority: "highest" }), [], NOW))).toEqual(["SENSITIVE_PRIORITY"]);
    expect(codes(evaluate(mandate(), proposal({ toStatus: "done" }), [], NOW))).toEqual(["SENSITIVE_STATUS"]);
    expect(codes(evaluate(mandate(), proposal({ kind: "assign", assigneeOutsideProject: true }), [], NOW))).toEqual(["OUTSIDE_ASSIGNEE"]);
    expect(codes(evaluate(mandate(), proposal(), usage(5, 5, "run-1"), NOW))).toEqual(["LARGE_RUN"]);
    expect(codes(evaluate(mandate(), proposal({ protectedGoal: "Q4 launch" }), [], NOW))).toEqual(["PROTECTED_GOAL"]);
    expect(codes(evaluate(mandate(), proposal({ contextUnavailable: true }), [], NOW))).toEqual(["CONTEXT_UNAVAILABLE"]);
  });

  it("a refusal always wins over a hold", () => {
    expect(evaluate(mandate(), proposal({ labels: ["release-critical", "security"] }), [], NOW).decision).toBe("deny");
  });

  it("holds a status Jira counts as Done when the mandate holds Done", () => {
    const released = proposal({ toStatus: "Released", toCategory: "done" });
    const v = evaluate(mandate(), released, [], NOW);
    expect(codes(v)).toEqual(["SENSITIVE_STATUS"]);
    expect(v.reasons[0].message).toMatch(/Released counts as Done/);
    expect(evaluate(mandate({ holdStatuses: ["Closed"] }), released, [], NOW).decision).toBe("allow");
    expect(evaluate(mandate(), proposal({ toStatus: "Review", toCategory: "indeterminate" }), [], NOW).decision).toBe("allow");
  });

  it("names the status itself, once, when it is held by name and by category", () => {
    const v = evaluate(mandate(), proposal({ toStatus: "Done", toCategory: "done" }), [], NOW);
    expect(v.reasons).toHaveLength(1);
    expect(v.reasons[0].message).toMatch(/Moving work to Done/);
  });

  it("holds lowering a Highest priority, and looks at the old priority only for set_priority", () => {
    const set = (priority, fromPriority) => evaluate(mandate(), proposal({ kind: "set_priority", priority, fromPriority }), [], NOW);
    expect(codes(set("High", "highest "))).toEqual(["SENSITIVE_PRIORITY"]);
    expect(set("High", "Highest").reasons[0].message).toMatch(/Lowering the priority from Highest/);
    expect(set("Highest", "Highest").reasons).toHaveLength(1);
    expect(set("Highest", "Highest").reasons[0].message).toMatch(/Setting priority to Highest/);
    expect(set("High", "Medium").decision).toBe("allow");
    expect(set("High", undefined).decision).toBe("allow");
    expect(evaluate(mandate(), proposal({ fromPriority: "Highest" }), [], NOW).decision).toBe("allow");
  });

  it("ignores case and outer spaces in every list an admin typed", () => {
    const m = mandate({ projects: [" pay "], blockedLabels: [" Security "], protectedTypes: [" EPIC "], holdLabels: [" Release-Critical "], holdPriorities: [" HIGHEST "], holdStatuses: [" DONE "] });
    expect(evaluate(m, proposal(), [], NOW).decision).toBe("allow");
    expect(codes(evaluate(m, proposal({ labels: [" SECURITY "] }), [], NOW))).toEqual(["BLOCKED_LABEL"]);
    expect(codes(evaluate(m, proposal({ issueType: "epic " }), [], NOW))).toEqual(["PROTECTED_ISSUE_TYPE"]);
    expect(codes(evaluate(m, proposal({ labels: ["release-critical"] }), [], NOW))).toEqual(["SENSITIVE_LABEL"]);
    expect(codes(evaluate(m, proposal({ kind: "set_priority", priority: "highest" }), [], NOW))).toEqual(["SENSITIVE_PRIORITY"]);
    expect(codes(evaluate(m, proposal({ toStatus: " done" }), [], NOW))).toEqual(["SENSITIVE_STATUS"]);
  });
});

describe("the approval queue cap", () => {
  const needsPerson = proposal({ labels: ["release-critical"] });

  it("refuses a change that needs a person once maxPending changes already wait", () => {
    const m = mandate({ maxPending: 2 });
    expect(evaluate(m, needsPerson, [], NOW, 1).decision).toBe("hold");
    const full = evaluate(m, needsPerson, [], NOW, 2);
    expect(full.decision).toBe("deny");
    expect(codes(full)).toEqual(["APPROVAL_QUEUE_FULL"]);
    expect(full.reasons[0].message).toMatch(/2 changes already wait for one \(the cap is 2\)/);
    expect(evaluate(mandate({ maxPending: 0 }), needsPerson, [], NOW, 0).decision).toBe("deny");
  });

  it("adds the held changes in the budget to those that waited, and counts nothing else in it", () => {
    const m = mandate({ maxPending: 3 });
    const slot = (held) => ({ at: NOW.toISOString(), runId: "other", held });
    const heldSlots = [slot(true), slot(true)];
    expect(evaluate(m, needsPerson, heldSlots, NOW, 1).decision).toBe("deny");
    expect(evaluate(m, needsPerson, heldSlots, NOW, 0).decision).toBe("hold");
    expect(evaluate(m, needsPerson, [...heldSlots, slot(false), slot(undefined)], NOW, 0).decision).toBe("hold");
    expect(evaluate(m, needsPerson, [slot(false), slot(false), slot(false)], NOW, 0).decision).toBe("hold");
    const full = evaluate(m, needsPerson, heldSlots, NOW, 1);
    expect(full.reasons[0].message).toMatch(/3 changes already wait for one \(the cap is 3\)/);
  });

  it("never blocks a change that needs no person, and has no cap on a mandate without one", () => {
    expect(evaluate(mandate({ maxPending: 0 }), proposal(), [], NOW, 99).decision).toBe("allow");
    expect(evaluate(mandate({ maxPending: undefined }), needsPerson, [], NOW, 1000).decision).toBe("hold");
  });
});

describe("evaluatePlan", () => {
  it("refuses a 40-item bulk plan past the per-run limit before anything runs", () => {
    const plan = evaluatePlan(mandate({ holdAboveRun: 100 }), Array.from({ length: 40 }, (_, i) => proposal({ issueKey: `PAY-${i + 1}` })), [], NOW);
    expect(plan.filter((p) => p.verdict.decision === "allow")).toHaveLength(10);
    expect(plan.slice(10).every((p) => codes(p.verdict).includes("RUN_LIMIT"))).toBe(true);
  });

  it("refused items do not consume budget for the rest of the plan", () => {
    const items = [proposal({ labels: ["security"] }), ...Array.from({ length: 10 }, () => proposal())];
    const plan = evaluatePlan(mandate({ holdAboveRun: 100 }), items, [], NOW);
    expect(plan.filter((p) => p.verdict.decision === "allow")).toHaveLength(10);
  });

  it("stops adding to the approval queue at the cap, and counts only held changes", () => {
    const held = proposal({ labels: ["release-critical"] });
    const decisions = (items, waiting) => evaluatePlan(mandate({ maxPending: 3, holdAboveRun: 100 }), items, [], NOW, waiting).map((p) => p.verdict.decision);
    expect(decisions([held, held, held], 1)).toEqual(["hold", "hold", "deny"]);
    expect(decisions([held, proposal(), held, held, held], 0)).toEqual(["hold", "allow", "hold", "hold", "deny"]);
    const refused = evaluatePlan(mandate({ maxPending: 1, holdAboveRun: 100 }), [held, held], [], NOW)[1].verdict;
    expect(codes(refused)).toEqual(["APPROVAL_QUEUE_FULL"]);
  });
});

describe("sanitizeMandate", () => {
  it("normalises lists and rejects impossible limits", () => {
    const prev = mandate();
    const ok = sanitizeMandate({ ...prev, projects: "pay, web ,", kinds: ["comment", "drop_database"] }, prev);
    expect(ok.mandate.projects).toEqual(["PAY", "WEB"]);
    expect(ok.mandate.kinds).toEqual(["comment"]);
    expect(ok.mandate.version).toBe(prev.version + 1);
    expect(sanitizeMandate({ ...prev, limits: { perHour: 100, perDay: 10, perRun: 5 } }, prev).error).toMatch(/hourly/);
    expect(sanitizeMandate({ ...prev, expiresAt: "soon" }, prev).error).toMatch(/expiry/);
  });

  it("accepts maxPending from 0 to 200 and otherwise keeps the previous value", () => {
    const prev = mandate({ maxPending: 12 });
    const pending = (maxPending) => sanitizeMandate({ ...prev, maxPending }, prev).mandate.maxPending;
    expect([0, 7, "7", 200].map(pending)).toEqual([0, 7, 7, 200]);
    expect([201, -1, 2.5, "many", undefined].map(pending)).toEqual([12, 12, 12, 12, 12]);
    const older = mandate({ maxPending: undefined });
    expect(sanitizeMandate({ ...older }, older).mandate.maxPending).toBe(25);
  });

  it("takes secondPerson only as a real boolean", () => {
    const second = (input, previous) => sanitizeMandate({ ...mandate(), secondPerson: input }, mandate({ secondPerson: previous })).mandate.secondPerson;
    expect([second(true, false), second(false, true)]).toEqual([true, false]);
    expect([second("yes", false), second("yes", true), second(undefined, true), second(undefined, undefined)]).toEqual([false, true, true, false]);
  });

  it("caps the daily limit at 1000 and keeps the previous one above that", () => {
    const prev = mandate();
    const limits = (over) => sanitizeMandate({ ...prev, limits: { ...prev.limits, ...over } }, prev);
    expect(limits({ perDay: 1000 }).mandate.limits.perDay).toBe(1000);
    expect(limits({ perDay: 1001 }).mandate.limits.perDay).toBe(prev.limits.perDay);
    expect(limits({ perHour: 1000, perDay: 1000 }).mandate.limits).toMatchObject({ perHour: 1000, perDay: 1000 });
  });
});

describe("expiryIn and expiryState", () => {
  it("adds whole days and reports the days left, rounded up", () => {
    expect(expiryIn(30, NOW)).toBe("2026-12-10T12:00:00.000Z");
    expect(expiryState({ expiresAt: expiryIn(30, NOW) }, NOW)).toEqual({ expired: false, expiresInDays: 30 });
    expect(expiryState({ expiresAt: "2026-11-11T00:00:00Z" }, NOW)).toEqual({ expired: false, expiresInDays: 1 });
    expect(expiryState({ expiresAt: "2026-11-12T00:00:00Z" }, NOW)).toEqual({ expired: false, expiresInDays: 2 });
  });

  it("is expired only after the expiry moment, as evaluate reads it", () => {
    const past = new Date(NOW.getTime() - 1).toISOString();
    expect(expiryState({ expiresAt: NOW.toISOString() }, NOW)).toEqual({ expired: false, expiresInDays: 0 });
    expect(evaluate(mandate({ expiresAt: NOW.toISOString() }), proposal(), [], NOW).decision).toBe("allow");
    expect(expiryState({ expiresAt: past }, NOW)).toEqual({ expired: true, expiresInDays: 0 });
    expect(codes(evaluate(mandate({ expiresAt: past }), proposal(), [], NOW))).toContain("MANDATE_EXPIRED");
  });
});

describe("evaluate (properties)", () => {
  const arbProposal = fc.record({
    kind: fc.constantFrom(...ACTION_KINDS),
    projectKey: fc.constantFrom("PAY", "WEB", "HR", "x"),
    issueKey: fc.constant("PAY-1"),
    issueType: fc.constantFrom("Bug", "Task", "Epic"),
    labels: fc.array(fc.constantFrom("security", "release-critical", "ui", "SECURITY"), { maxLength: 3 }),
    toStatus: fc.constantFrom("In Progress", "Done"),
    priority: fc.constantFrom("High", "Highest"),
    runId: fc.constant("run-1"),
  });

  it("is deterministic and never clears a revoked mandate", () => {
    fc.assert(
      fc.property(arbProposal, fc.nat(80), (p, n) => {
        const a = evaluate(mandate({ status: "revoked" }), p, usage(n), NOW);
        expect(a).toEqual(evaluate(mandate({ status: "revoked" }), p, usage(n), NOW));
        expect(a.decision).toBe("deny");
      }),
    );
  });

  it("never clears or holds a blocked label or a project outside the mandate", () => {
    fc.assert(
      fc.property(arbProposal, fc.nat(80), (p, n) => {
        const v = evaluate(mandate(), p, usage(n), NOW);
        if (p.labels.some((l) => l.toLowerCase() === "security") || !["PAY", "WEB"].includes(p.projectKey)) expect(v.decision).toBe("deny");
      }),
    );
  });

  it("more past usage never turns a refusal into anything else", () => {
    fc.assert(
      fc.property(arbProposal, fc.nat(40), fc.nat(40), (p, a, b) => {
        const low = evaluate(mandate(), p, usage(Math.min(a, b)), NOW).decision;
        const high = evaluate(mandate(), p, usage(Math.max(a, b)), NOW).decision;
        if (low === "deny") expect(high).toBe("deny");
      }),
    );
  });

  it("more changes waiting never make a verdict more permissive: a held change never becomes cleared", () => {
    const rank = { allow: 0, hold: 1, deny: 2 };
    fc.assert(
      fc.property(arbProposal, fc.integer({ min: 0, max: 40 }), fc.nat(40), fc.nat(40), (p, cap, a, b) => {
        const m = mandate({ maxPending: cap });
        const few = evaluate(m, p, [], NOW, Math.min(a, b)).decision;
        const many = evaluate(m, p, [], NOW, Math.max(a, b)).decision;
        expect(rank[many]).toBeGreaterThanOrEqual(rank[few]);
      }),
    );
  });
});
