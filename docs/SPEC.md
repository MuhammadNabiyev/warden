# Warden: guardrails for Rovo agents (Codegeist 2026)

Category: **Apps for Software Teams**. Bonus category (the form allows one): **Best Agents (Rovo)**.

This spec describes the app as it ships. What was tested, and what was not, is in the [README](../README.md#what-was-tested-and-what-was-not).

## Problem
Teams are letting Rovo agents change Jira: transition issues, assign, edit priority, comment. A prompt that says "never touch security issues" is a suggestion; a confused or manipulated agent can ignore it. Admins have no per-agent limits, no approval step and no audit trail.

## Idea
The model proposes, plain code decides. Warden is the policy layer between a Rovo agent and Jira. Every write an agent wants to make passes a deterministic policy engine and returns **Cleared**, **Hold** (a person approves in Jira) or **Refused** (with the exact rule). Everything lands in an audit ledger, and an agent's change can be undone.

## What ships
1. **Policy engine** (`src/policy`, pure JavaScript, unit tested, property-tested). The policy is called a mandate:
   - allowed action kinds: `transition`, `assign`, `comment`, `set_priority`
   - allowed projects, blocked labels (e.g. `security`), protected issue types
   - rolling limits: writes per run, per hour, per day, counted from real timestamps
   - hold rules: sensitive labels; a priority set to, or lowered from, a sensitive priority (default Highest); sensitive statuses (default Done and Closed, and every status in Jira's Done category when "Done" is listed); an assignee outside the project; a run longer than N; work linked to a protected goal (Teamwork Graph); context that could not be checked
   - approval queue cap (`maxPending`, default 25): past it, a change that would be held is refused with `APPROVAL_QUEUE_FULL`. The queue is the number of waiting changes that hold a slot in the write budget (see Write budget), plus those that have waited for more than a day
   - optional second-person rule (`secondPerson`, default off)
   - expiry, and pause, resume, renew and revoke
   - a save of the mandate form is refused when the form carries a version older than the stored one
2. **Rovo agent "Triage Steward"** (`rovo:agent`) with seven `action` modules: four guarded writes (move, set priority, assign, comment) and three free reads (search, explain the mandate, preview a bulk change). The prompt tells it to preview before changing more than three issues. That is a prompt, not a rule.
3. **MCP tools** (`rovo:mcp`): the same seven actions, so any MCP client gets the same guardrails.
4. **Warden page** (`jira:globalPage`, UI Kit), four tabs. Overview: waiting changes with Approve change and Decline, recent activity, what the agent may do, and Ask Triage Steward (opens Rovo chat with a prompt; shown when Rovo is available and a project is allowed). Activity: the ledger with Undo change and Export ledger (CSV), which shows the CSV as text to copy. Mandate: the editor, pause, revoke, check linked goals. Simulator. A banner at the top shows a paused, revoked or expired mandate, with Resume, Reinstate and Renew for 30 days. A setup card (shown while the mandate has no project) allows a project or creates 24 demo issues.
5. **Warden panel on the issue** (`jira:issueContext`, UI Kit): what agents may do with this issue, the waiting changes on it with Approve and Decline, the agent history of the issue (last 10 decisions), and a "N waiting" label on the collapsed panel. Anyone who can read the issue sees all of it.
6. **Ledger**: every request, verdict, rules, actor, source (Rovo or MCP), issue, change, outcome, approver and undo. Exportable as CSV with formula-safe cells. An entry that was still `running` a minute after it began (the run was cut off) is shown as `interrupted`; the stored entry is not changed.
7. **`app.rovo` metadata** (tag, description, keywords) in the manifest. Atlassian's `rovo:mcp` reference requires it from 5 January 2027 for apps that define a `rovo:mcp` module.

Not built: sub-task creation, an admin page in Custom UI, natural-language mandate drafting, per-agent mandates (there is one mandate per install).

## Rights
The Warden page is open to everyone in Jira, so every call checks the person first, with Jira's own permission check (`/mypermissions`) as that person. If Jira cannot answer, the answer is no.

| Action | Who |
|---|---|
| Save the mandate, pause, resume, renew, create demo issues, export the ledger | Jira admins (`ADMINISTER`) |
| Approve a held change | Jira admins, and admins of the issue's project (`ADMINISTER_PROJECTS`). With `secondPerson` on, not the person who requested it |
| Decline a held change | The same people, and the person who requested it (withdraw) |
| Undo an agent change | The person who asked for it, Jira admins, and admins of the issue's project |
| See the ledger on the page | Jira admins: all of it. Everyone else: only entries made in their own name. For an issue the person cannot open today, admins see only that a decision was made, without its content, and everyone else sees nothing |
| See held changes on the page | Jira admins: all. Everyone else: those they requested and those they may decide |
| Read the mandate, list the Jira options for the pickers, run the simulator | Everyone (read-only, with their own Jira permissions) |
| Check linked goals | The resolver function is open to everyone. The page shows its button only in the mandate editor, which is for admins |
| Open the panel on an issue | Anyone who can read that issue; the panel shows all agent history and all waiting changes of that issue |

## Architecture
- Forge app, `nodejs24.x`, `@forge/api` (`requestJira`), `@forge/kvs`, `@forge/resolver`, `@forge/react` (UI Kit). Runs on Atlassian, no egress: the manifest declares no `permissions.external` and no `remotes`.
- Scopes: `read:jira-work`, `write:jira-work`, `read:jira-user`, `storage:app`, `read:graph:issue:jira`, `read:graph:goal:atlassian`.
- Pure modules (policy, defaults, CSV export) are framework-free and run unchanged in `app/warden-agent/scripts/policy-server.mjs`, a local HTTP harness for black-box tests.
- Every call that reads or writes issues, users, permissions or the Teamwork Graph runs as the person who is acting: the user of the agent for a cleared change, the approver for an approval, the person who clicks for an undo. The one exception is a read of the site's issue type, priority and status names (`src/jira.js`, `siteTerms`), which runs as the app and is kept for a minute. Jira returns those names in each person's profile language; reading them as the app keeps a rule about "Epic" or "Done" matching for every user. If the app cannot read them, the call fails and the change is not made.

### Write path (`src/guard.js`)
1. Check that the issue key is one key such as PAY-12 (`NOT_AN_ISSUE_KEY` otherwise). Read the facts from Jira (never from the agent's words).
2. Resolve the change: find the Jira step the agent means (by status name, then by button name), the user, the priority. A comment may have at most 5,000 characters. The policy judges the status the issue would land in and its category.
3. Ask the Teamwork Graph about protected goals, if the mandate lists any. It follows all pages up to 100 goals. A failed call is repeated up to three times. If the graph still cannot answer, or there are more goals, the change is held (`CONTEXT_UNAVAILABLE`).
4. If the same change already waits and would still be held, return that request (no new slot).
5. Judge and take a slot in one atomic step (`reserveWrite`). A slot is taken for a change that is cleared or held and can really be made. Cleared and held changes both use the hourly, daily and per-run limits.
6. Refused: record it. Not possible (no such status, person, priority or step; nothing to change; too long): record it, no slot used.
7. Hold: take the slot, then, one identical change at a time, record the entry as `pending`, save the approval and remember the open request. A second identical request that arrives meanwhile gets that request back, or `ALREADY_ASKED` if it came while the first was being saved; either way its own slot is given back, so one request waits.
8. Cleared: read the mandate once more (if it changed or expired meanwhile, refuse with `MANDATE_CHANGED`), record the entry as `running`, then write. If the record fails, release the slot and stop. After the write, mark `executed`. If Jira refuses (a 4xx answer), release the slot and mark `failed`. If Jira does not answer (a 5xx or no response), the change may have landed: mark `interrupted` and keep the slot.

### Approval path
Check rights (and the second-person rule), the mandate (active, not expired), re-read the issue, claim the request (one winner), stop as `stale` if the field the change is about (status for a move, priority for a priority change, assignee for an assignment) or the issue key changed, then re-judge against the current mandate. The cap on waiting changes is not applied again, because the change is already counted. For a move, the workflow step is looked up again by the id of the target status; if Jira no longer offers one, the request keeps waiting. A refusal closes the request as `refused` and gives its slot back. A used-up limit leaves it waiting. Otherwise the slot moves to the present, stops counting as waiting and still belongs to the run that asked for it, the entry becomes `running` with the time of approval, and the change is written as the approver. If that run is cut off, the next person who approves or declines finds the approval time in the ledger: the request is closed as `interrupted` and the change is never written a second time. If Jira refuses, the slot is given back and the request is marked `failed`.

Decline: the person who asked, or a person with the right to decide, claims the request (one winner), marks it `declined` and gives the slot back.

### Undo path
Check rights, claim the entry (one winner), read the issue, leave it alone if the field the agent changed is no longer as the agent left it (status, priority or assignee; other fields do not matter), then put it back. A status needs a workflow step back to the old status, found by status id. A comment is deleted without checking for later edits. Undo marks the original entry `undone`; it does not use the policy engine and gives no slot back.

### Write budget (`src/store.js`)
The budget is a chain of numbered snapshots, `usage:at:<n>`, each holding the writes of the last 24 hours. Taking a slot means creating snapshot n+1 from snapshot n with `FAIL_IF_EXISTS`, so one caller wins each number. A caller that loses reads the winner's snapshot, is judged again against it, and tries the next number (at most 40 tries, then it stops with nothing written). `usage:head` is only a hint. Snapshots expire after 72 hours.

A change that waits for a person has a slot marked `held`. The engine counts the marked slots as the waiting queue, so the cap on waiting changes is decided on the same snapshot as the write limits. Approval moves the slot to the present and removes the mark. Declining, an outdated or refused request, and a change that Jira refuses release the slot. A slot falls out of the window after 24 hours; from then on the change counts toward the cap through the list of waiting changes.

## Data model (Forge KVS)
- `mandate:default`: the mandate (one per install)
- `ledger:<reverse-time>:<id>`: a decision, newest first
- `issue:<KEY>:<reverse-time>:<id>`: pointer to a decision, for the panel on an issue
- `approval:<id>`: a held change, kept after it is decided
- `pending:<id>`: exists only while the change waits (the list of waiting changes)
- `held:<KEY>:<kind>:<digest>`: the open request for exactly this change
- `usage:head`, `usage:at:<n>`: the write budget
- `claim:<what>`: one-time rights, such as `claim:approval:<id>`, `claim:undo:<id>`, `claim:mandate` and one per identical held change. They expire after 1 hour. A claim older than a minute was left behind by a run that was cut off; one caller can take it over, and renews it so that its expiry cannot let a second one in

## Verdict contract
`evaluate(mandate, proposal, usage, now, waiting) -> { decision: "allow"|"hold"|"deny", reasons: [{code, message}] }`.
- Hard rules are all-of, not first-match, and deny wins over hold. `hold` never writes until approved. `deny` never writes.
- Deny codes: `MANDATE_REVOKED`, `MANDATE_PAUSED`, `MANDATE_EXPIRED`, `ACTION_NOT_ALLOWED`, `PROJECT_OUTSIDE_MANDATE`, `BLOCKED_LABEL`, `PROTECTED_ISSUE_TYPE`, `HOURLY_LIMIT`, `DAILY_LIMIT`, `RUN_LIMIT`, `APPROVAL_QUEUE_FULL`, and `MANDATE_CHANGED` (set by the guard).
- Hold codes: `SENSITIVE_LABEL`, `SENSITIVE_PRIORITY`, `SENSITIVE_STATUS`, `OUTSIDE_ASSIGNEE`, `LARGE_RUN`, `PROTECTED_GOAL`, `CONTEXT_UNAVAILABLE`.
- Not possible (set by the guard, not the engine; recorded, nothing written, no slot): `NOT_AN_ISSUE_KEY`, `ISSUE_UNREADABLE`, `CHANGE_UNREADABLE`, `ALREADY_SET`, `UNKNOWN_STATUS`, `UNKNOWN_PRIORITY`, `UNKNOWN_USER`, `AMBIGUOUS_USER`, `COMMENT_TOO_LONG`, `ALREADY_ASKED`.
- `evaluatePlan(mandate, proposals, usage, now, waiting)` judges a batch. Each item sees the usage and queue that the earlier items would add, and a change that would wait counts as if it ran. The agent's preview judges up to 50 issues (JQL, kinds: transition, set_priority, comment); the Simulator on the page up to 40 (transition, set_priority). Issues that have the value already, or that Jira would not let this person move there, are only counted, and the answer says so, also when more issues match than were judged.

## Risks and open questions
- Warden judges only changes that come through its own actions. An agent with another Jira write tool bypasses it.
- Jira and KVS cannot be written in one transaction. The ledger entry is written first, so a change is never made without a record. If storage fails after Jira accepted the change, the entry can stay `running`; after a minute it shows as `interrupted`, and its slot stays taken.
- The duplicate check (`held:` key) is read first and then guarded by a one-time claim, so identical requests at the same moment leave one waiting request. A caller that loses the claim gets `ALREADY_ASKED`.
- A burst of more than 40 parallel writes that all fit the limits can exhaust the 40 tries of the last callers ("Too many agent writes at the same moment"). Nothing is written for them. Not tested. The burst of 30 on the real KVS took 11 to 13 seconds, and a larger one takes longer.
- Undo of a status needs a step back in the workflow. Undo of a comment deletes it without checking for later edits.
- The source of a call (`rovo` or `mcp`) is guessed from the module key, and the account id of an MCP caller is read from the call context. Not confirmed with a real MCP client. Atlassian turns external MCP access off by default; an admin enables it for each installation (`rovo:mcp` reference).
- Rovo agent availability on the judge's site is outside Warden's control. The Warden page and the simulator work without Rovo.
