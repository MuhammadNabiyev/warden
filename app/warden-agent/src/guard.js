/**
 * The guard: the only path through which an agent can change Jira.
 *
 * guardedWrite() resolves the facts from Jira, asks the policy engine, and then either runs the
 * write (Cleared), parks it for a person (Hold), or refuses it (Refused). Every outcome is written
 * to the ledger with the rule that fired, so the decision can be explained later.
 *
 * Order matters in three places:
 *   - facts before verdict: the engine judges what the change would really do, not its wording
 *   - slot before write:    the limits are taken in one atomic step (see store.reserveWrite)
 *   - record before write:  the ledger entry exists before Jira is touched; no record, no write
 */
import { decisionRights, projectOf, viewerFor } from "./access.js";
import { defaultMandate, expiryState } from "./policy/defaults.js";
import { evaluate } from "./policy/evaluate.js";
import * as jira from "./jira.js";
import { linkedGoals, protectedMatch } from "./graph.js";
import {
  alone,
  appendLedger,
  claim,
  countLongWaiting,
  dropClaim,
  findHeld,
  getApproval,
  getLedgerEntry,
  getMandate,
  heldKey,
  newId,
  recentUsage,
  releaseWrite,
  rememberHeld,
  reserveWrite,
  saveApproval,
  saveMandate,
  updateLedger,
} from "./store.js";

/** Loads the mandate, creating the conservative default on first use. */
export async function loadMandate() {
  const existing = await getMandate();
  // Mandates saved by an older version get the defaults of settings that did not exist yet.
  if (existing) return { maxPending: 25, secondPerson: false, ...existing };
  const fresh = defaultMandate();
  await saveMandate(fresh);
  return fresh;
}

/**
 * Agent runs: Rovo does not hand actions a stable run id, so writes by the same person within the
 * same ten-minute window count as one run. That is what the per-run limit protects.
 */
export const runIdFor = (accountId, now = new Date()) => `${accountId || "unknown"}:${Math.floor(now.getTime() / 600_000)}`;

/** Runs a write that the policy has cleared (or a person has approved). */
async function execute(kind, issueKey, args) {
  switch (kind) {
    case "transition":
      await jira.runTransition(issueKey, args.transitionId);
      return { status: args.toStatus };
    case "set_priority":
      await jira.setPriority(issueKey, args.priorityId);
      return { priority: args.priority };
    case "assign":
      await jira.assignIssue(issueKey, args.assigneeId);
      return { assignee: args.assigneeName };
    case "comment":
      return { commentId: await jira.addComment(issueKey, args.text) };
    default:
      throw new Error(`Unknown action ${kind}`);
  }
}

/** A short human summary of the requested change, e.g. "Priority: High → Highest". */
export function describeChange(kind, before, args) {
  if (kind === "transition") return `Status: ${before.status} → ${args.toStatus}`;
  if (kind === "set_priority") return `Priority: ${before.priority || "None"} → ${args.priority}`;
  if (kind === "assign") return `Assignee: ${before.assignee?.name || "Unassigned"} → ${args.assigneeName || args.assignee}`;
  return `Comment: “${String(args.text).slice(0, 80)}${String(args.text).length > 80 ? "…" : ""}”`;
}

/**
 * Has the field this change is about moved since the request was made, or the issue itself? Only
 * that field counts: approving a new priority must not void a waiting status change on the same
 * issue. Everything else (labels, type, project) is judged again by the rules.
 */
const FIELD = { transition: (f) => f.status, set_priority: (f) => f.priority, assign: (f) => f.assignee?.accountId || null, comment: () => null };
const changedSince = (kind, before, now) => before.issueKey !== now.issueKey || FIELD[kind](before) !== FIELD[kind](now);

const same = (a, b) => String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();

const MAX_COMMENT = 5000;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]*-[0-9]{1,10}$/;

/**
 * Turns the agent's words into the change Jira would really make. `problem` is set when the change
 * cannot be made at all (no such person, no such step in the workflow, nothing to change).
 */
