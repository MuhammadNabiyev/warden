import React, { useRef, useState } from "react";
import {
  Box,
  Button,
  Heading,
  Inline,
  Link,
  Select,
  Stack,
  Text,
  Textfield,
} from "@forge/react";
import { invoke } from "@forge/bridge";
import {
  Field,
  list,
  reasonText,
  styles,
  Verdict,
  VerdictSummary,
} from "./parts";

export function groupRows(rows) {
  const groups = new Map();
  for (const row of rows) {
    const reason = reasonText(row.reasons, row.decision);
    const key = `${row.decision}:${list(row.reasons)
      .map((r) => `${r.code}:${r.message}`)
      .sort()
      .join("|")}`;
    if (!groups.has(key))
      groups.set(key, { key, decision: row.decision, reason, rows: [] });
    groups.get(key).rows.push(row);
  }
  return [...groups.values()].sort(
    (a, b) =>
      ["allow", "hold", "deny"].indexOf(a.decision) -
      ["allow", "hold", "deny"].indexOf(b.decision),
  );
}
function ResultGroup({ group }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <Box xcss={styles.row}>
      <Stack space="space.150">
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Verdict decision={group.decision} />
          <Text weight="bold">
            {group.rows.length} {group.rows.length === 1 ? "issue" : "issues"}
          </Text>
        </Inline>
        <Text>{group.reason}</Text>
        <Inline space="space.150" shouldWrap>
          {group.rows.map((r) => (
            <Link
              key={r.issueKey}
              href={`/browse/${encodeURIComponent(r.issueKey)}`}
            >
              {r.issueKey}
            </Link>
          ))}
        </Inline>
        <Inline>
          <Button
            appearance="subtle"
            spacing="compact"
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? "Hide issue summaries" : "Show issue summaries"}
          </Button>
        </Inline>
        {expanded && (
          <Stack space="space.100">
            {group.rows.map((r) => (
              <Text key={r.issueKey} size="small">
                {r.issueKey}: {r.summary}
              </Text>
            ))}
          </Stack>
        )}
      </Stack>
    </Box>
  );
}

export default function Simulator({ project, options, stopped }) {
  const projectQuery = project
    ? `project = "${project.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}" AND statusCategory != Done ORDER BY updated DESC`
    : "statusCategory != Done ORDER BY updated DESC";
  const [jql, setJql] = useState(projectQuery);
  const [kind, setKind] = useState("transition");
  const [toStatus, setToStatus] = useState("Done");
  const [priority, setPriority] = useState("Highest");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [notice, setNotice] = useState(null);
  const [runLabel, setRunLabel] = useState("");
  const locked = useRef(false);
  const [snapshot, setSnapshot] = useState("");
  const config = JSON.stringify({ jql, kind, toStatus, priority });
  const preset = (type) => {
    setJql(projectQuery);
    setKind(type);
    if (type === "transition") setToStatus("Done");
    else setPriority("Highest");
  };
  const run = async () => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setNotice(null);
    try {
      const next = /** @type {any} */ (
        await invoke("simulate", {
          jql,
          kind,
          ...(kind === "transition" ? { toStatus } : { priority }),
          max: 40,
        })
      );
      if (next?.error) {
        setNotice({ ok: false, message: String(next.error) });
        return;
      }
      if (!Array.isArray(next?.rows) || !next?.summary)
        throw new Error("Could not read the simulation result. Try again.");
      setResult(next);
      setSnapshot(config);
      setRunLabel(
        kind === "transition"
          ? `Move to ${toStatus}`
          : `Set priority to ${priority}`,
      );
      setNotice(null);
    } catch (e) {
      setNotice({
        ok: false,
        message:
          e.message ||
          "Could not simulate this plan. Check the JQL and try again.",
      });
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };
  const targets = (values, current) =>
    [...new Set([...values, current].filter(Boolean))].map((value) => ({
      value,
      label: value,
    }));
  const total = result
    ? Object.values(result.summary).reduce((a, b) => a + b, 0)
    : 0;
  return (
    <Stack space="space.300">
      <Stack space="space.150">
        <Heading size="medium">Try a plan before it runs</Heading>
        <Text>
          Preview up to 40 issues against the current mandate. Nothing is
          written to Jira.
        </Text>
        <Inline space="space.100" shouldWrap>
          <Button isDisabled={busy} onClick={() => preset("transition")}>
            Move every open issue to Done
          </Button>
          <Button isDisabled={busy} onClick={() => preset("set_priority")}>
            Raise open issues to Highest
          </Button>
        </Inline>
      </Stack>
      <Field id="sim-jql" label="Issues (JQL)">
        <Textfield
          id="sim-jql"
          value={jql}
          isInvalid={Boolean(notice)}
          isDisabled={busy}
          onChange={(e) => setJql(e.target.value)}
          isMonospaced
        />
        {notice && (
          <Text size="small" color="color.text.danger">
            {notice.message}
          </Text>
        )}
      </Field>
      <Inline space="space.200" shouldWrap>
        <Field id="sim-kind" label="Proposed action">
          <Select
            id="sim-kind"
            isDisabled={busy}
            options={[
              { value: "transition", label: "Change status" },
              { value: "set_priority", label: "Change priority" },
            ]}
            value={{
              value: kind,
              label:
                kind === "transition" ? "Change status" : "Change priority",
            }}
            onChange={(o) => setKind(o.value)}
          />
        </Field>
        {kind === "transition" ? (
          <Field id="sim-status" label="Destination status">
            <Select
              id="sim-status"
              isDisabled={busy}
              options={targets(options.statuses, toStatus)}
              value={{ value: toStatus, label: toStatus }}
              onChange={(o) => setToStatus(o.value)}
            />
          </Field>
        ) : (
          <Field id="sim-priority" label="New priority">
            <Select
              id="sim-priority"
              isDisabled={busy}
              options={targets(options.priorities, priority)}
              value={{ value: priority, label: priority }}
              onChange={(o) => setPriority(o.value)}
            />
          </Field>
        )}
      </Inline>
      <Inline>
        <Button
          appearance={stopped ? "default" : "primary"}
          isDisabled={busy || !jql.trim()}
          onClick={run}
        >
          {busy ? "Checking the plan…" : "Simulate plan"}
        </Button>
      </Inline>
      {result && (
        <Stack space="space.200">
          <Heading size="medium">
            {total
              ? `${total} ${total === 1 ? "issue" : "issues"} checked`
              : list(result.notes).length
                ? "Nothing to change"
                : "No matching issues"}
          </Heading>
          <Text size="small" color="color.text.subtle">
            {runLabel} · preview limited to 40 issues.{" "}
            {notice
              ? "Previous preview kept. Run again after fixing the error."
              : snapshot !== config
                ? "The form has changed. Simulate again to update these results."
                : "These verdicts describe this preview, not an executed run."}
          </Text>
          {list(result.notes).length > 0 && (
            <Text size="small">{result.notes.join(" ")}</Text>
          )}
          {total > 0 ? (
            <Stack space="space.200">
              <VerdictSummary counts={result.summary} />
              <Text size="small">
                Cleared would be written. Hold would wait for a person. Refused
                would remain unchanged.
              </Text>
              {groupRows(result.rows).map((group) => (
                <ResultGroup key={group.key} group={group} />
              ))}
            </Stack>
          ) : (
            <Text>
              Change the JQL or choose a project with open issues, then simulate
              again.
            </Text>
          )}
        </Stack>
      )}
    </Stack>
  );
}
