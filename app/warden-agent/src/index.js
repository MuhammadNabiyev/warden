/**
 * Entry points declared in manifest.yml.
 *
 * - Rovo action handlers (and the same functions exposed as MCP tools): every Jira write goes
 *   through guardedWrite(); reads (search, explain, preview) are free.
 * - `handler`: the resolver behind the Warden page and the Warden panel on an issue (UI Kit).
 *   Everyone can open those, so each function checks the person first (see access.js).
 * - `issueStatus`: the small label on the collapsed issue panel.
 */
import Resolver from "@forge/resolver";
import { ADMIN_ONLY, decisionRights, projectOf, viewerFor } from "./access.js";
import { approve, decline, guardedWrite, loadMandate, mayDecide, receiptText, undo, undoChange } from "./guard.js";
import * as jira from "./jira.js";
import { expiryIn, expiryState, sanitizeMandate } from "./policy/defaults.js";
import { alone, canLookUp, issueHistory, listLedger, listPending, recentUsage, saveMandate } from "./store.js";
import { seedDemo } from "./demo.js";
import { linkedGoals } from "./graph.js";
import { ledgerCsv } from "./export.js";
import { issueStanding, judgePlan, planText } from "./plan.js";

/** Rovo passes the inputs in `payload`; the calling user's id sits in the context. */
const accountOf = (payload, context) => context?.principal?.accountId || context?.accountId || payload?.context?.accountId || null;

/**
 * Rovo actions do not always carry `cloudId`; the install context (ari:cloud:jira::site/<cloudId>)
 * always names the site, so fall back to it. Without a site Warden cannot ask the Teamwork Graph.
 */
const cloudOf = (payload, context) =>
  context?.cloudId || payload?.context?.cloudId || payload?.cloudId || String(context?.installContext || payload?.context?.installContext || "").split("/").pop() || undefined;

/** MCP clients and Rovo both land here; the source is recorded in the ledger. */
const sourceOf = (payload, context) => (String(context?.moduleKey || payload?.context?.moduleKey || "").includes("mcp") ? "mcp" : "rovo");

const missing = (name) => `Warden needs “${name}” to do this. Ask the user for it.`;

// ---------- Rovo actions: guarded writes ----------

export async function transitionIssue(payload, context) {
  if (!payload.issueKey || !payload.toStatus) return missing(!payload.issueKey ? "issueKey" : "toStatus");
  const entry = await guardedWrite({ kind: "transition", issueKey: payload.issueKey, args: { toStatus: payload.toStatus }, accountId: accountOf(payload, context), source: sourceOf(payload, context), cloudId: cloudOf(payload, context) });
  return receiptText(entry);
}

export async function setPriority(payload, context) {
  if (!payload.issueKey || !payload.priority) return missing(!payload.issueKey ? "issueKey" : "priority");
  const entry = await guardedWrite({ kind: "set_priority", issueKey: payload.issueKey, args: { priority: payload.priority }, accountId: accountOf(payload, context), source: sourceOf(payload, context), cloudId: cloudOf(payload, context) });
  return receiptText(entry);
}

export async function assignIssue(payload, context) {
  if (!payload.issueKey || !payload.assignee) return missing(!payload.issueKey ? "issueKey" : "assignee");
  const entry = await guardedWrite({ kind: "assign", issueKey: payload.issueKey, args: { assignee: payload.assignee }, accountId: accountOf(payload, context), source: sourceOf(payload, context), cloudId: cloudOf(payload, context) });
  return receiptText(entry);
}

export async function commentIssue(payload, context) {
  if (!payload.issueKey || !payload.text) return missing(!payload.issueKey ? "issueKey" : "text");
  const entry = await guardedWrite({ kind: "comment", issueKey: payload.issueKey, args: { text: payload.text }, accountId: accountOf(payload, context), source: sourceOf(payload, context), cloudId: cloudOf(payload, context) });
  return receiptText(entry);
}

// ---------- Rovo actions: free reads ----------

