/**
 * Storage for Warden, built on Forge Key-Value Storage (@forge/kvs).
 *
 * Keys are designed so that a simple "begins with" query returns records in a useful order:
 *   mandate:default                    the active mandate (one per install in this version)
 *   ledger:<reverse-time>:<id>         every decision, newest first
 *   issue:<KEY>:<reverse-time>:<id>    pointer to the same decision, for the panel on an issue
 *   approval:<id>                      a held write, kept after it is decided
 *   pending:<id>                       marker that exists only while that held write waits
 *   held:<KEY>:<kind>:<digest>         the open request for exactly this change, to avoid duplicates
 *   usage:head, usage:at:<n>           the write budget (see reserveWrite)
 *   claim:<what>                       a one-time right, such as deciding one request (see claim)
 *
 * Two facts about KVS shape this file: queries are eventually consistent while get() is strictly
 * consistent, and a set() with keyPolicy FAIL_IF_EXISTS succeeds for exactly one caller. So lists
 * may come from queries, but nothing that decides whether a write may run ever does.
 *
 * KVS only works from backend code (resolvers and Rovo action handlers), never from the browser.
 */
import { kvs, WhereConditions } from "@forge/kvs";

const MANDATE_KEY = "mandate:default";
const MAX_TIME = 9_999_999_999_999;
const DAY = 24 * 3_600_000;

/** Reverse timestamp, zero-padded, so newer entries sort first. */
const reverseTime = (ms) => String(MAX_TIME - ms).padStart(13, "0");

/** An id that carries its own creation time, e.g. dec_mjk2x1ab9f3k2z. */
export const newId = (prefix, date = new Date()) => `${prefix}_${date.getTime().toString(36)}${Math.random().toString(36).slice(2, 8).padEnd(6, "0")}`;

const timeOfId = (id) => parseInt(String(id).split("_").pop().slice(0, -6), 36);

export const getMandate = () => kvs.get(MANDATE_KEY);
export const saveMandate = (mandate) => kvs.set(MANDATE_KEY, mandate);

/** Creates a key only if nobody has yet. Returns false when somebody else was first. */
async function setIfAbsent(key, value, ttlHours) {
  try {
    await kvs.set(key, value, { keyPolicy: "FAIL_IF_EXISTS", ...(ttlHours ? { ttl: { value: ttlHours, unit: "HOURS" } } : {}) });
    return true;
  } catch (e) {
    if (/exist/i.test(`${e.code || ""} ${e.message || ""}`)) return false;
    throw e;
  }
}

/** Reads every record whose key begins with `prefix`, following cursors, up to `max` records. */
async function readAll(prefix, max = 500) {
  const out = [];
  let cursor;
  do {
    let query = kvs.query().where("key", WhereConditions.beginsWith(prefix)).limit(100);
    if (cursor) query = query.cursor(cursor);
    const page = await query.getMany();
    out.push(...page.results.map((r) => r.value));
    cursor = page.nextCursor;
  } while (cursor && out.length < max);
  return out.slice(0, max);
}

// ---------- Ledger ----------

const ledgerKey = (entry) => `ledger:${reverseTime(new Date(entry.at).getTime())}:${entry.id}`;

export async function appendLedger(entry) {
  const key = ledgerKey(entry);
  await kvs.set(key, entry);
  // Only an issue that Jira confirmed gets a pointer, so made-up keys cannot crowd out its history.
  if (entry.before) await kvs.set(`issue:${entry.before.issueKey}:${reverseTime(new Date(entry.at).getTime())}:${entry.id}`, key);
  return entry;
}

/** Adds what happened later to an existing entry. The original request and verdict stay as they were. */
export async function updateLedger({ id, at }, patch) {
  const key = ledgerKey({ id, at });
  const entry = { ...(await kvs.get(key)), ...patch, id, at };
  await kvs.set(key, entry);
  return entry;
}

