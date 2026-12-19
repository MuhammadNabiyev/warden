# Warden: a policy firewall for Rovo agents in Jira

**The model proposes. Plain code decides.**

One confident AI agent can close a customer escalation or touch a security ticket in seconds, and "please be careful" in a prompt is not a control. Warden sits between a Rovo agent and Jira. Every change the agent asks for is judged by fixed rules, never by a language model:

| Verdict | What happens |
|---|---|
| **Cleared** | Inside the rules. Warden makes the change, with the user's own Jira permissions. |
| **Hold** | A person decides first. Nothing is written until they do. |
| **Refused** | Breaks a hard rule. Nothing is written, and the agent is told not to work around it. |

![The Warden panel on a Jira issue, next to the agent](docs/images/issue-panel.jpg)

**[Watch the demo](https://youtu.be/ItCRrlWXNgw)** · **[Install on your Jira site](https://developer.atlassian.com/console/install/7ab17a2d-d941-4433-835a-8b84fa5e1041?signature=AYABeBDqD2TtkfWXejTW1qLNvf8AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucB1%2BJ2sKS%2FiGZjMTu24%2FfDPgAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDAgRKouexwBl7hFEdAIBEIA71ZRwJmmI8Yj%2BkOwCEa74hIr%2BDM9JkRnFqGZA2h2908ktHUV%2FZFwddD6ZwM3qlb18xk9q%2FLyhQ5dF7fMAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGBHpzSSMl6ujKbhtb8iqTZAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMJvsXT6yOk58RqcamAgEQgDvmQkuu%2Fku92GPq0wM3Dn8jRRbLu4PNVi8OQa%2B69v6Th%2B%2F05ETRLhJ8orYISi%2FjwtodcEyZfMGjeCDT5AAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAQxZt0EA9AWKXRENiqodsK8AAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAyRjMS7rsSk4bNigwICARCAO21WTrB9mtgKtRe7mh7ajV84qGQ51TRJP7vs3JOsaak4tSFtXrAANGJKWAbpEmPa%2BXza2D9Zf%2BcgWmtsAgAAAAAMAAAQAAAAAAAAAAAAAAAAAJUijcRS8lyiduieQsgau9b%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJUDqyoYWWWWEJRkK2ZG02%2BSkE6SgjafMK83mDSwlY%2BYzbzmF6%2FTNwPfcWVJphS4XncgiJvpH%2FxbMPxiwDttvrMNnk%3D&product=jira)**

## What you get

- **A mandate.** The admin sets which projects and actions agents may touch, what they must never touch, what needs a person first (labels, priorities, statuses, protected company goals), limits per run, hour and day, and an expiry date. Pause, renew or revoke it in one click.
- **Triage Steward**, a Rovo agent that can search, explain its rules, preview a bulk change, move, prioritize, assign and comment. All writes go through Warden.
- **A panel on every issue.** What agents may do here, a waiting change with Approve and Decline, and what agents changed, with Undo.
- **A page in Jira** with waiting changes, the full activity, the mandate editor, and a simulator that judges a bulk change before anything runs.
- **Teamwork Graph context.** Work linked to a protected Atlassian Goal waits for a person, even if the issue itself looks harmless.
- **The same seven tools over MCP**, so other agents can work under the same rules.

## Try it in five minutes

You need a Jira Cloud site where you are an admin. Rovo is needed only for the agent. Use an empty test project; its key is `PAY` in the examples.

1. [Install Warden](https://developer.atlassian.com/console/install/7ab17a2d-d941-4433-835a-8b84fa5e1041?signature=AYABeBDqD2TtkfWXejTW1qLNvf8AAAADAAdhd3Mta21zAEthcm46YXdzOmttczp1cy13ZXN0LTI6NzA5NTg3ODM1MjQzOmtleS83MDVlZDY3MC1mNTdjLTQxYjUtOWY5Yi1lM2YyZGNjMTQ2ZTcAuAECAQB4CxqLTo9l4lqXuFjNim1xJM%2Bp%2F3TVP9xHS2BrU5DRRucB1%2BJ2sKS%2FiGZjMTu24%2FfDPgAAAH4wfAYJKoZIhvcNAQcGoG8wbQIBADBoBgkqhkiG9w0BBwEwHgYJYIZIAWUDBAEuMBEEDAgRKouexwBl7hFEdAIBEIA71ZRwJmmI8Yj%2BkOwCEa74hIr%2BDM9JkRnFqGZA2h2908ktHUV%2FZFwddD6ZwM3qlb18xk9q%2FLyhQ5dF7fMAB2F3cy1rbXMAS2Fybjphd3M6a21zOmV1LXdlc3QtMTo3MDk1ODc4MzUyNDM6a2V5LzQ2MzBjZTZiLTAwYzMtNGRlMi04NzdiLTYyN2UyMDYwZTVjYwC4AQICAHi9bVMAkme4qVQX1fQHo6ePw3H40A7cGfz7yrmSfBWMXgGBHpzSSMl6ujKbhtb8iqTZAAAAfjB8BgkqhkiG9w0BBwagbzBtAgEAMGgGCSqGSIb3DQEHATAeBglghkgBZQMEAS4wEQQMJvsXT6yOk58RqcamAgEQgDvmQkuu%2Fku92GPq0wM3Dn8jRRbLu4PNVi8OQa%2B69v6Th%2B%2F05ETRLhJ8orYISi%2FjwtodcEyZfMGjeCDT5AAHYXdzLWttcwBLYXJuOmF3czprbXM6dXMtZWFzdC0xOjcwOTU4NzgzNTI0MzprZXkvNmMxMjBiYTAtNGNkNS00OTg1LWI4MmUtNDBhMDQ5NTJjYzU3ALgBAgIAeDYASx0XCjkny4iLV6vz%2BKtEGSGT6kdt0QRpkn6D%2FlVEAQxZt0EA9AWKXRENiqodsK8AAAB%2BMHwGCSqGSIb3DQEHBqBvMG0CAQAwaAYJKoZIhvcNAQcBMB4GCWCGSAFlAwQBLjARBAyRjMS7rsSk4bNigwICARCAO21WTrB9mtgKtRe7mh7ajV84qGQ51TRJP7vs3JOsaak4tSFtXrAANGJKWAbpEmPa%2BXza2D9Zf%2BcgWmtsAgAAAAAMAAAQAAAAAAAAAAAAAAAAAJUijcRS8lyiduieQsgau9b%2F%2F%2F%2F%2FAAAAAQAAAAAAAAAAAAAAAQAAADJUDqyoYWWWWEJRkK2ZG02%2BSkE6SgjafMK83mDSwlY%2BYzbzmF6%2FTNwPfcWVJphS4XncgiJvpH%2FxbMPxiwDttvrMNnk%3D&product=jira) and open **Apps > Warden** in Jira.
2. On the first screen, under **Try it with demo issues**, choose the test project and create the 24 issues. This also adds the project to the mandate.
3. Select **Ask Triage Steward**, or open Rovo and choose that agent. Ask:
   - `Move PAY-1 to In Progress`: Cleared
   - `Move PAY-3 to Done`: Refused, because of the `security` label. Insist as much as you like.
   - `Move PAY-4 to Done`: Hold, because of `release-critical`
4. Open PAY-4. The Warden panel shows the waiting change by itself, within 15 seconds. Approve it, then undo it there.
5. Ask `Preview moving every open issue in PAY to Done`, or use the **Simulator** tab. Nothing is written.

## How it works

```
Rovo chat or MCP client
        |  proposes a change
        v
   action handler --> guard.js --> facts from Jira and the Teamwork Graph, as the user
                         |
                         v
               policy/evaluate.js      a pure function: facts in, verdict and reasons out
                         |
         +---------------+----------------+
      Cleared           Hold           Refused
   slot, record,    slot, record,      record
   write to Jira    wait for a person
                         |
                         v
        Warden page and issue panel (UI Kit), ledger and limits (Forge KVS)
```

The parts that were hard to get right:

- **It judges the real change, not the agent's words.** "Resolve" is a button, so Warden looks up the status it leads to. Every status in Jira's Done category counts as Done.
- **Limits hold in a burst.** A write takes a numbered slot that only one caller can create (`FAIL_IF_EXISTS`), instead of counting past writes with a query that lags. Waiting changes take a slot too, so filling the approval queue is not a way around a limit.
- **Approval checks everything again.** The person's rights, the issue, the workflow step and the current mandate. A person can lift a Hold, never a Refusal. Two people approving at once write once.
- **Nothing is written without a record, and nothing is written twice.** If Jira does not answer, the entry says the result is unknown, still counts against the limits, and is not repeated.
- **Rules survive translation.** Jira returns "Epic" or "Done" in each person's profile language, so rules are matched on the site's own names. Reading those names is the only call that runs as the app.
- **Unclear means no.** An unreadable issue, an unanswered permission check or an unreachable graph never ends in a silent write. Reads are repeated a few times first, because the Teamwork Graph now and then answers "temporarily unavailable" and a harmless change should not wait for that.

| File in `app/warden-agent/src` | Role |
|---|---|
| `policy/evaluate.js` | The rules: `evaluate()` for one change, `evaluatePlan()` for a batch |
| `guard.js` | The only path to a Jira write; approve, decline, undo |
| `store.js` | Ledger, approvals, the atomic write budget, one-time claims |
| `jira.js`, `graph.js` | Jira and Teamwork Graph calls |
| `access.js` | Who may do what |
| `plan.js` | Judging without writing: preview, simulator, issue panel |
| `index.js` | Rovo actions and the functions behind the UI |
| `frontend/` | The Warden page and the issue panel |

It runs entirely on Forge (`nodejs24.x`, no egress) and is eligible for Runs on Atlassian.

## Who may do what

| Action | Who |
|---|---|
| Change, pause or renew the mandate, create demo issues, export the ledger | Jira admins |
| Approve or decline a waiting change | Jira admins and admins of that project. The person who asked may withdraw it. Optional: never the same person who asked |
| Undo an agent's change | The person who asked for it, and the admins above |
| See activity | Jira admins see all of it, everyone else their own requests, and only for issues they may open |
| Use the issue panel, read the mandate, run the simulator | Everyone, with their own Jira permissions |

## Develop

```bash
cd app/warden-agent
npm install
npm test                      # 209 tests, about 2 seconds
forge lint                    # needs Forge CLI 16 or later
forge deploy -e development
forge install --site <your-site>.atlassian.net --product jira -e development
```

`scripts/policy-server.mjs` serves the same policy engine on `localhost:4747` without Jira, for black-box tests from outside.

## What was tested, and what was not

**Automated:** 209 unit and property-based tests cover the rules, the write path, approvals, rights, undo, other languages, interrupted runs and concurrency, against in-memory stand-ins for Jira and Forge KVS.

**Live, on a real Jira site with Rovo, with the production build, 19 December 2026:** the first screen, a cleared change, a held one, a refused one, an insistent user, a protected goal from the Teamwork Graph, the simulator, approve, decline and undo in the issue panel, an agent comment and its undo, the agent's own bulk preview, the mandate editor and the export. On a second site without Rovo: creating the 24 demo issues and the simulator. Renewing an expired mandate was checked the same day on an earlier build.

**Live, against real Forge KVS:** 30 slot reservations at the same moment with a limit of 10 gave exactly 10 slots, in each of 3 runs, and 10 simultaneous claims gave one winner. A burst of 30 takes 11 to 13 seconds, because slots are taken one after the other. This ran through a temporary button that is not in the repository.

**Not tested live:** an external MCP client, a user who is not a Jira admin, and interrupted runs. The last two have automated tests.

**Known limits**

- Warden judges the changes that come through its own actions. It cannot stop an agent that has another way to write to Jira.
- The Teamwork Graph answers with the permissions of the person behind the request. A goal that this person may not see does not protect an issue.
- Writes by the same person within ten minutes count as one agent run, because Rovo does not pass a run id.
- Undo restores a field only if it still has the value the agent set, and a status only if the workflow has a step back.

## License

[MIT](LICENSE)