async function resolveChange(kind, facts, args) {
  if (kind === "transition") {
    const { match, available } = await jira.findTransition(facts.issueKey, args.toStatus);
    // Many workflows let an issue "move" to the status it already has. That changes nothing.
    const stays = match ? match.toId === facts.statusId : same(facts.status, args.toStatus);
    if (stays) return { args, facts: {}, problem: { code: "ALREADY_SET", message: `${facts.issueKey} is already in ${facts.status}.` } };
    if (!match) {
      const problem = { code: "UNKNOWN_STATUS", message: `${facts.issueKey} cannot move to “${args.toStatus}” from ${facts.status}. Available: ${available.join(", ") || "none"}.` };
      return { args, facts: {}, problem };
    }
    return { args: { toStatus: match.toStatus, toStatusId: match.toId, transitionId: match.id }, facts: { toCategory: match.toCategory } };
  }
  if (kind === "set_priority") {
    const { match, available } = await jira.findPriority(args.priority);
    if (!match) return { args, facts: {}, problem: { code: "UNKNOWN_PRIORITY", message: `Jira has no priority named “${args.priority}”. Available: ${available.join(", ") || "none"}.` } };
    const set = same(facts.priority, match.name);
    return { args: { priority: match.name, priorityId: match.id }, facts: {}, problem: set ? { code: "ALREADY_SET", message: `${facts.issueKey} already has priority ${facts.priority}.` } : undefined };
  }
  if (kind === "assign") {
    const { match: user, people } = await jira.findUser(args.assignee);
    if (!user) {
      const problem = people.length
        ? { code: "AMBIGUOUS_USER", message: `“${args.assignee}” matches ${people.length} people: ${people.slice(0, 5).map((p) => p.displayName).join(", ")}. Use the full name or e-mail of one person.` }
        : { code: "UNKNOWN_USER", message: `No Jira user matches “${args.assignee}”.` };
      return { args, facts: {}, problem };
    }
    const resolved = { assignee: args.assignee, assigneeId: user.accountId, assigneeName: user.displayName };
    const onIssue = facts.assignee?.accountId === user.accountId;
    return {
      args: resolved,
      facts: { assigneeOutsideProject: !(await jira.isAssignable(facts.projectKey, user.accountId)) },
      problem: onIssue ? { code: "ALREADY_SET", message: `${facts.issueKey} is already assigned to ${user.displayName}.` } : undefined,
    };
  }
  const text = String(args.text);
  const tooLong = text.length > MAX_COMMENT;
  return { args: { text: text.slice(0, MAX_COMMENT) }, facts: {}, problem: tooLong ? { code: "COMMENT_TOO_LONG", message: `A comment may have at most ${MAX_COMMENT} characters; this one has ${text.length}.` } : undefined };
}

/** Teamwork Graph: is this work linked to a goal the mandate protects? */
async function goalContext(mandate, cloudId, issueId) {
  if (!(mandate.protectedGoals || []).length) return { goals: [], contextUnavailable: false };
  const graph = await linkedGoals(cloudId, issueId);
  if (!graph.ok) return { goals: [], contextUnavailable: true };
  return { goals: graph.goals, contextUnavailable: false, protectedGoal: protectedMatch(graph.goals, mandate.protectedGoals)?.name };
}

/** The facts about an issue in the shape the policy engine reads. */
export const proposalFor = (kind, facts, extra = {}) => ({
  kind,
  issueKey: facts.issueKey,
  projectKey: facts.projectKey,
  issueType: facts.issueType,
  labels: facts.labels,
  fromPriority: facts.priority,
  ...extra,
});

/**
 * @param {object} req
 * @param {"transition"|"set_priority"|"assign"|"comment"} req.kind
 * @param {string} req.issueKey
 * @param {object} req.args       action specific: toStatus | priority | assignee | text
 * @param {string} req.accountId  the person on whose behalf the agent acts
 * @param {"rovo"|"mcp"} req.source
 */