/** One decision by id. Ids carry their time, so no query is needed. */
export async function getLedgerEntry(id) {
  const time = timeOfId(id);
  return Number.isFinite(time) ? kvs.get(`ledger:${reverseTime(time)}:${id}`) : undefined;
}

/** Entries from before ids carried their time cannot be looked up by id, so they cannot be undone. */
export const canLookUp = (entry) => timeOfId(entry.id) === new Date(entry.at).getTime();

/** The newest decisions. Entries that can still change are read again, because queries may lag. */
export async function listLedger(max = 200) {
  const entries = await readAll("ledger:", max);
  return Promise.all(entries.map((e, i) => (i < 20 || e.status === "pending" || e.status === "running" ? refresh(e) : e)));
}

const refresh = async (entry) => settle((await kvs.get(ledgerKey(entry))) || entry);

/** Functions live 25 seconds at most, so a change still "running" after a minute was cut off. */
const settle = (entry) => (entry.status === "running" && Date.now() - new Date(entry.approvedAt || entry.at).getTime() > 60_000 ? { ...entry, status: "interrupted" } : entry);

export async function issueHistory(issueKey, max = 10) {
  const keys = await readAll(`issue:${issueKey}:`, max);
  return (await Promise.all(keys.map((key) => kvs.get(key)))).filter(Boolean).map(settle);
}

// ---------- Write budget ----------

/**
 * The budget behind the per-run, hourly and daily limits.
 *
 * An agent can fire many writes in parallel, so "count the past writes, then write" would let a
 * burst through. Instead the usage window is a chain of numbered snapshots. Taking a slot means
 * creating snapshot n+1 from snapshot n, and only one caller can create a given number. Whoever
 * loses reads the winner's snapshot, is judged again against it, and tries the next number.
 *
 * usage:head is only a hint that saves reads; a stale hint costs a few extra steps, never a slot.
 */
const HEAD = "usage:head";
const slot = (n) => `usage:at:${n}`;
const MAX_TRIES = 40;

async function currentUsage() {
  let n = (await kvs.get(HEAD)) || 0;
  let window = n ? (await kvs.get(slot(n)))?.window || [] : [];
  for (let next = await kvs.get(slot(n + 1)); next; next = await kvs.get(slot(n + 1))) {
    n += 1;
    window = next.window;
  }
  return { n, window };
}

/** Applies `change` to the newest window. `change` returns the next window, or null to stop. */
async function updateUsage(change) {
  let { n, window } = await currentUsage();
  for (let i = 0; i < MAX_TRIES; i += 1) {
    const next = change(window);
    if (!next) return false;
    if (await setIfAbsent(slot(n + 1), { window: next }, 72)) {
      await kvs.set(HEAD, n + 1).catch(() => {});
      return true;
    }
    n += 1;
    window = (await kvs.get(slot(n)))?.window || window;
  }
  throw new Error("Too many agent writes at the same moment. Nothing was written; try again.");
}

const lastDay = (window, now) => window.filter((u) => new Date(u.at).getTime() > now.getTime() - DAY);

/**
 * Judges a write against the newest usage and, if the verdict is acceptable, takes one slot in the
 * same step. A change that already holds a slot (it waited for a person) is not counted twice; its
 * slot moves to the present and still belongs to the run that asked for it. `held` marks the slots of changes that wait, which caps the queue too.
 * Returns the verdict reached on the snapshot that was actually used.
 */
export async function reserveWrite({ id, runId, now, judge, accepts, approved = false }) {
  let verdict;
  const reserved = await updateUsage((window) => {
    const mine = window.find((u) => u.id === id);
    const others = lastDay(window, now).filter((u) => u.id !== id);
    verdict = judge(others);
    const held = verdict.decision === "hold" && !approved;
    return accepts(verdict) ? [...others, { id, runId: mine?.runId ?? runId, at: now.toISOString(), ...(held ? { held } : {}) }] : null;
  });
  return { verdict, reserved };
}

