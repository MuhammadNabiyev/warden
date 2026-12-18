/**
 * Judging without writing: whole plans (the simulator and the agent's preview action) and the
 * standing of a single issue (the panel on an issue).
 */
import { proposalFor, runIdFor } from "./guard.js";
import { linkedGoals, protectedMatch } from "./graph.js";
import * as jira from "./jira.js";
import { evaluate, evaluatePlan } from "./policy/evaluate.js";
import { countLongWaiting, recentUsage } from "./store.js";

/** Protected goals of one issue, or a note that the graph could not answer. */
async function goalFacts(mandate, cloudId, issueId) {
  if (!(mandate.protectedGoals || []).length) return {};
  const graph = await linkedGoals(cloudId, issueId);
  return graph.ok ? { protectedGoal: protectedMatch(graph.goals, mandate.protectedGoals)?.name } : { contextUnavailable: true };
}

/**
 * Every issue the JQL returns becomes one proposed write of the chosen kind, judged by the same
 * engine, with the same usage and the same Teamwork Graph context as a real write. Issues that have
 * the value already, or that Jira would not let this person move there, are only counted.
 */
export async function judgePlan(mandate, { jql, kind = "transition", toStatus, priority, max }, { accountId, cloudId }) {
  const now = new Date();
  const limit = Math.min(Number(max) || 40, 50);
  let target = {};
  if (kind === "transition") {
    const status = await jira.siteStatus(toStatus);
    if (!status) throw new Error(`This site has no status named “${toStatus}”.`);
    target = { toStatus: status.name, toCategory: status.category };
  } else if (kind === "set_priority") {
    const { match, available } = await jira.findPriority(priority);
    if (!match) throw new Error(`Jira has no priority named “${priority || ""}”. Available: ${available.join(", ") || "none"}.`);
    target = { priority: match.name };
  }

  const [found, usage, waiting] = await Promise.all([jira.searchIssues(jql || jira.RECENT, limit, { steps: kind === "transition" }), recentUsage(now), countLongWaiting(now)]);
  const already = (i) => (kind === "transition" && i.status === target.toStatus) || (kind === "set_priority" && i.priority === target.priority);
  const stuck = (i) => kind === "transition" && i.next && !i.next.includes(target.toStatus);
  const changing = found.issues.filter((i) => !already(i));
  const issues = changing.filter((i) => !stuck(i));
  // The current run, so the preview knows what the agent has already used up.
  const runId = runIdFor(accountId, now);
  const proposals = await Promise.all(
    issues.map(async (i) => proposalFor(kind, { issueKey: i.key, projectKey: i.key.split("-")[0], issueType: i.type, labels: i.labels, priority: i.priority }, { ...target, ...(await goalFacts(mandate, cloudId, i.id)), runId })),
  );
  const rows = evaluatePlan(mandate, proposals, usage, now, waiting).map(({ verdict }, n) => ({ issueKey: issues[n].key, summary: issues[n].summary, decision: verdict.decision, reasons: verdict.reasons }));
  const count = (d) => rows.filter((r) => r.decision === d).length;
  return { rows, summary: { allow: count("allow"), hold: count("hold"), deny: count("deny") }, notes: planNotes({ unchanged: found.issues.length - changing.length, noStep: changing.length - issues.length, more: found.more, limit, toStatus: target.toStatus }) };
}

/** What the totals leave out, in words. Nothing is skipped silently. */
function planNotes({ unchanged, noStep, more, limit, toStatus }) {
  const issues = (n) => (n === 1 ? "1 issue" : `${n} issues`);
  return [
    ...(unchanged ? [`${issues(unchanged)} already ${unchanged === 1 ? "has" : "have"} this value.`] : []),
    ...(noStep ? [`Jira offers no step to ${toStatus} for ${issues(noStep)}.`] : []),
    ...(more ? [`More issues match. Only the first ${limit} were checked.`] : []),
  ];
}

/** The plan as text for the agent: totals first, then the issues grouped by verdict and rule. */
export function planText({ rows, summary, notes = [] }) {
  if (rows.length === 0) return notes.length ? `Nothing to change. ${notes.join(" ")}` : "No issues match, so there is nothing to change.";
  const groups = new Map();
  for (const r of rows) {
    const word = { allow: "CLEARED", hold: "HOLD", deny: "REFUSED" }[r.decision];
    const key = `${word}${r.reasons.length ? ` (${r.reasons.map((x) => x.code).join(", ")})` : ""}`;
    groups.set(key, [...(groups.get(key) || []), r.issueKey]);
  }
  return [
    `Preview of ${rows.length} ${rows.length === 1 ? "change" : "changes"}. Nothing was written.`,
    `${summary.allow} would be cleared, ${summary.hold} would wait for a person, ${summary.deny} would be refused.`,
    ...[...groups].map(([key, issues]) => `- ${key}: ${issues.join(", ")}`),
    ...notes,
  ].join("\n");
}

/**
 * What an agent may do with this issue in general, before any particular change is proposed. Limits
 * and targets are left out, because they depend on the moment and on the change.
 */
export async function issueStanding(mandate, facts, cloudId) {
  const kind = mandate.kinds[0] || "comment";
  const proposal = proposalFor(kind, { ...facts, priority: undefined }, { ...(await goalFacts(mandate, cloudId, facts.issueId)), runId: "standing" });
  const open = { ...mandate, limits: { perRun: Infinity, perHour: Infinity, perDay: Infinity }, holdAboveRun: Infinity, maxPending: Infinity };
  const inScope = mandate.projects.some((p) => p.toUpperCase() === String(facts.projectKey).toUpperCase());
  return { standing: evaluate(open, proposal, [], new Date()), inScope };
}
