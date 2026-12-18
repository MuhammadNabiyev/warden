/** A tiny Jira: issues, one workflow, one list of priorities, and the rights of the people who call. */
import { vi } from "vitest";

export const world = { issues: {}, rights: {}, writes: [], workflow: [] };

/** The transition buttons of the demo workflow. "Ship it" lands in a status Jira counts as done. */
const status = (id, name, key) => ({ id, name, statusCategory: { key } });
const TO_DO = status("10", "To Do", "new");
const IN_PROGRESS = status("11", "In Progress", "indeterminate");
const DONE = status("12", "Done", "done");
const RELEASED = status("13", "Released", "done");
const STATUSES = [TO_DO, IN_PROGRESS, DONE, RELEASED];

const WORKFLOW = [
  { id: "1", name: "Back to start", to: TO_DO },
  { id: "2", name: "Start", to: IN_PROGRESS },
  { id: "3", name: "Resolve", to: DONE },
  { id: "4", name: "Ship it", to: RELEASED },
];

const PRIORITIES = [
  { id: "1", name: "Highest" },
  { id: "2", name: "High" },
  { id: "3", name: "Medium" },
  { id: "4", name: "Low" },
  { id: "5", name: "Lowest" },
];

const PEOPLE = [
  { accountId: "alice", displayName: "Alice Adams", accountType: "atlassian" },
  { accountId: "bob", displayName: "Bob Brown", accountType: "atlassian" },
];

export function reset() {
  world.writes = [];
  world.people = PEOPLE.map((p) => ({ ...p }));
  world.hidden = new Set();
  world.more = false;
  world.rights = { admin: ["ADMINISTER"], lead: ["ADMINISTER_PROJECTS"] };
  world.me = "admin";
  world.workflow = [...WORKFLOW];
  world.issues = {};
  for (let i = 1; i <= 60; i += 1) addIssue(`PAY-${i}`);
}

export function addIssue(issueKey, over = {}) {
  world.issues[issueKey] = { issueKey, issueId: issueKey, summary: `Issue ${issueKey}`, projectKey: issueKey.split("-")[0], issueType: "Task", labels: [], priority: "Medium", status: "To Do", assignee: null, ...over };
}

const write = (text, change) => {
  change();
  world.writes.push(text);
};

const nothing = new Error("Jira answered 404");
const nameOf = (id) => world.people.find((p) => p.accountId === id)?.displayName;
const sameName = (a, b) => String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();

/** Like Jira's simplified workflow: every step is offered from everywhere, also to the same status. */
const stepsFrom = () =>
  world.workflow.map((t) => ({ id: t.id, toId: t.to.id, toStatus: t.to.name, toCategory: t.to.statusCategory.key, names: [t.to.name, t.name] }));
const availableOf = (steps) => [...new Set(steps.map((s) => s.toStatus))];

export const jira = {
  RECENT: "updated >= -30d ORDER BY updated DESC",
  issueFacts: vi.fn(async (key) => {
    if (!world.issues[key]) throw nothing;
    const issue = world.issues[key];
    return structuredClone({ ...issue, statusId: STATUSES.find((s) => s.name === issue.status)?.id });
  }),
  findTransition: vi.fn(async (key, wanted) => {
    const steps = stepsFrom(key);
    const match = steps.find((s) => sameName(s.toStatus, wanted)) || steps.find((s) => s.names.some((n) => sameName(n, wanted)));
    return { match: match ? { id: match.id, toId: match.toId, toStatus: match.toStatus, toCategory: match.toCategory } : null, available: availableOf(steps) };
  }),
  /** The step to exactly this status; the name of a button is never a way in. */
  findStepTo: vi.fn(async (key, { statusId, status: name }) => {
    const steps = stepsFrom(key);
    const match = steps.find((s) => (statusId ? s.toId === statusId : sameName(s.toStatus, name)));
    return { match: match ? { id: match.id, toId: match.toId, toStatus: match.toStatus, toCategory: match.toCategory } : null, available: availableOf(steps) };
  }),
  runTransition: vi.fn(async (key, id) => write(`${key} transition ${id}`, () => (world.issues[key].status = world.workflow.find((t) => t.id === id).to.name))),
  findPriority: vi.fn(async (wanted) => {
    const match = PRIORITIES.find((p) => sameName(p.name, wanted));
    return { match: match ? { ...match } : null, available: PRIORITIES.map((p) => p.name) };
  }),
  setPriority: vi.fn(async (key, priorityId) => {
    const name = PRIORITIES.find((p) => p.id === priorityId)?.name;
    if (!name) throw new Error("Jira answered 400: no such priority");
    write(`${key} priority ${name}`, () => (world.issues[key].priority = name));
  }),
  assignIssue: vi.fn(async (key, id) => write(`${key} assign ${id}`, () => (world.issues[key].assignee = id ? { accountId: id, name: nameOf(id) } : null))),
  addComment: vi.fn(async (key) => {
    write(`${key} comment`, () => {});
    return "c1";
  }),
  deleteComment: vi.fn(async (key, id) => write(`${key} delete comment ${id}`, () => {})),
  /** Like src: one exact name or e-mail wins over fragments, and two people with one name are no match. */
  findUser: vi.fn(async (query) => {
    const q = String(query).trim().toLowerCase();
    const people = world.people.filter((p) => [p.displayName, p.accountId, p.emailAddress].some((v) => String(v ?? "").toLowerCase().includes(q)));
    const exact = people.filter((p) => [p.displayName, p.emailAddress].some((v) => String(v ?? "").trim().toLowerCase() === q));
    const [match, another] = exact.length > 0 ? exact : people;
    return { match: another ? null : match || null, people };
  }),
  isAssignable: vi.fn(async (_project, id) => id === "alice"),
  myPermissions: vi.fn(async (keys) => keys.filter((k) => (world.rights[world.me] || []).includes(k))),
  siteStatus: vi.fn(async (name) => {
    const hit = STATUSES.find((s) => sameName(s.name, name));
    return hit ? { name: hit.name, category: hit.statusCategory.key } : null;
  }),
  /** With `steps`, each issue lists the statuses Jira would let this person move it to (`next` on the issue overrides the workflow). */
  searchIssues: vi.fn(async (_jql, max, { steps = false } = {}) => {
    const all = Object.values(world.issues);
    const issues = all.slice(0, max).map((i) => ({
      id: i.issueId,
      key: i.issueKey,
      summary: i.summary,
      labels: i.labels,
      type: i.issueType,
      priority: i.priority,
      status: i.status,
      ...(steps ? { next: i.next ?? availableOf(stepsFrom(i.issueKey)) } : {}),
    }));
    return { issues, more: world.more || all.length > max };
  }),
  /** The ids, as strings, of the issues this person may open. A deleted issue is not visible. */
  visibleIssues: vi.fn(async (ids) => new Set(Object.values(world.issues).map((i) => String(i.issueId)).filter((id) => ids.map(String).includes(id) && !world.hidden.has(id)))),
  refusedByJira: (error) => error.status >= 400 && error.status < 500,
  mandateOptions: vi.fn(async () => ({ projects: [], statuses: [], priorities: [], issueTypes: [] })),
  issueTypeNames: vi.fn(async () => ["Task", "Bug", "Epic"]),
  createIssues: vi.fn(async (project, issues) => ({ keys: issues.map((_, i) => `${project}-${i + 1}`), failed: 0 })),
};