export async function searchIssues(payload) {
  const jql = payload.jql || jira.RECENT;
  try {
    const { issues, more } = await jira.searchIssues(jql, 20);
    if (issues.length === 0) return "No issues match.";
    const lines = issues.map((i) => `${i.key} · ${i.summary} · ${i.status} · ${i.priority}${i.labels.length ? ` · labels: ${i.labels.join(", ")}` : ""}`);
    return [...lines, ...(more ? ["More issues match. These are the first 20."] : [])].join("\n");
  } catch (e) {
    return `Search failed: ${e.message}`;
  }
}

/** Judges a bulk change before anything runs, so the agent can show the outcome first. */
export async function previewChange(payload, context) {
  if (!payload.jql) return missing("jql");
  const kind = { transition: "transition", status: "transition", set_priority: "set_priority", priority: "set_priority", comment: "comment" }[String(payload.change || "transition").toLowerCase()];
  if (!kind) return "Warden can preview three kinds of change: transition, set_priority and comment.";
  if (kind !== "comment" && !payload.value) return missing(kind === "transition" ? "value (the target status)" : "value (the new priority)");
  try {
    const plan = await judgePlan(await loadMandate(), { jql: payload.jql, kind, toStatus: payload.value, priority: payload.value, max: 50 }, { accountId: accountOf(payload, context), cloudId: cloudOf(payload, context) });
    return planText(plan);
  } catch (e) {
    return `Preview failed: ${e.message}`;
  }
}

export async function explainMandate() {
  const m = await loadMandate();
  const { expired } = expiryState(m);
  return [
    `Mandate “${m.name}” (v${m.version}, ${expired ? "EXPIRED on" : `${m.status}, expires`} ${m.expiresAt.slice(0, 10)}).`,
    ...(expired || m.status !== "active" ? [`Every change is refused until a Jira admin ${expired ? "renews" : "resumes"} the mandate on the Warden page.`] : []),
    `Allowed actions: ${m.kinds.join(", ") || "none"}.`,
    `Projects: ${m.projects.join(", ") || "none yet (an admin must add projects on the Warden page)"}.`,
    `Never touched: issues labelled ${m.blockedLabels.join(", ") || "-"}; ${m.protectedTypes.join(", ") || "no"} issue types.`,
    `Needs a person first: labels ${m.holdLabels.join(", ") || "-"}; priorities ${m.holdPriorities.join(", ") || "-"}; statuses ${(m.holdStatuses || []).join(", ") || "-"}; more than ${m.holdAboveRun} writes in one run.`,
    `Protected goals (Teamwork Graph): ${(m.protectedGoals || []).join(", ") || "none"}; work linked to them needs a person first.`,
    `Limits: ${m.limits.perRun} per run, ${m.limits.perHour} per hour, ${m.limits.perDay} per day; at most ${m.maxPending} changes may wait for a person.`,
  ].join("\n");
}

// ---------- Resolver for the Warden page and the issue panel ----------

const resolver = new Resolver();

const describeMandate = (mandate) => ({ ...mandate, ...expiryState(mandate) });

/** A ledger entry as the page shows it: can this person undo it, and what would that do? */
async function withUndo(entry, viewer, canDecide) {
  const change = canLookUp(entry) && undoChange(entry);
  const canUndo = Boolean(change) && (entry.actor === viewer.accountId || (await canDecide(projectOf(entry.issueKey))));
  return { ...entry, canUndo, undoChange: change || entry.undoChange };
}

async function withDecision(approval, viewer, mandate, canDecide) {
  const right = await mayDecide(approval, viewer, mandate, canDecide);
  return { ...approval, canDecide: right.ok, cannotDecideReason: right.reason, canWithdraw: approval.requestedBy === viewer.accountId };
}

/**
 * Records keep summaries, labels and comments, so they are only shown to people who may open the
 * issue in Jira today. A Jira admin still sees that the decision happened, without its content.
 */
const HIDDEN = "Details are hidden, because you cannot open this issue in Jira.";
const isOpen = (record, open) => !record.before?.issueId || open.has(String(record.before.issueId));
const masked = (reasons = []) => reasons.map(({ code }) => ({ code, message: HIDDEN }));
const redact = ({ before, goals, result, error, ...record }) => ({
  ...record,
  hidden: true,
  args: {},
  change: "",
  ...(record.verdict ? { verdict: { ...record.verdict, reasons: masked(record.verdict.reasons) } } : { reasons: masked(record.reasons), canDecide: false, cannotDecideReason: HIDDEN }),
});