export async function guardedWrite({ kind, issueKey, args, accountId, source, cloudId }) {
  const now = new Date();
  const mandate = await loadMandate();
  const runId = runIdFor(accountId, now);
  const base = { id: newId("dec", now), at: now.toISOString(), source, actor: accountId, kind, issueKey: String(issueKey || "").trim().toUpperCase().slice(0, 60), args, runId, mandateVersion: mandate.version };
  const impossible = (reason, extra = {}) => appendLedger({ ...base, change: "", ...extra, status: "failed", verdict: { decision: "deny", reasons: [reason] } });

  if (!ISSUE_KEY.test(base.issueKey)) return impossible({ code: "NOT_AN_ISSUE_KEY", message: `“${base.issueKey}” is not one issue key. Use a key such as PAY-12, one issue per request.` });

  // Facts come from Jira, never from what the agent claims about the issue.
  let facts;
  try {
    facts = await jira.issueFacts(base.issueKey);
  } catch (e) {
    return impossible({ code: "ISSUE_UNREADABLE", message: `Warden could not read ${base.issueKey}: ${e.message}` });
  }

  let wanted;
  try {
    wanted = await resolveChange(kind, facts, args);
  } catch (e) {
    return impossible({ code: "CHANGE_UNREADABLE", message: `Warden could not check this change with Jira: ${e.message}` }, { before: facts });
  }
  const { goals, ...context } = await goalContext(mandate, cloudId, facts.issueId);
  const proposal = proposalFor(kind, facts, { priority: wanted.args.priority, toStatus: wanted.args.toStatus, ...wanted.facts, ...context, runId });
  const waiting = await countLongWaiting(now);
  const entry = { ...base, issueKey: facts.issueKey, args: wanted.args, before: facts, goals, change: describeChange(kind, facts, wanted.args) };

  // Asking again does not create a second request: while the first one waits and still needs a
  // person, the agent gets the same receipt back.
  const request = { issueKey: facts.issueKey, kind, args: wanted.args };
  const openTwin = async () => {
    const open = await findHeld(request);
    if (!open || changedSince(kind, open.before, facts)) return null;
    const others = (await recentUsage(now)).filter((u) => u.id !== open.decisionId);
    const stillHeld = evaluate({ ...mandate, maxPending: Infinity }, proposal, others, now).decision === "hold";
    const earlier = stillHeld && (await getLedgerEntry(open.decisionId));
    return earlier ? { ...earlier, repeated: true } : null;
  };
  const twin = await openTwin();
  if (twin) return twin;

  // Cleared and held changes both take a slot, so an agent cannot pass a limit by filling the
  // approval queue instead. Only a change that Jira can really make takes one.
  const { verdict, reserved } = await reserveWrite({ id: base.id, runId, now, judge: (usage) => evaluate(mandate, proposal, usage, now, waiting), accepts: (v) => v.decision !== "deny" && !wanted.problem });

  if (verdict.decision === "deny") return appendLedger({ ...entry, verdict, status: "refused" });
  if (wanted.problem) return impossible(wanted.problem, { before: facts, change: wanted.problem.code === "ALREADY_SET" ? "" : entry.change });

  if (!reserved) throw new Error("Warden could not reserve this write. Nothing was changed.");
  if (verdict.decision === "hold") {
    const approval = { id: newId("apr", now), decisionId: entry.id, decisionAt: entry.at, status: "pending", createdAt: entry.at, requestedBy: accountId, source, ...request, before: facts, change: entry.change, reasons: verdict.reasons, mandateVersion: mandate.version };
    // One at a time for the same change, so two identical calls cannot both open a request.
    const held = await alone(heldKey(request), accountId, null, async () => {
      const first = await openTwin();
      if (first) return first;
      try {
        const saved = await appendLedger({ ...entry, verdict, status: "pending", approvalId: approval.id });
        await saveApproval(approval);
        await rememberHeld(approval);
        return saved;
      } catch (e) {
        // Half a request cannot be decided, so take back what was saved of it.
        await Promise.allSettled([updateLedger(entry, { ...entry, verdict, status: "failed", error: e.message }), saveApproval({ ...approval, status: "failed" }), releaseWrite(entry.id)]);
        throw new Error(`Warden could not save this request, so nobody can approve it. Nothing was changed: ${e.message}`);
      }
    });
    if (held?.id !== entry.id) await releaseWrite(entry.id);
    return held || impossible({ code: "ALREADY_ASKED", message: "The same change is being requested at this very moment." }, { before: facts });
  }

  // Reading Jira takes a moment. A mandate that was paused, changed or ran out meanwhile wins.
  const latest = await loadMandate();
  if (latest.version !== mandate.version || expiryState(latest).expired) {
    await releaseWrite(base.id);
    return appendLedger({ ...entry, status: "refused", verdict: { decision: "deny", reasons: [{ code: "MANDATE_CHANGED", message: "The mandate changed or expired while this request was being checked. Ask again to have it judged by the current rules." }] } });
  }

  try {
    await appendLedger({ ...entry, verdict, status: "running" });
  } catch (e) {
    await releaseWrite(base.id).catch(() => {});
    throw new Error(`Warden could not record this change, so it was not made: ${e.message}`);
  }
  let result;
  try {
    result = await execute(kind, facts.issueKey, wanted.args);
  } catch (e) {
    // Without a clear no from Jira the change may have landed, so it keeps counting.
    if (!jira.refusedByJira(e)) return updateLedger(entry, { status: "interrupted", error: e.message });
    await releaseWrite(base.id).catch(() => {});
    return updateLedger(entry, { status: "failed", error: e.message });
  }
  // From here on the change is real. If the ledger cannot be updated, the entry stays "running"
  // and the slot stays taken; the agent still hears the truth.
  return updateLedger(entry, { status: "executed", result }).catch(() => ({ ...entry, verdict, status: "executed", result }));
}

