# Warden privacy policy

_Last updated: 19 December 2026_

Warden is an Atlassian Forge app. It runs entirely on Atlassian's infrastructure ("Runs on Atlassian"): it has no servers of its own and sends no data outside Atlassian.

## What Warden stores

Inside your site's Forge storage (Atlassian's key-value store for this app), Warden keeps:

- **The mandate**: the rules an admin sets on the Warden page (projects, labels, limits, protected goals, the cap on waiting approvals, the second-person setting), with its version, the time of the last change and the Atlassian account ID of the admin who made it.
- **The decision ledger**: one record per agent request, with the time, the Atlassian account ID of the person the agent acted for, the issue key, the issue's summary, status, priority, labels and assignee (account ID and name) at that moment, the Atlassian Goals linked to the issue when Warden asked the Teamwork Graph, the requested change (including the text of a comment, or the name or e-mail typed for an assignee), the verdict and the rules that fired, the result of the change, who approved, declined or undid it and when.
- **Approval requests**: held changes waiting for a person, with the same fields. They stay after they are decided.
- **The write budget**: short-lived lists of recent agent writes and of changes waiting for approval (time, decision ID, a run ID that contains the Atlassian account ID, and whether the change waits), which Warden uses to enforce limits. They are set to expire after 72 hours, and Warden ignores entries older than 24 hours.
- **One-time claims**: a note of who is approving, declining or undoing a change, saving the mandate, or asking for a change at that moment (account ID and time). They are set to expire after one hour.

## What Warden reads

Warden reads Jira issues and users, and Atlassian Goals linked to issues through the Teamwork Graph, always with the permissions of the person using it (`asUser`). It reads them only to judge, carry out or undo a requested change. It also asks Jira whether the person using the app is a Jira admin or an admin of a project, and reads the site's projects to fill the lists on the mandate form.

One read runs as the app instead (`asApp`): the names of the site's issue types, priorities and statuses. They are site-wide lists, not issue data. Jira returns these names in each person's profile language, so Warden reads them as the app to keep the rules matching. Warden keeps them in memory for a minute and does not store them.

## What Warden writes to Jira

Only what a person asked for, as that person: moving an issue, setting its priority, assigning it, adding a comment, deleting a comment when an agent's comment is undone, and, when an admin selects the button, creating demo issues.

## Who sees what inside Warden

- Jira admins see the whole ledger and can export it as a CSV file. On the page, the content of a record is hidden from an admin who cannot open the issue in Jira today; the export is the full record.
- Everyone else sees, on the Warden page, only the requests made in their own name, plus the held changes they asked for or are allowed to decide, and only for issues they can open in Jira today.
- The Warden panel on an issue shows the agent history of that issue and the changes waiting on it (what was asked, the verdict, the outcome and who asked, including a requested comment) to anyone who can see that issue.
- Everyone with access to the Warden page can read the mandate.

## What Warden does not do

- Warden sends nothing to servers of its own or to third parties. The app declares no external egress.
- No analytics, tracking or advertising.
- Warden calls no language model. Its decisions are made by plain code.

## Agents that use Warden

The results of Warden's actions (issue details from a search, verdicts and reasons) go back to whoever asked: the Rovo agent, which is a language model run by Atlassian, or an MCP client you connect yourself. What those agents do with the results is governed by their own terms.

## Retention and deletion

Data stays in your site's Forge storage while the app is installed. When Warden is uninstalled, Atlassian soft-deletes the data and keeps it for its retention period, as it does for every Forge app; see Atlassian's [hosted storage data lifecycle](https://developer.atlassian.com/platform/forge/storage-reference/hosted-storage-data-lifecycle/). Warden keeps no copy anywhere else.

## Contact

Questions or requests: open an issue at https://github.com/MuhammadNabiyev/warden/issues
