import { beforeEach, describe, expect, it, vi } from "vitest";

const graph = vi.hoisted(() => ({ ask: vi.fn() }));
vi.mock("@forge/api", () => ({ default: { asUser: () => ({ requestTeamworkGraph: graph.ask }) } }));

const { linkedGoals, protectedMatch, retry, workItemAri } = await import("../src/graph.js");
retry.pauses = [1, 1];

const goal = (id, name) => ({ node: { __typename: "AtlassianGoal", id, name } });
const page = (goals, endCursor = null) => ({ data: { jiraWorkItemGoals: { pageInfo: { hasNextPage: Boolean(endCursor), endCursor }, edges: goals } } });
const asResponse = (json) => ({ json: async () => json });

beforeEach(() => {
  graph.ask.mockReset();
});

describe("goals linked to a work item", () => {
  it("asks about the work item by its ARI, as the person, and returns the goals", async () => {
    graph.ask.mockResolvedValueOnce(page([goal("g1", "Launch"), goal("g2", "Audit")]));
    expect(await linkedGoals("site-1", "9001")).toEqual({ ok: true, goals: [{ id: "g1", name: "Launch" }, { id: "g2", name: "Audit" }] });
    expect(graph.ask).toHaveBeenCalledTimes(1);
    expect(graph.ask.mock.calls[0][1]).toEqual({ id: "ari:cloud:jira:site-1:issue/9001", after: null });
    expect(workItemAri("site-1", "9001")).toBe("ari:cloud:jira:site-1:issue/9001");
  });

  it("follows the pages, and finds a protected goal that sits on the second one", async () => {
    graph.ask.mockResolvedValueOnce(page([goal("g1", "Roadmap")], "c1")).mockResolvedValueOnce(page([goal("g2", "Q4 launch")]));
    const found = await linkedGoals("site-1", "9001");
    expect(found.ok).toBe(true);
    expect(found.goals.map((g) => g.id)).toEqual(["g1", "g2"]);
    expect(graph.ask.mock.calls.map((c) => c[1].after)).toEqual([null, "c1"]);
    expect(protectedMatch(found.goals, ["q4 LAUNCH"])).toEqual({ id: "g2", name: "Q4 launch" });
  });

  it("reads an answer given as a response object as well as a plain one", async () => {
    graph.ask.mockResolvedValueOnce(asResponse(page([goal("g1", "Launch")])));
    expect((await linkedGoals("site-1", "9001")).goals).toHaveLength(1);
  });

  it("says no when more than four pages are linked, because the answer would be incomplete", async () => {
    let n = 0;
    graph.ask.mockImplementation(async () => page([goal(`g${n}`, `Goal ${n++}`)], `c${n}`));
    const found = await linkedGoals("site-1", "9001");
    expect(graph.ask).toHaveBeenCalledTimes(4);
    expect(found.ok).toBe(false);
    expect(found.error).toMatch(/more than Warden can check/);
    expect(found.goals).toBeUndefined();
  });

  it("accepts exactly four pages", async () => {
    graph.ask.mockResolvedValueOnce(page([goal("g1", "A")], "c1")).mockResolvedValueOnce(page([goal("g2", "B")], "c2")).mockResolvedValueOnce(page([goal("g3", "C")], "c3")).mockResolvedValueOnce(page([goal("g4", "D")]));
    const found = await linkedGoals("site-1", "9001");
    expect(found.ok).toBe(true);
    expect(found.goals).toHaveLength(4);
  });

  it("returns an empty list for a work item with no goals", async () => {
    graph.ask.mockResolvedValueOnce({ data: { jiraWorkItemGoals: null } });
    expect(await linkedGoals("site-1", "9001")).toEqual({ ok: true, goals: [] });
  });

  it("never throws: a missing id, a GraphQL error or a failed call is an answer of ok: false", async () => {
    expect(await linkedGoals("", "9001")).toEqual({ ok: false, error: "Missing site or issue id." });
    expect(await linkedGoals("site-1", undefined)).toEqual({ ok: false, error: "Missing site or issue id." });
    expect(graph.ask).not.toHaveBeenCalled();
    graph.ask.mockResolvedValue({ errors: [{ message: "Not allowed" }, { message: "Try later" }] });
    expect(await linkedGoals("site-1", "9001")).toEqual({ ok: false, error: "Not allowed; Try later" });
    graph.ask.mockRejectedValue(new Error("graph is down"));
    expect(await linkedGoals("site-1", "9001")).toEqual({ ok: false, error: "graph is down" });
    expect(graph.ask).toHaveBeenCalledTimes(6); // three tries each, never more
  });

  it("asks once more after a passing failure, so a harmless change does not wait for a person", async () => {
    graph.ask.mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce(page([goal("g1", "Launch")]));
    expect(await linkedGoals("site-1", "9001")).toEqual({ ok: true, goals: [{ id: "g1", name: "Launch" }] });
    expect(graph.ask).toHaveBeenCalledTimes(2);
  });

  it("gives up on the whole lookup when a later page fails, instead of returning the goals so far", async () => {
    graph.ask.mockResolvedValueOnce(page([goal("g1", "Launch")], "c1")).mockRejectedValue(new Error("timeout"));
    expect(await linkedGoals("site-1", "9001")).toEqual({ ok: false, error: "timeout" });
  });
});

describe("protectedMatch", () => {
  const goals = [{ id: "ari:goal/1", name: "Q4 Launch" }, { id: "ari:goal/2", name: "Audit" }];

  it("matches by name or by id, ignoring case and spaces", () => {
    expect(protectedMatch(goals, [" audit "])).toBe(goals[1]);
    expect(protectedMatch(goals, ["ARI:GOAL/1"])).toBe(goals[0]);
  });

  it("matches nothing for an empty list, blank entries or other goals", () => {
    expect(protectedMatch(goals, [])).toBeUndefined();
    expect(protectedMatch(goals, ["", "  "])).toBeUndefined();
    expect(protectedMatch(goals, ["Hiring"])).toBeUndefined();
    expect(protectedMatch(undefined, ["Audit"])).toBeUndefined();
  });
});