/** May this person decide this held change? Returns { ok } or { ok: false, reason }. */
export async function mayDecide(approval, viewer, mandate, canDecide) {
  if (!(await canDecide(projectOf(approval.issueKey)))) return { ok: false, reason: `Only a Jira admin or an admin of ${projectOf(approval.issueKey)} can decide this.` };
  if (mandate.secondPerson && approval.requestedBy === viewer.accountId) return { ok: false, reason: "The mandate asks for a second person: you cannot approve a change requested in your own name." };
  return { ok: true };
}

/**
 * Did an earlier approval of this request get as far as the write, and was then cut off? Nobody can
 * tell whether that write landed, so it is never repeated. The request is closed instead.
 */
async function closeCutOff(approval) {
  const entry = await getLedgerEntry(approval.decisionId);
  if (!entry?.approvedAt) return null;
  const landed = entry.status === "approved";
  if (!landed) await updateLedger(entry, { status: "interrupted" });
  await saveApproval({ ...approval, status: landed ? "approved" : "interrupted", decidedBy: entry.approvedBy, decidedAt: entry.approvedAt });
  return {
    ok: false,
    message: landed
      ? "This request was already approved and written."
      : `An earlier approval of this change was cut off, so Warden cannot tell whether it was written. It was not repeated. Check ${approval.issueKey}, and ask the agent again if the change is missing.`,
  };
}

/**
 * A person approves a held write. Warden re-checks everything first: the person's rights, the
 * mandate (it may have been paused or changed), the limits, and the issue itself.
 */
