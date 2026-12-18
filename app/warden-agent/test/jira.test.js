import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** One fake Jira behind both api.asUser() and api.asApp(); `fake.respond` is set below. */
const fake = vi.hoisted(() => ({ calls: [], respond: null }));
vi.mock("@forge/api", () => {
  const as = (who) => ({ requestJira: async (path, options = {}) => fake.respond(who, path, options) });
  return {
    default: { asUser: () => as("user"), asApp: () => as("app") },
    route: (strings, ...values) => strings.reduce((url, part, i) => url + part + (i < values.length ? encodeURIComponent(values[i]) : ""), ""),
  };
});

const status = (id, name, key) => ({ id, name, statusCategory: { key } });
const ENGLISH = {
  types: [{ id: "1", name: "Epic" }, { id: "2", name: "Task" }],
  priorities: [{ id: "1", name: "Highest" }, { id: "2", name: "High" }, { id: "3", name: "Medium" }],
  statuses: [status("10", "To Do", "new"), status("11", "In Progress", "indeterminate"), status("12", "Done", "done")],
};
/** The same ids, in the language of a user whose Jira profile is Russian. */
const RUSSIAN = {
  types: [{ id: "1", name: "Эпик" }, { id: "2", name: "Задача" }],
  priorities: [{ id: "1", name: "Высший" }, { id: "2", name: "Высокий" }, { id: "3", name: "Средний" }],
  statuses: [status("10", "К выполнению", "new"), status("11", "В работе", "indeterminate"), status("12", "Готово", "done")],
};
const ISSUE = {
  id: "9001",
  key: "PAY-1",
  fields: { summary: "Fix checkout", project: { key: "PAY" }, issuetype: RUSSIAN.types[0], labels: ["security"], priority: RUSSIAN.priorities[0], status: RUSSIAN.statuses[2], assignee: { accountId: "a1", displayName: "Алиса" } },
};
const step = (id, name, to) => ({ id, name, to });
const START = step("31", "Start", RUSSIAN.statuses[1]);
const FINISH = step("32", "Завершить", RUSSIAN.statuses[2]);
/** A button that is called "Done" but leads to In Progress. */
const TRAP = step("33", "Done", RUSSIAN.statuses[1]);

const world = { transitions: [], appDown: false, nextPage: false, people: [], visible: [] };
const answer = (data, code = 200) => ({ ok: code < 400, status: code, json: async () => data, text: async () => (typeof data === "string" ? data : JSON.stringify(data)) });
const callsBy = (who) => fake.calls.filter((c) => c.as === who).map((c) => c.path);

fake.respond = (as, path, options) => {
  fake.calls.push({ as, path, method: options.method || "GET", body: options.body });
  if (as === "app" && world.appDown) return answer("site is down", 500);
  const names = as === "user" ? RUSSIAN : ENGLISH;
  if (path === "/rest/api/3/issuetype") return answer(names.types);
  if (path === "/rest/api/3/priority") return answer(names.priorities);
  if (path === "/rest/api/3/status") return answer(names.statuses);
  if (path.startsWith("/rest/api/3/issue/PAY-1?")) return answer(ISSUE);
  if (path.startsWith("/rest/api/3/issue/PAY-404?")) return answer("Issue does not exist", 404);
  if (path === "/rest/api/3/issue/PAY-1/transitions" && !options.method) return answer({ transitions: world.transitions });
  if (path.startsWith("/rest/api/3/search/jql?")) {
    const withSteps = path.includes("expand=transitions");
    return answer({ issues: [withSteps ? { ...ISSUE, transitions: [START, FINISH] } : ISSUE], ...(world.nextPage ? { nextPageToken: "t2" } : {}) });
  }
  if (path === "/rest/api/3/issue/bulkfetch") return answer({ issues: JSON.parse(options.body).issueIdsOrKeys.filter((id) => world.visible.includes(String(id))).map((id) => ({ id })) });
  if (path.startsWith("/rest/api/3/user/search?")) return answer(world.people);
  if (path.startsWith("/rest/api/3/project/search")) return answer({ values: [{ key: "PAY", name: "Payments", id: "7" }] });
  if (path.startsWith("/rest/api/3/mypermissions")) return answer({ permissions: { ADMINISTER: { havePermission: true }, ADMINISTER_PROJECTS: { havePermission: false } } });
  if (path.endsWith("/comment") && options.method === "POST") return answer({ id: "c77" });
  return answer(null, 204);
};