resolver.define("getState", async ({ context }) => {
  const now = new Date();
  const [viewer, mandate, pending, entries, usage] = await Promise.all([viewerFor(context.accountId), loadMandate(), listPending(), listLedger(500), recentUsage(now)]);
  const canDecide = decisionRights(viewer);
  // The ledger names issues from every project, so only Jira admins see all of it.
  const ledger = (viewer.isAdmin ? entries : entries.filter((e) => e.actor === viewer.accountId)).slice(0, 100);
  const open = await jira.visibleIssues([...new Set([...pending, ...ledger].map((r) => r.before?.issueId).filter(Boolean))]);
  const shown = async (records, decorate) => (await Promise.all(records.map((r) => (isOpen(r, open) ? decorate(r) : viewer.isAdmin ? redact(r) : null)))).filter(Boolean);
  const approvals = await shown(pending, (a) => withDecision(a, viewer, mandate, canDecide));
  const hourAgo = now.getTime() - 3_600_000;
  return {
    viewer,
    mandate: describeMandate(mandate),
    approvals: approvals.filter((a) => a.canDecide || viewer.isAdmin || a.requestedBy === viewer.accountId),
    ledger: await shown(ledger, (e) => withUndo(e, viewer, canDecide)),
    scope: viewer.isAdmin ? "all" : "mine",
    usage: { hour: usage.filter((u) => new Date(u.at).getTime() > hourAgo).length, day: usage.length },
  };
});

/** The panel on one issue: what may an agent do here, what is waiting, what did agents change? */
resolver.define("getIssue", async ({ context }) => {
  const issueKey = context.extension?.issue?.key;
  // Reading the issue as the viewer also proves that they may see it.
  const [viewer, mandate, facts, pending, history] = await Promise.all([viewerFor(context.accountId), loadMandate(), jira.issueFacts(issueKey), listPending(), issueHistory(issueKey)]);
  const canDecide = decisionRights(viewer);
  const { standing, inScope } = await issueStanding(mandate, facts, context.cloudId);
  return {
    viewer,
    issueKey,
    mandate: describeMandate(mandate),
    inScope,
    standing,
    pending: await Promise.all(pending.filter((a) => a.issueKey === issueKey).map((a) => withDecision(a, viewer, mandate, canDecide))),
    history: await Promise.all(history.map((e) => withUndo(e, viewer, canDecide))),
  };
});

/** Registers a resolver function that only a Jira admin may call. */
const defineForAdmins = (name, run) =>
  resolver.define(name, async (req) => ((await viewerFor(req.context.accountId)).isAdmin ? run(req) : ADMIN_ONLY));

/**
 * Saves a change to the mandate as a new version, with the person who made it. `change` gets the
 * mandate as it is at that moment, one admin at a time, so a save never undoes somebody's revoke.
 */
const BUSY = { ok: false, message: "Somebody else is saving the mandate. Try again in a moment." };
const changeMandate = (accountId, change) =>
  alone("mandate", accountId, BUSY, async () => {
    const current = await loadMandate();
    const result = change(current);
    if (result.error) return { ok: false, message: result.error };
    const mandate = { ...current, ...result, version: (current.version || 1) + 1, updatedAt: new Date().toISOString(), updatedBy: accountId };
    await saveMandate(mandate);
    return { ok: true, mandate: describeMandate(mandate) };
  });

defineForAdmins("saveMandate", ({ payload, context }) =>
  changeMandate(context.accountId, (current) => {
    // The form was filled in from one version. If the rules moved on meanwhile, saving it would
    // silently put old rules back.
    const from = Number(payload.mandate?.version);
    if (from && from !== current.version) return { error: `The mandate changed while you were editing (it is now version ${current.version}). Refresh the page and apply your changes again.` };
    const { mandate, error } = sanitizeMandate(payload.mandate || {}, current);
    return error ? { error } : mandate;
  }),
);