export async function approve(approvalId, approverId) {
  const approval = await getApproval(approvalId);
  if (!approval) return { ok: false, message: "This request no longer exists." };
  if (approval.status !== "pending") return { ok: false, message: "This request was already processed." };

  const mandate = await loadMandate();
  const viewer = await viewerFor(approverId);
  const right = await mayDecide(approval, viewer, mandate, decisionRights(viewer));
  if (!right.ok) return { ok: false, message: right.reason };
  if (mandate.status !== "active") return { ok: false, message: `The mandate is ${mandate.status}. Resume it before approving agent writes.` };
  if (expiryState(mandate).expired) return { ok: false, message: "The mandate has expired. Renew it before approving agent writes." };

  const decision = { id: approval.decisionId, at: approval.decisionAt };
  // Close a request that can no longer run, in both the approval queue and the ledger.
  const close = async (status, message, extra = {}) => {
    const decidedAt = new Date().toISOString();
    await saveApproval({ ...approval, status, decidedBy: approverId, decidedAt, ...extra });
    await updateLedger(decision, { status, approvedBy: approverId, approvedAt: decidedAt, ...extra });
    if (status !== "interrupted") await releaseWrite(approval.decisionId).catch(() => {});
    return { ok: false, message };
  };

  let facts;
  try {
    facts = await jira.issueFacts(approval.issueKey);
  } catch (e) {
    return { ok: false, message: `Warden could not read ${approval.issueKey} again: ${e.message}. Nothing was written; the request is still waiting.` };
  }

  // Only one decision can ever win, so two people approving at once cannot write twice.
  const turn = await claim(`approval:${approval.id}`, approverId);
  if (!turn) return { ok: false, message: "Another person is already deciding this request." };
  const cutOff = await closeCutOff(approval);
  if (cutOff) return cutOff;
  if (changedSince(approval.kind, approval.before, facts)) return close("stale", "This issue changed while the request was waiting. Nothing was written; ask the agent again.");

  // So may the workflow: the step saved with the request could lead somewhere else by now.
  let args = approval.args;
  if (approval.kind === "transition") {
    const { match } = await jira.findStepTo(approval.issueKey, { statusId: args.toStatusId, status: args.toStatus }).catch(() => ({}));
    if (!match) {
      await dropClaim(turn);
      return { ok: false, message: `You cannot move ${approval.issueKey} to ${args.toStatus} right now, because Jira does not offer that step. Nothing was written; the request is still waiting.` };
    }
    args = { ...args, transitionId: match.id };
  }

  // The rules may have changed while the request waited: a person can lift a Hold, never a Refusal.
  const now = new Date();
  const proposal = proposalFor(approval.kind, facts, { priority: args.priority, toStatus: args.toStatus, runId: `${approverId}:approval:${approval.id}` });
  const { verdict: recheck } = await reserveWrite({ id: approval.decisionId, runId: proposal.runId, now, judge: (usage) => evaluate({ ...mandate, maxPending: Infinity }, proposal, usage, now), accepts: (v) => v.decision !== "deny", approved: true });
  if (recheck.decision === "deny") {
    const onlyLimits = recheck.reasons.every((r) => r.code.endsWith("_LIMIT"));
    if (onlyLimits) {
      await dropClaim(turn);
      return { ok: false, message: `${recheck.reasons.map((r) => r.message).join(" ")} Nothing was written; the request is still waiting.` };
    }
    return close("refused", `The mandate now refuses this change (${recheck.reasons.map((r) => r.code).join(", ")}). Nothing was written.`, { recheck });
  }

  if ((await loadMandate()).version !== mandate.version) {
    await dropClaim(turn);
    return { ok: false, message: "The mandate changed a moment ago. Nothing was written; the request is still waiting, so you can decide again." };
  }

  // The request stays "pending" until the write is done. If this run is cut off, closeCutOff()
  // finds the approval time in the ledger and never writes the same change twice.
  await updateLedger(decision, { status: "running", approvedBy: approverId, approvedAt: now.toISOString() });
  let result;
  try {
    result = await execute(approval.kind, approval.issueKey, args);
  } catch (e) {
    if (!jira.refusedByJira(e)) return close("interrupted", `Jira did not answer, so Warden cannot tell whether the change was written. Check ${approval.issueKey}.`, { error: e.message });
    return close("failed", `Jira refused the change: ${e.message}`, { error: e.message });
  }
  // The change is real from here on, so a storage error must not read as "nothing happened".
  await Promise.allSettled([updateLedger(decision, { status: "approved", result }), saveApproval({ ...approval, status: "approved", decidedBy: approverId, decidedAt: now.toISOString(), result })]);
  return { ok: true, message: `Approved. ${approval.issueKey} changed with your Jira permissions (${approval.change}).` };
}

export async function decline(approvalId, approverId) {
  const approval = await getApproval(approvalId);
  if (!approval || approval.status !== "pending") return { ok: false, message: "This request was already processed." };
  // The person who asked may always withdraw their own request; anybody else needs the right to decide.
  const viewer = await viewerFor(approverId);
  if (approval.requestedBy !== approverId && !(await decisionRights(viewer)(projectOf(approval.issueKey)))) {
    return { ok: false, message: `Only a Jira admin or an admin of ${projectOf(approval.issueKey)} can decide this.` };
  }
  if (!(await claim(`approval:${approval.id}`, approverId))) return { ok: false, message: "Another person is already deciding this request." };
  const cutOff = await closeCutOff(approval);
  if (cutOff) return cutOff;
  const decidedAt = new Date().toISOString();
  await saveApproval({ ...approval, status: "declined", decidedBy: approverId, decidedAt });
  await updateLedger({ id: approval.decisionId, at: approval.decisionAt }, { status: "declined", approvedBy: approverId, approvedAt: decidedAt });
  await releaseWrite(approval.decisionId).catch(() => {});
  return { ok: true, message: "Declined. Nothing was written." };
}

// ---------- Undo ----------

/** What undoing this entry would do, e.g. "Status: Done → To Do", or null when it cannot be undone. */
export function undoChange(entry) {
  if (!["executed", "approved"].includes(entry.status) || !entry.result || !entry.before) return null;
  const { before, args, kind, result } = entry;
  if (kind === "transition") return before.status ? `Status: ${result.status} → ${before.status}` : null;
  if (kind === "set_priority") return before.priority ? `Priority: ${args.priority} → ${before.priority}` : null;
  if (kind === "assign") return `Assignee: ${args.assigneeName} → ${before.assignee?.name || "Unassigned"}`;
  return result.commentId ? "Delete the comment" : null;
}

