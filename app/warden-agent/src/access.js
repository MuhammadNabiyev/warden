/**
 * Who may do what on the Warden page.
 *
 * The page is open to everyone in Jira, so every resolver checks the person first:
 *   - only Jira admins change the mandate, load demo data or export the whole ledger
 *   - Jira admins, and admins of the project the issue is in, decide held changes
 *   - everybody else sees the mandate and the requests made in their own name
 *
 * Jira is asked with the person's own rights. If it cannot answer, the answer is "no".
 */
import { myPermissions } from "./jira.js";

export async function viewerFor(accountId) {
  const granted = await myPermissions(["ADMINISTER"]).catch(() => []);
  return { accountId, isAdmin: granted.includes("ADMINISTER") };
}

/** Returns an async function (projectKey) => boolean that asks Jira once per project. */
export function decisionRights(viewer) {
  const known = new Map();
  return async (projectKey) => {
    if (viewer.isAdmin) return true;
    if (!projectKey) return false;
    if (!known.has(projectKey)) {
      known.set(projectKey, myPermissions(["ADMINISTER_PROJECTS"], projectKey).then((g) => g.includes("ADMINISTER_PROJECTS"), () => false));
    }
    return known.get(projectKey);
  };
}

export const projectOf = (issueKey) => String(issueKey || "").split("-")[0];

export const ADMIN_ONLY = { ok: false, message: "Only a Jira admin can do this." };