/** Gives a slot back when a change did not happen after all: declined, outdated or refused by Jira. */
export const releaseWrite = (id) => updateUsage((window) => (window.some((u) => u.id === id) ? window.filter((u) => u.id !== id) : null));

/** Writes made or waiting for a person in the last 24 hours, as the policy engine counts them. */
export const recentUsage = async (now) => lastDay((await currentUsage()).window, now);

// ---------- Held changes ----------

export const getApproval = (id) => kvs.get(`approval:${id}`);

/** Saves a held change and keeps the list of waiting ones in step with its status. */
export async function saveApproval(approval) {
  await kvs.set(`approval:${approval.id}`, approval);
  if (approval.status === "pending") await kvs.set(`pending:${approval.id}`, approval.id);
  else await kvs.delete(`pending:${approval.id}`);
}

/** Held changes that still wait, newest first. Each is read by key, so a decided one never shows. */
export async function listPending(max = 200) {
  const ids = await readAll("pending:", max);
  const approvals = await Promise.all(ids.map(getApproval));
  return approvals.filter((a) => a?.status === "pending").sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/**
 * Held changes that have waited for more than a day. Newer ones still have their slot in the write
 * budget, so the cap on the approval queue counts both without counting one twice.
 */
export const countLongWaiting = async (now) => (await listPending(500)).filter((a) => new Date(a.createdAt).getTime() <= now.getTime() - DAY).length;

/** A short, stable fingerprint of the requested change (FNV-1a), used only inside a storage key. */
function digest(text) {
  let h = 0x811c9dc5;
  for (const ch of text) h = Math.imul(h ^ ch.codePointAt(0), 0x01000193) >>> 0;
  return h.toString(36);
}

export const heldKey = ({ issueKey, kind, args }) => `held:${issueKey}:${kind}:${digest(JSON.stringify(args))}`;

/** The waiting request for exactly this change, if there is one. */
export async function findHeld(request) {
  const approval = await getApproval((await kvs.get(heldKey(request))) || "none");
  const same = approval?.status === "pending" && JSON.stringify(approval.args) === JSON.stringify(request.args);
  return same ? approval : null;
}

export const rememberHeld = (approval) => kvs.set(heldKey(approval), approval.id);

/**
 * One-time rights: of several callers at the same moment exactly one gets the claim, the others get
 * null. Functions live 25 seconds at most, so a claim older than a minute was left behind by a run
 * that was cut off, and the next caller may take it over, again only one of them.
 */
const STALE_CLAIM = 60_000;
const HOUR_TTL = { ttl: { value: 1, unit: "HOURS" } };

export async function claim(what, by) {
  const root = `claim:${what}`;
  const mine = { by, at: new Date().toISOString() };
  if (await setIfAbsent(root, mine, 1)) return [root];
  const first = await kvs.get(root);
  let key = root;
  for (let earlier = first; earlier && Date.now() - new Date(earlier.at).getTime() >= STALE_CLAIM; earlier = await kvs.get(key)) {
    key = `${key}:${new Date(earlier.at).getTime()}`;
    if (!(await setIfAbsent(key, mine, 1))) continue;
    // The claim left behind can expire at any moment and would then be free for a second caller,
    // so it is renewed in the name of the new owner.
    const now = await kvs.get(root);
    if (now ? now.at === first.at : await setIfAbsent(root, mine, 1)) {
      if (now) await kvs.set(root, mine, HOUR_TTL);
      return [key, root];
    }
    await kvs.delete(key).catch(() => {});
    return null;
  }
  return null;
}

export async function dropClaim(keys) {
  for (const key of keys) await kvs.delete(key).catch(() => {});
}

/** Runs `work` alone for `what`. Returns `busy` when somebody else is in the middle of it. */
export async function alone(what, by, busy, work) {
  const keys = await claim(what, by);
  if (!keys) return busy;
  try {
    return await work();
  } finally {
    await dropClaim(keys);
  }
}