/** Does the field still have the value the agent gave it? If not, somebody else's change wins. */
function untouched(entry, facts) {
  if (entry.kind === "transition") return same(facts.status, entry.result.status);
  if (entry.kind === "set_priority") return same(facts.priority, entry.args.priority);
  if (entry.kind === "assign") return facts.assignee?.accountId === entry.args.assigneeId;
  return true;
}

/** Puts one agent change back, with the permissions of the person who asks for it. */
export async function undo(entryId, personId) {
  const entry = await getLedgerEntry(entryId);
  const change = entry && undoChange(entry);
  if (!change) return { ok: false, message: "This change cannot be undone." };
  const viewer = await viewerFor(personId);
  if (entry.actor !== personId && !(await decisionRights(viewer)(projectOf(entry.issueKey)))) {
    return { ok: false, message: "Only the person who asked for this change, or an admin, can undo it." };
  }
  const turn = await claim(`undo:${entry.id}`, personId);
  if (!turn) return { ok: false, message: "This change is already being undone." };
  try {
    const facts = await jira.issueFacts(entry.issueKey);
    if (!untouched(entry, facts)) {
      await dropClaim(turn);
      return { ok: false, message: `${entry.issueKey} changed after the agent's edit, so Warden left it alone.` };
    }
    await revert(entry);
  } catch (e) {
    await dropClaim(turn);
    return { ok: false, message: `Could not undo: ${e.message}.` };
  }
  const recorded = await updateLedger(entry, { status: "undone", undoneBy: personId, undoneAt: new Date().toISOString(), undoChange: change }).catch(() => null);
  return { ok: true, message: `Undone on ${entry.issueKey} (${change}).${recorded ? "" : " Warden could not update its record, which still shows the change as written."}` };
}

/** The write that puts one entry back. */
async function revert({ kind, issueKey, before, result }) {
  if (kind === "comment") return jira.deleteComment(issueKey, result.commentId);
  if (kind === "assign") return jira.assignIssue(issueKey, before.assignee?.accountId || null);
  if (kind === "set_priority") {
    const { match } = await jira.findPriority(before.priority);
    if (!match) throw new Error(`Jira no longer has the priority ${before.priority}`);
    return jira.setPriority(issueKey, match.id);
  }
  const { match, available } = await jira.findStepTo(issueKey, before);
  if (!match) throw new Error(`the workflow has no step back to ${before.status}. Available: ${available.join(", ") || "none"}`);
  return jira.runTransition(issueKey, match.id);
}

/** The text a Rovo agent (or MCP client) gets back: the verdict, the change and every rule. */
export function receiptText(entry) {
  const lines = [];
  const head = {
    executed: "CLEARED · executed",
    pending: entry.repeated ? "HOLD · this exact change is already waiting for a person" : "HOLD · waiting for a person (nothing changed yet)",
    refused: "REFUSED · nothing was written",
    failed: entry.verdict?.decision === "allow" ? "FAILED · the rules allow it, but Jira refused it; nothing was written" : "NOT POSSIBLE · nothing was written",
    interrupted: "UNKNOWN · Jira did not answer, so the change may or may not have been made",
  }[entry.status];
  lines.push(`Warden verdict for ${entry.issueKey}: ${head}`);
  if (entry.change) lines.push(`Change: ${entry.change}`);
  for (const r of entry.verdict?.reasons || []) lines.push(`- ${r.code}: ${r.message}`);
  if (entry.error) lines.push(`Jira said: ${entry.error}`);
  if (entry.status === "pending") lines.push("A Jira or project admin can approve or decline it on the issue itself or on the Warden page (Apps → Warden). Do not retry or work around this.");
  if (entry.status === "interrupted") lines.push("Do not repeat it. Ask the user to look at the issue first.");
  if (entry.status === "refused") lines.push("Do not retry, rephrase or use another tool to make this change. Tell the user which rule applies.");
  lines.push(`Decision id: ${entry.id} · mandate v${entry.mandateVersion ?? "?"}`);
  return lines.join("\n");
}