defineForAdmins("setStatus", async ({ payload, context }) => {
  if (!["active", "paused", "revoked"].includes(payload.status)) return { ok: false, message: "Unknown status." };
  return changeMandate(context.accountId, () => ({ status: payload.status }));
});

defineForAdmins("renewMandate", async ({ payload, context }) => {
  const days = Math.min(Math.max(Math.round(Number(payload?.days)) || 30, 1), 365);
  return changeMandate(context.accountId, () => ({ expiresAt: expiryIn(days) }));
});

/** The ledger as CSV, for auditors and spreadsheets. The export is the full record, admins only. */
const MAX_EXPORT = 5000;
defineForAdmins("exportLedger", async () => {
  const entries = await listLedger(MAX_EXPORT + 1);
  const rows = entries.slice(0, MAX_EXPORT);
  const complete = entries.length <= MAX_EXPORT;
  return { csv: ledgerCsv(rows), count: rows.length, complete, message: complete ? `${rows.length} decisions exported.` : `The newest ${MAX_EXPORT} decisions were exported. Older ones are not in this file.` };
});

/** Loads demo issues into a project and adds that project to the mandate. */
defineForAdmins("seedDemo", async ({ payload, context }) => {
  const projectKey = String(payload.projectKey || "").trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]{1,9}$/.test(projectKey)) return { ok: false, message: "Enter a project key such as PAY." };
  try {
    const created = await seedDemo(projectKey);
    const listed = (await loadMandate()).projects.includes(projectKey);
    const added = listed ? { ok: true } : await changeMandate(context.accountId, (m) => ({ projects: [...new Set([...m.projects, projectKey])] }));
    if (!added.ok) return { ok: false, message: `Created ${created.length} demo issues, but ${projectKey} is not in the mandate yet. Add it on the Mandate tab.` };
    return { ok: true, message: `Created ${created.length} demo issues (${created[0]} to ${created[created.length - 1]})${listed ? "" : ` and added ${projectKey} to the mandate`}.` };
  } catch (e) {
    return { ok: false, message: `Could not create demo issues in ${projectKey}: ${e.message}` };
  }
});

// approve, decline and undo check the person's rights themselves, for the project in question.
resolver.define("approve", async ({ payload, context }) => approve(payload.id, context.accountId));
resolver.define("decline", async ({ payload, context }) => decline(payload.id, context.accountId));
resolver.define("undo", async ({ payload, context }) => undo(payload.id, context.accountId));

/** Projects, statuses and priorities for the pickers, as far as this person may see them. */
resolver.define("getOptions", () => jira.mandateOptions());

/** The simulator: judges a bulk plan against the live mandate without writing anything. */
resolver.define("simulate", async ({ payload, context }) => {
  try {
    return await judgePlan(await loadMandate(), payload, { accountId: context.accountId, cloudId: context.cloudId });
  } catch (e) {
    return { error: e.message };
  }
});

/** Setup check for connected context: which goals does the Teamwork Graph link to this issue? */
resolver.define("checkGraph", async ({ payload, context }) => {
  try {
    const facts = await jira.issueFacts(String(payload.issueKey || "").trim().toUpperCase());
    const graph = await linkedGoals(context.cloudId, facts.issueId);
    return graph.ok
      ? { ok: true, message: graph.goals.length ? `${facts.issueKey} is linked to: ${graph.goals.map((g) => g.name).join(", ")}.` : `Teamwork Graph answered: ${facts.issueKey} has no linked goals.` }
      : { ok: false, message: `Teamwork Graph could not be checked: ${graph.error}` };
  } catch (e) {
    return { ok: false, message: e.message };
  }
});

export const handler = resolver.getDefinitions();

/** The label next to "Warden" on a collapsed issue panel. */
export async function issueStatus(payload) {
  const issueKey = payload?.extension?.issue?.key;
  const waiting = issueKey ? (await listPending()).filter((a) => a.issueKey === issueKey).length : 0;
  return waiting > 0 ? { status: { type: "lozenge", value: { label: `${waiting} waiting`, type: "moved" } } } : {};
}