let jira;
beforeEach(async () => {
  vi.resetModules();
  fake.calls = [];
  world.transitions = [START, FINISH, TRAP];
  world.appDown = false;
  world.nextPage = false;
  world.people = [];
  world.visible = [];
  jira = await import("../src/jira.js");
});
afterEach(() => vi.useRealTimers());

describe("names in a person's own language", () => {
  it("reads the facts of an issue in the site's names, not those of a Russian profile", async () => {
    const facts = await jira.issueFacts("PAY-1");
    expect(facts).toMatchObject({ issueKey: "PAY-1", issueId: "9001", projectKey: "PAY", issueType: "Epic", priority: "Highest", status: "Done", statusId: "12", labels: ["security"] });
    expect(facts.assignee).toEqual({ accountId: "a1", name: "Алиса" });
    expect(callsBy("app").sort()).toEqual(["/rest/api/3/issuetype", "/rest/api/3/priority", "/rest/api/3/status"]);
    expect(callsBy("user")).toHaveLength(1);
  });

  it("gives search results in the site's names too, and says when more issues match", async () => {
    const found = await jira.searchIssues(jira.RECENT, 5);
    expect(found).toMatchObject({ issues: [{ key: "PAY-1", type: "Epic", priority: "Highest", status: "Done", next: undefined }], more: false });
    world.nextPage = true;
    expect((await jira.searchIssues(jira.RECENT, 5)).more).toBe(true);
  });

  it("lists the steps each issue offers, in the site's names, only when asked", async () => {
    expect(fake.calls).toEqual([]);
    const found = await jira.searchIssues(jira.RECENT, 5, { steps: true });
    expect(found.issues[0].next).toEqual(["In Progress", "Done"]);
    expect(fake.calls.find((c) => c.path.startsWith("/rest/api/3/search/jql")).path).toContain("expand=transitions");
    await jira.searchIssues(jira.RECENT, 5);
    expect(fake.calls.filter((c) => c.path.startsWith("/rest/api/3/search/jql")).at(-1).path).not.toContain("expand=transitions");
  });

  it("fails closed when the site's own names cannot be read, and tries again next time", async () => {
    world.appDown = true;
    await expect(jira.issueFacts("PAY-1")).rejects.toThrow("Jira answered 500: site is down");
    world.appDown = false;
    expect((await jira.issueFacts("PAY-1")).issueType).toBe("Epic");
  });

  it("asks the site for its names once a minute, not once per call", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await jira.issueFacts("PAY-1");
    await jira.issueFacts("PAY-1");
    expect(callsBy("app")).toHaveLength(3);
    vi.setSystemTime(Date.now() + 61_000);
    await jira.issueFacts("PAY-1");
    expect(callsBy("app")).toHaveLength(6);
  });

  it("offers the mandate pickers in the site's names, and empty lists when the site cannot be read", async () => {
    expect(await jira.mandateOptions()).toEqual({ projects: [{ key: "PAY", name: "Payments" }], statuses: ["Done", "In Progress", "To Do"], priorities: ["Highest", "High", "Medium"], issueTypes: ["Epic", "Task"] });
    vi.resetModules();
    jira = await import("../src/jira.js");
    world.appDown = true;
    expect(await jira.mandateOptions()).toMatchObject({ projects: [{ key: "PAY" }], statuses: [], priorities: [], issueTypes: [] });
  });

  it("looks a status up by the site's name, with its category", async () => {
    expect(await jira.siteStatus(" done ")).toEqual({ name: "Done", category: "done" });
    expect(await jira.siteStatus("Nope")).toBeNull();
  });
});

