/**
 * Teamwork Graph context for Warden.
 *
 * Labels are not the whole story: an innocent-looking issue may be linked to a goal the company
 * cares about (a launch, a compliance deadline). Warden asks the Teamwork Graph which Atlassian
 * Goals a work item is linked to, and if any of them is on the mandate's "protected goals" list,
 * an agent change to that issue waits for a person.
 *
 * The lookup runs as the user (asUser), so results respect their permissions. When the graph
 * cannot be reached, Warden says so and holds the change instead of guessing.
 */
import api from "@forge/api";

const GOALS_QUERY = `
  query warden_WorkItemGoals($id: ID!, $after: String) {
    jiraWorkItemGoals(id: $id, first: 25, after: $after) {
      pageInfo { hasNextPage endCursor }
      edges {
        node {
          __typename
          ... on AtlassianGoal { id name }
        }
      }
    }
  }
`;

/** 100 goals on one work item. Past that the answer is incomplete, so the change waits for a person. */
const MAX_PAGES = 4;

/** The ARI (Atlassian Resource Identifier) of a Jira work item. */
export const workItemAri = (cloudId, issueId) => `ari:cloud:jira:${cloudId}:issue/${issueId}`;

/**
 * After a quiet spell the graph can answer "Permission checks are temporarily unavailable. Please
 * retry after a short delay." A read is safe to repeat, so Warden does, with these pauses (ms).
 */
export const retry = { pauses: [700, 1500, 3000] };

/**
 * Returns { ok: true, goals: [{ id, name }] } or { ok: false, error }.
 * Never throws: a failed lookup is a fact the policy engine needs to see.
 */
export async function linkedGoals(cloudId, issueId) {
  if (!cloudId || !issueId) return { ok: false, error: "Missing site or issue id." };
  let answer = await askGraph(cloudId, issueId);
  for (const pause of retry.pauses) {
    if (answer.ok || answer.final) return answer;
    console.warn(`Teamwork Graph did not answer, asking again: ${answer.error}`);
    await new Promise((done) => setTimeout(done, pause));
    answer = await askGraph(cloudId, issueId);
  }
  if (!answer.ok) console.warn(`Teamwork Graph did not answer: ${answer.error}`);
  return answer;
}

async function askGraph(cloudId, issueId) {
  try {
    const goals = [];
    let after = null;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const res = await api.asUser().requestTeamworkGraph(GOALS_QUERY, { id: workItemAri(cloudId, issueId), after });
      const json = typeof res?.json === "function" ? await res.json() : res;
      if (json?.errors?.length) return { ok: false, error: json.errors.map((e) => e.message).join("; ").slice(0, 300) };
      const found = json?.data?.jiraWorkItemGoals;
      goals.push(...(found?.edges || []).map((e) => e.node).filter(Boolean).map((n) => ({ id: n.id, name: n.name || n.id })));
      if (!found?.pageInfo?.hasNextPage) return { ok: true, goals };
      after = found.pageInfo.endCursor;
    }
    return { ok: false, final: true, error: `${goals.length} goals are linked to this work item, more than Warden can check.` };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/** The first linked goal that the mandate protects, matched by name or id, case-insensitively. */
export function protectedMatch(goals, protectedGoals) {
  const wanted = (protectedGoals || []).map((g) => String(g).trim().toLowerCase()).filter(Boolean);
  return (goals || []).find((g) => wanted.includes(String(g.name).toLowerCase()) || wanted.includes(String(g.id).toLowerCase()));
}
