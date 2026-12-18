/**
 * Thin helpers around the Jira Cloud REST API.
 *
 * Issues are always read and written with api.asUser(), so Jira itself enforces the permissions of
 * the person behind the request (the user chatting with the agent, or the admin who approves a held
 * change). Warden can only ever narrow what a user may do, never widen it.
 *
 * The one exception is siteTerms(): the names of issue types, priorities and statuses are read as
 * the app. Jira translates them into each person's profile language, and a rule about "Epic" must
 * not stop working because somebody switched their profile to Russian.
 */
import api, { route } from "@forge/api";

/** Did Jira clearly say no? Without an answer (a timeout, a 5xx) a write may still have landed. */
export const refusedByJira = (error) => error.status >= 400 && error.status < 500;

async function call(path, options = {}, as = api.asUser()) {
  const res = await as.requestJira(path, {
    ...options,
    headers: { Accept: "application/json", "Content-Type": "application/json", ...(options.headers || {}) },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    const error = new Error(`Jira answered ${res.status}${text ? `: ${text.slice(0, 400)}` : ""}`);
    error.status = res.status;
    throw error;
  }
  return res.status === 204 ? null : res.json();
}

let terms;

/** Issue types, priorities and statuses with the names the site itself uses, kept for a minute. */
async function siteTerms() {
  if (terms && Date.now() - terms.at < 60_000) return terms;
  const read = (path) => call(path, {}, api.asApp());
  const [types, priorities, statuses] = await Promise.all([read(route`/rest/api/3/issuetype`), read(route`/rest/api/3/priority`), read(route`/rest/api/3/status`)]);
  terms = { at: Date.now(), types, priorities, statuses };
  return terms;
}

/** The site's own name for something Jira returned in the person's language. */
const siteName = (list, item) => list.find((x) => x.id === item?.id)?.name ?? item?.name;

const sameName = (a, b) => String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();

/** The facts the policy engine needs about one issue, read from Jira (never trusted from the caller). */
export async function issueFacts(issueKey) {
  const [data, site] = await Promise.all([call(route`/rest/api/3/issue/${issueKey}?fields=project,issuetype,labels,priority,status,assignee,summary`), siteTerms()]);
  const f = data.fields;
  return {
    issueKey: data.key,
    issueId: data.id,
    summary: f.summary,
    projectKey: f.project?.key,
    issueType: siteName(site.types, f.issuetype),
    labels: f.labels || [],
    priority: siteName(site.priorities, f.priority),
    status: siteName(site.statuses, f.status),
    statusId: f.status?.id,
    assignee: f.assignee ? { accountId: f.assignee.accountId, name: f.assignee.displayName } : null,
  };
}

/** Jira refuses a query without a condition, so "everything" is the last 30 days. */
export const RECENT = "updated >= -30d ORDER BY updated DESC";

export async function searchIssues(jql, max = 20, { steps = false } = {}) {
  const [data, site] = await Promise.all([call(route`/rest/api/3/search/jql?jql=${jql}&maxResults=${max}&expand=${steps ? "transitions" : "names"}&fields=summary,status,priority,labels,assignee,issuetype`), siteTerms()]);
  const issues = (data.issues || []).map((i) => ({
    id: i.id,
    key: i.key,
    summary: i.fields.summary,
    status: siteName(site.statuses, i.fields.status),
    priority: siteName(site.priorities, i.fields.priority),
    labels: i.fields.labels || [],
    type: siteName(site.types, i.fields.issuetype),
    assignee: i.fields.assignee?.displayName || null,
    // With `steps`: the statuses this person can move the issue to right now.
    next: i.transitions?.map((t) => siteName(site.statuses, t.to)),
  }));
  return { issues, more: Boolean(data.nextPageToken) };
}

/** Of these issue ids, the ones the current person may see. Deleted issues count as not visible. */
export async function visibleIssues(ids) {
  const visible = new Set();
  for (let i = 0; i < ids.length; i += 100) {
    const found = await call(route`/rest/api/3/issue/bulkfetch`, { method: "POST", body: JSON.stringify({ issueIdsOrKeys: ids.slice(i, i + 100), fields: ["summary"] }) });
    for (const issue of found.issues || []) visible.add(String(issue.id));
  }
  return visible;
}

/**
 * Finds the transition that `wanted` means: a status name, or the name of a transition button.
 * The policy must judge the status the issue would really land in, not the words the agent used
 * ("Resolve" may lead to Done), so this runs before the verdict.
 */
export async function findTransition(issueKey, wanted) {
  const { steps, available } = await stepsFrom(issueKey);
  const match = steps.find((s) => sameName(s.toStatus, wanted)) || steps.find((s) => s.names.some((n) => sameName(n, wanted)));
  return { match: match || null, available };
}

/** The step that leads to exactly this status, never to a button that happens to share its name. */
export async function findStepTo(issueKey, { statusId, status }) {
  const { steps, available } = await stepsFrom(issueKey);
  return { match: steps.find((s) => (statusId ? s.toId === statusId : sameName(s.toStatus, status))) || null, available };
}

async function stepsFrom(issueKey) {
  const [{ transitions }, site] = await Promise.all([call(route`/rest/api/3/issue/${issueKey}/transitions`), siteTerms()]);
  const steps = transitions.map((t) => ({ id: t.id, toId: t.to?.id, toStatus: siteName(site.statuses, t.to), toCategory: t.to?.statusCategory?.key, names: [t.to?.name, t.name] }));
  return { steps, available: [...new Set(steps.map((s) => s.toStatus).filter(Boolean))] };
}

export async function runTransition(issueKey, transitionId) {
  await call(route`/rest/api/3/issue/${issueKey}/transitions`, { method: "POST", body: JSON.stringify({ transition: { id: transitionId } }) });
}

/** Finds a priority by the site's name for it, or by its name in the person's language. */
export async function findPriority(wanted) {
  const { priorities } = await siteTerms();
  let match = priorities.find((p) => sameName(p.name, wanted));
  if (!match) {
    const translated = (await call(route`/rest/api/3/priority`)).find((p) => sameName(p.name, wanted));
    match = translated && priorities.find((p) => p.id === translated.id);
  }
  return { match: match ? { id: match.id, name: match.name } : null, available: priorities.map((p) => p.name) };
}

export async function setPriority(issueKey, priorityId) {
  await call(route`/rest/api/3/issue/${issueKey}`, { method: "PUT", body: JSON.stringify({ fields: { priority: { id: priorityId } } }) });
}

export async function assignIssue(issueKey, accountId) {
  await call(route`/rest/api/3/issue/${issueKey}/assignee`, { method: "PUT", body: JSON.stringify({ accountId }) });
}

export async function addComment(issueKey, text) {
  const body = { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text }] }] };
  const data = await call(route`/rest/api/3/issue/${issueKey}/comment`, { method: "POST", body: JSON.stringify({ body }) });
  return data?.id;
}