describe("findTransition", () => {
  const find = (wanted) => jira.findTransition("PAY-1", wanted);

  it("accepts the site's name, the translated name and the name of the button", async () => {
    for (const wanted of ["In Progress", "в работе", "Start"]) {
      expect((await find(wanted)).match).toMatchObject({ id: "31", toId: "11", toStatus: "In Progress", toCategory: "indeterminate" });
    }
    for (const wanted of ["Done", "Готово", "Завершить"]) {
      expect((await find(wanted)).match).toMatchObject({ id: "32", toId: "12", toStatus: "Done", toCategory: "done" });
    }
  });

  it("prefers the status called that over a button with the same name, and lists the site's names", async () => {
    expect((await find("Done")).match.id).toBe("32");
    expect((await find("Nowhere")).available).toEqual(["In Progress", "Done"]);
    expect((await find("Nowhere")).match).toBeNull();
  });
});

describe("findStepTo", () => {
  const stepTo = (target) => jira.findStepTo("PAY-1", target);

  it("finds the step that leads to the status, by id or by the site's name", async () => {
    expect((await stepTo({ statusId: "12", status: "Done" })).match).toMatchObject({ id: "32", toStatus: "Done" });
    expect((await stepTo({ status: "done" })).match.id).toBe("32");
  });

  it("never uses a button that only shares the name of the status", async () => {
    world.transitions = [START, TRAP];
    const result = await stepTo({ statusId: "12", status: "Done" });
    expect(result.match).toBeNull();
    expect(result.available).toEqual(["In Progress"]);
    expect((await stepTo({ status: "Done" })).match).toBeNull();
    expect((await stepTo({ statusId: "99", status: "Done" })).match).toBeNull();
  });
});

describe("priorities", () => {
  it("finds a priority by the site's name and returns its id", async () => {
    expect(await jira.findPriority(" highest")).toEqual({ match: { id: "1", name: "Highest" }, available: ["Highest", "High", "Medium"] });
    expect(callsBy("user")).toEqual([]);
  });

  it("finds a priority by its translated name and still returns the site's name and id", async () => {
    expect((await jira.findPriority("Высокий")).match).toEqual({ id: "2", name: "High" });
    expect(callsBy("user")).toEqual(["/rest/api/3/priority"]);
  });

  it("finds nothing for a priority the site does not have", async () => {
    expect((await jira.findPriority("Urgent")).match).toBeNull();
  });

  it("sets a priority by id", async () => {
    await jira.setPriority("PAY-1", "2");
    expect(fake.calls.at(-1)).toMatchObject({ as: "user", method: "PUT", body: JSON.stringify({ fields: { priority: { id: "2" } } }) });
  });
});

describe("refusedByJira", () => {
  it("is true only when Jira clearly said no, with a 4xx answer", () => {
    for (const status of [400, 403, 404, 499]) expect(jira.refusedByJira({ status })).toBe(true);
    for (const status of [200, 399, 500, 503, undefined]) expect(jira.refusedByJira({ status })).toBe(false);
    expect(jira.refusedByJira(new Error("socket hang up"))).toBe(false);
  });

  it("recognises the error the calls throw", async () => {
    expect(jira.refusedByJira(await jira.issueFacts("PAY-404").catch((e) => e))).toBe(true);
  });
});

describe("visibleIssues", () => {
  const bulk = () => fake.calls.filter((c) => c.path === "/rest/api/3/issue/bulkfetch");

  it("returns the ids the person can open, as strings, and drops the others", async () => {
    world.visible = ["9001", "9003"];
    const seen = await jira.visibleIssues(["9001", "9002", "9003"]);
    expect([...seen].sort()).toEqual(["9001", "9003"]);
    expect(await jira.visibleIssues([9001, 9002])).toEqual(new Set(["9001"]));
    expect(bulk()[0]).toMatchObject({ as: "user", method: "POST" });
    expect(JSON.parse(bulk()[0].body)).toEqual({ issueIdsOrKeys: ["9001", "9002", "9003"], fields: ["summary"] });
  });

  it("asks in batches of 100 and asks nothing for no ids", async () => {
    const ids = Array.from({ length: 250 }, (_, i) => String(i + 1));
    world.visible = ids;
    expect((await jira.visibleIssues(ids)).size).toBe(250);
    expect(bulk().map((c) => JSON.parse(c.body).issueIdsOrKeys.length)).toEqual([100, 100, 50]);
    fake.calls = [];
    expect((await jira.visibleIssues([])).size).toBe(0);
    expect(fake.calls).toEqual([]);
  });
});