/** The issue type names available in a project, used to pick sensible types for demo data. */
export async function issueTypeNames(projectKey) {
  const data = await call(route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`);
  return (data.issueTypes || data.values || []).map((t) => t.name);
}

export async function deleteComment(issueKey, commentId) {
  await call(route`/rest/api/3/issue/${issueKey}/comment/${commentId}`, { method: "DELETE" });
}

/** Creates up to 50 issues in one request. Used only by the "create demo issues" button. */
export async function createIssues(projectKey, issues) {
  const issueUpdates = issues.map(({ summary, type, labels = [], priority }) => ({
    fields: { project: { key: projectKey }, summary, issuetype: { name: type }, labels, ...(priority ? { priority: { name: priority } } : {}) },
  }));
  const data = await call(route`/rest/api/3/issue/bulk`, { method: "POST", body: JSON.stringify({ issueUpdates }) });
  return { keys: (data.issues || []).map((i) => i.key), failed: (data.errors || []).length };
}

/** The permissions out of `keys` that the current person holds, on the site or in one project. */
export async function myPermissions(keys, projectKey) {
  const list = keys.join(",");
  const data = await call(projectKey ? route`/rest/api/3/mypermissions?projectKey=${projectKey}&permissions=${list}` : route`/rest/api/3/mypermissions?permissions=${list}`);
  return keys.filter((k) => data.permissions?.[k]?.havePermission);
}

const names = (items) => [...new Set((items || []).map((i) => i.name).filter(Boolean))].sort((a, b) => a.localeCompare(b));

/** What the mandate editor offers in its pickers. A list Jira will not give comes back empty. */
export async function mandateOptions() {
  const [projects, site] = await Promise.all([
    call(route`/rest/api/3/project/search?maxResults=100&orderBy=name`).then((d) => (d.values || []).map((p) => ({ key: p.key, name: p.name })), () => []),
    siteTerms().catch(() => ({})),
  ]);
  return { projects, statuses: names(site.statuses), priorities: (site.priorities || []).map((p) => p.name), issueTypes: names(site.types) };
}

/** Finds a status on this site by name. The simulator uses it to learn the status category. */
export async function siteStatus(name) {
  const hit = (await siteTerms()).statuses.find((s) => sameName(s.name, name));
  return hit ? { name: hit.name, category: hit.statusCategory?.key } : null;
}

/** Finds one user by name or e-mail. Two people can share a name, so an unclear answer is no match. */
export async function findUser(query) {
  const people = ((await call(route`/rest/api/3/user/search?query=${query}&maxResults=20`)) || []).filter((u) => u.accountType === "atlassian");
  const exact = people.filter((u) => sameName(u.displayName, query) || sameName(u.emailAddress, query));
  const [match, another] = exact.length > 0 ? exact : people;
  return { match: another ? null : match || null, people };
}

/** True when the user can be assigned issues in the project, i.e. they are on the project. */
export async function isAssignable(projectKey, accountId) {
  const users = await call(route`/rest/api/3/user/assignable/search?project=${projectKey}&accountId=${accountId}`);
  return Array.isArray(users) && users.length > 0;
}