describe("findUser", () => {
  const person = (accountId, displayName, emailAddress, accountType = "atlassian") => ({ accountId, displayName, emailAddress, accountType });

  it("asks Jira for at most 20 people and returns the one person that was meant", async () => {
    world.people = [person("a1", "Alice Adams", "alice@x.io")];
    const found = await jira.findUser("Ali");
    expect(found.match).toMatchObject({ accountId: "a1" });
    expect(found.people).toHaveLength(1);
    expect(fake.calls[0]).toMatchObject({ as: "user", path: "/rest/api/3/user/search?query=Ali&maxResults=20" });
  });

  it("prefers the one exact name or e-mail over the fragments that also match", async () => {
    world.people = [person("a1", "Alice Adams", "alice@x.io"), person("a2", "Alice", "alice.b@x.io"), person("a3", "Malice Moore", "m@x.io")];
    expect((await jira.findUser(" alice ")).match.accountId).toBe("a2");
    expect((await jira.findUser("ALICE@x.io")).match.accountId).toBe("a1");
  });

  it("makes no match of two people with the same name, and names both", async () => {
    world.people = [person("a1", "Sam Lee", "sam@x.io"), person("a2", "Sam Lee", "sam2@x.io")];
    const found = await jira.findUser("Sam Lee");
    expect(found.match).toBeNull();
    expect(found.people.map((p) => p.accountId)).toEqual(["a1", "a2"]);
  });

  it("makes no match of several fragments, and none of nobody", async () => {
    world.people = [person("a1", "Alice Adams", "a@x.io"), person("a2", "Alicia Park", "p@x.io")];
    expect((await jira.findUser("Ali")).match).toBeNull();
    world.people = [];
    expect(await jira.findUser("Zed")).toEqual({ match: null, people: [] });
  });

  it("ignores apps and customers, which cannot be assigned work", async () => {
    world.people = [person("b1", "Alice Bot", null, "app"), person("c1", "Alice Customer", null, "customer"), person("a1", "Alice Adams", "a@x.io")];
    const found = await jira.findUser("Alice");
    expect(found.people.map((p) => p.accountId)).toEqual(["a1"]);
    expect(found.match.accountId).toBe("a1");
  });
});

describe("the other calls", () => {
  it("writes with the person's own rights", async () => {
    await jira.runTransition("PAY-1", "32");
    await jira.assignIssue("PAY-1", null);
    const id = await jira.addComment("PAY-1", "x".repeat(6000));
    await jira.deleteComment("PAY-1", "c77");
    expect(id).toBe("c77");
    expect(fake.calls.every((c) => c.as === "user")).toBe(true);
    expect(fake.calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /rest/api/3/issue/PAY-1/transitions", "PUT /rest/api/3/issue/PAY-1/assignee", "POST /rest/api/3/issue/PAY-1/comment", "DELETE /rest/api/3/issue/PAY-1/comment/c77"]);
    expect(JSON.parse(fake.calls[0].body)).toEqual({ transition: { id: "32" } });
    expect(JSON.parse(fake.calls[1].body)).toEqual({ accountId: null });
    expect(JSON.parse(fake.calls[2].body).body.content[0].content[0].text).toHaveLength(6000);
  });

  it("reports what Jira answered when it refuses", async () => {
    const error = await jira.issueFacts("PAY-404").catch((e) => e);
    expect(error.message).toBe("Jira answered 404: Issue does not exist");
    expect(error.status).toBe(404);
  });

  it("returns only the permissions the person holds, on the site or in a project", async () => {
    expect(await jira.myPermissions(["ADMINISTER", "ADMINISTER_PROJECTS"])).toEqual(["ADMINISTER"]);
    await jira.myPermissions(["ADMINISTER_PROJECTS"], "PAY");
    expect(fake.calls.at(-1).path).toBe("/rest/api/3/mypermissions?projectKey=PAY&permissions=ADMINISTER_PROJECTS");
  });
});
