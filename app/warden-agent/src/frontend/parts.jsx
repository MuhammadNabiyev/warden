import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Box,
  Button,
  Icon,
  Inline,
  Label,
  Link,
  Lozenge,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  ModalTitle,
  Pressable,
  SectionMessage,
  Stack,
  Text,
  Tooltip,
  User,
  xcss,
} from "@forge/react";
import { invoke } from "@forge/bridge";

export const styles = {
  page: xcss({ width: "100%", maxWidth: "1120px", minWidth: "0px" }),
  panel: xcss({
    padding: "space.150",
    backgroundColor: "elevation.surface.sunken",
    borderRadius: "radius.medium",
  }),
  row: xcss({
    paddingBlock: "space.100",
    borderBottomWidth: "border.width",
    borderBottomStyle: "solid",
    borderBottomColor: "color.border",
  }),
  field: xcss({ flexGrow: 1, minWidth: "220px", maxWidth: "100%" }),
  inlineField: xcss({
    flexGrow: 1,
    width: "0px",
    minWidth: "220px",
    maxWidth: "100%",
  }),
  grow: xcss({ flexGrow: 1, width: "0px", minWidth: "0px", maxWidth: "100%" }),
  detail: xcss({
    flexGrow: 10,
    width: "0px",
    minWidth: "180px",
    maxWidth: "100%",
  }),
  actions: xcss({
    flexGrow: 1,
    width: "120px",
    minWidth: "80px",
    maxWidth: "100%",
    textAlign: "right",
  }),
  tab: xcss({ width: "100%", minWidth: "0px", paddingTop: "space.200" }),
  iconButton: xcss({
    padding: "space.100",
    borderRadius: "radius.small",
    color: "color.text.subtle",
    backgroundColor: "color.background.neutral.subtle",
    ":hover": { backgroundColor: "color.background.neutral.subtle.hovered" },
  }),
};
/** @type {Record<string, { label: string, appearance: 'success' | 'moved' | 'removed', color: 'color.background.success.bold' | 'color.background.warning.bold' | 'color.background.danger.bold' }>} */
export const verdicts = {
  allow: {
    label: "Cleared",
    appearance: "success",
    color: "color.background.success.bold",
  },
  hold: {
    label: "Hold",
    appearance: "moved",
    color: "color.background.warning.bold",
  },
  deny: {
    label: "Refused",
    appearance: "removed",
    color: "color.background.danger.bold",
  },
};
export const kinds = [
  { value: "transition", label: "Change status" },
  { value: "assign", label: "Assign issues" },
  { value: "comment", label: "Add comments" },
  { value: "set_priority", label: "Change priority" },
];
export const list = (value) => (Array.isArray(value) ? value : []);
export const when = (iso) =>
  iso && Number.isFinite(Date.parse(iso))
    ? new Date(iso).toLocaleString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "Time not recorded";
export const isExpired = (m) =>
  Boolean(m.expired || (m.expiresAt && Date.parse(m.expiresAt) <= Date.now()));
export const isStopped = (m) => isExpired(m) || m.status !== "active";
export const reasonText = (reasons, decision) =>
  list(reasons)
    .map((r) => r.message)
    .join(" ") ||
  (decision === "allow"
    ? "Passed every mandate check."
    : "No policy reason was recorded.");
export function Verdict({ decision }) {
  const v = verdicts[decision];
  return (
    <Lozenge appearance={v?.appearance || "default"}>
      {v?.label || "Unknown verdict"}
    </Lozenge>
  );
}
export function Notice({ value }) {
  return value ? (
    <SectionMessage appearance={value.ok ? "success" : "error"}>
      <Text>{value.message}</Text>
    </SectionMessage>
  ) : null;
}
export function Field({ id, label, hint = "", children, inline = false }) {
  return (
    <Box xcss={inline ? styles.inlineField : styles.field}>
      <Stack space="space.050">
        <Label labelFor={id}>{label}</Label>
        {children}
        {hint && (
          <Text size="small" color="color.text.subtle">
            {hint}
          </Text>
        )}
      </Stack>
    </Box>
  );
}
export function Reasons({ reasons, decision = "hold" }) {
  return <Text size="small">{reasonText(reasons, decision)}</Text>;
}
export const shortWhen = (iso) =>
  iso && Number.isFinite(Date.parse(iso))
    ? new Date(iso).toLocaleString("en-GB", {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "Time not recorded";
export const sourceName = (source) =>
  source === "rovo" ? "Rovo" : source === "mcp" ? "MCP" : "Source unknown";
export function RefreshControl({
  busy,
  onClick,
  label = "Refresh agent activity",
}) {
  return (
    <Tooltip content={busy ? "Refreshing…" : label}>
      <Pressable xcss={styles.iconButton} isDisabled={busy} onClick={onClick}>
        <Icon
          glyph="refresh"
          size="small"
          label={busy ? "Refreshing agent activity" : label}
        />
      </Pressable>
    </Tooltip>
  );
}
export function peopleFor(e) {
  const people = new Map();
  for (const [accountId, role, at] of [
    [e.actor || e.requestedBy, "Requested", e.at || e.createdAt],
    [e.approvedBy, "approved", e.approvedAt],
    [e.undoneBy, "undone", e.undoneAt],
  ]) {
    if (!accountId) continue;
    if (!people.has(accountId))
      people.set(accountId, { accountId, roles: [], times: [] });
    const person = people.get(accountId);
    person.roles.push(role);
    person.times.push(role + ": " + when(at));
  }
  return [...people.values()];
}
export function People({ entry }) {
  return (
    <Inline space="space.050" alignBlock="center" shouldWrap>
      {peopleFor(entry).map((person) => (
        <Tooltip
          key={person.accountId}
          content={
            person.roles.join(" and ") +
            " by this account. " +
            person.times.join(". ")
          }
        >
          <Box>
            <User accountId={person.accountId} hideDisplayName />
          </Box>
        </Tooltip>
      ))}
    </Inline>
  );
}
export function Requester({ accountId, source, at }) {
  return (
    <Inline space="space.100" alignBlock="center" shouldWrap>
      <People entry={{ actor: accountId, source, at }} />
      <Text size="small" color="color.text.subtle">
        {sourceName(source)} · {shortWhen(at)}
      </Text>
    </Inline>
  );
}

const POLL_MS = 15000;

// Keep the last good snapshot through refresh failures. A ref also prevents duplicate clicks.
// Agents work while the page is open, so it also looks for news quietly, without a spinner.
export function useSurface(resolver) {
  const [data, setData] = useState(null),
    [refreshing, setRefreshing] = useState(false),
    [error, setError] = useState(null),
    [notice, setNotice] = useState(null),
    [busy, setBusy] = useState(false),
    [written, setWritten] = useState(0);
  const locked = useRef(false),
    fetching = useRef(null),
    turn = useRef(0);
  const load = useCallback(() => {
    if (fetching.current) return fetching.current;
    turn.current += 1;
    setRefreshing(true);
    const task = (async () => {
      try {
        const next = await invoke(resolver);
        setData(next);
        setError(null);
        return next;
      } catch (e) {
        setError(e.message || "Could not refresh. Try again.");
        return null;
      } finally {
        fetching.current = null;
        setRefreshing(false);
      }
    })();
    fetching.current = task;
    return task;
  }, [resolver]);
  useEffect(() => {
    load();
    const timer = setInterval(async () => {
      const hidden = globalThis.document?.visibilityState === "hidden";
      if (hidden || locked.current || fetching.current) return;
      const mine = turn.current;
      try {
        const next = await invoke(resolver);
        // Anything the person did meanwhile is newer than this answer.
        if (mine !== turn.current || locked.current) return;
        setData((old) =>
          JSON.stringify(old) === JSON.stringify(next) ? old : next,
        );
        setError(null);
      } catch {
        // The next look, or the refresh button, reports a lasting problem.
      }
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [load, resolver]);
  const act = async (name, payload, success, refresh = true) => {
    if (locked.current) return null;
    locked.current = true;
    turn.current += 1;
    setBusy(true);
    setNotice(null);
    try {
      const result = /** @type {any} */ (await invoke(name, payload));
      if (result?.ok === false)
        throw new Error(result.message || "The action could not be completed.");
      const message = result?.message || success || "Change saved.";
      setNotice({ ok: true, message });
      if (["approve", "undo"].includes(name)) setWritten((n) => n + 1);
      if (refresh) await load();
      return result;
    } catch (e) {
      setNotice({
        ok: false,
        action: name,
        message: e.message || "The action failed. Try again.",
      });
      return null;
    } finally {
      locked.current = false;
      setBusy(false);
    }
  };
  return {
    data,
    refreshing,
    error,
    notice,
    busy,
    written,
    load,
    act,
    clearNotice: () => setNotice(null),
  };
}

export function VerdictSummary({ counts }) {
  const total = ["allow", "hold", "deny"].reduce(
    (n, d) => n + (counts[d] || 0),
    0,
  );
  return (
    <Stack space="space.150">
      {total > 0 && (
        <Inline space="space.0">
          {Object.entries(verdicts)
            .filter(([d]) => counts[d] > 0)
            .map(([d, v]) => (
              <Box
                key={d}
                xcss={xcss({
                  width: `${(counts[d] / total) * 100}%`,
                  height: "8px",
                  backgroundColor: v.color,
                })}
              />
            ))}
        </Inline>
      )}
      <Inline space="space.300" shouldWrap>
        {Object.keys(verdicts).map((d) => (
          <Inline key={d} space="space.100" alignBlock="center">
            <Verdict decision={d} />
            <Text weight="bold">{counts[d] || 0}</Text>
          </Inline>
        ))}
      </Inline>
    </Stack>
  );
}

export function Approval({
  item: a,
  busy,
  act,
  compact = false,
  stopped = false,
  primary = true,
  hideReasons = false,
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <Box xcss={styles.row}>
      <Stack space="space.100">
        <Inline space="space.100" shouldWrap alignBlock="center">
          {!compact && (
            <Link href={"/browse/" + encodeURIComponent(a.issueKey)}>
              {a.issueKey}
            </Link>
          )}
          <Box xcss={styles.grow}>
            <Text weight="bold">
              {a.change || (a.hidden ? hiddenChange : "Add comment")}
            </Text>
          </Box>
          <Verdict decision="hold" />
        </Inline>
        {!compact && a.before?.summary && (
          <Text size="small" color="color.text.subtle" maxLines={1}>
            {a.before.summary}
          </Text>
        )}
        {a.kind === "comment" && !a.hidden && (
          <Stack space="space.050">
            <Text maxLines={expanded ? undefined : 3}>
              {a.args?.text || "Comment text not recorded."}
            </Text>
            <Inline alignInline="end">
              <Button
                appearance="subtle"
                spacing="compact"
                onClick={() => setExpanded(!expanded)}
              >
                {expanded ? "Show less" : "Read full comment"}
              </Button>
            </Inline>
          </Stack>
        )}
        {!hideReasons && <Reasons reasons={a.reasons} />}
        <Inline
          space="space.100"
          spread="space-between"
          alignBlock="center"
          shouldWrap
        >
          <Requester
            accountId={a.requestedBy}
            source={a.source}
            at={a.createdAt}
          />
          {!a.canDecide && a.canWithdraw && (
            <Button
              isDisabled={busy}
              onClick={() =>
                act("decline", { id: a.id }, a.issueKey + ": withdrawn.")
              }
            >
              Withdraw
            </Button>
          )}
          {a.canDecide && (
            <Inline space="space.100" shouldWrap>
              <Button
                isDisabled={busy}
                onClick={() =>
                  act(
                    "decline",
                    { id: a.id },
                    a.issueKey + ": declined. Nothing written.",
                  )
                }
              >
                Decline
              </Button>
              <Button
                appearance={primary && !stopped ? "primary" : "default"}
                isDisabled={busy || stopped}
                onClick={() =>
                  act("approve", { id: a.id }, a.issueKey + ": approved.")
                }
              >
                Approve change
              </Button>
            </Inline>
          )}
        </Inline>
        {a.canDecide ? (
          stopped && (
            <Text size="small">
              Restore the mandate before approving this change.
            </Text>
          )
        ) : (
          <Text size="small" color="color.text.subtle">
            {a.cannotDecideReason ||
              "An eligible person must approve this change."}
          </Text>
        )}
      </Stack>
    </Box>
  );
}

export const outcomes = {
  executed: "Written",
  pending: "Waiting",
  approved: "Written",
  declined: "Declined",
  refused: "Nothing written",
  stale: "Outdated",
  failed: "Failed",
  running: "Writing",
  undone: "Undone",
  interrupted: "Result unknown",
};

export function reversal(e) {
  if (e.undoChange) return e.undoChange;
  if (e.kind === "transition" && e.before?.status)
    return `Restore status to ${e.before.status}.`;
  if (e.kind === "set_priority" && e.before?.priority)
    return `Restore priority to ${e.before.priority}.`;
  if (e.kind === "assign" && e.before)
    return e.before.assignee
      ? `Assign back to ${e.before.assignee.name || e.before.assignee.accountId}.`
      : "Remove the assignee.";
  if (e.kind === "comment") return "Delete the comment added by this request.";
  return null;
}
export const historyDetail = (e) =>
  e.status === "interrupted"
    ? "The write was interrupted. Check the issue before retrying."
    : e.error ||
      [
        e.before?.summary,
        list(e.verdict?.reasons)
          .map((r) => r.message)
          .join(" "),
      ]
        .filter(Boolean)
        .join(" · ");
const hiddenChange = "Change on an issue you cannot open";
export function ChangeLine({ entry: e, compact = false }) {
  const change =
    e.change || (e.hidden ? hiddenChange : "Request could not be prepared");
  return (
    <Inline space="space.100" alignBlock="center" shouldWrap>
      {!compact && (
        <Tooltip content={e.before?.summary || e.issueKey}>
          <Link href={"/browse/" + encodeURIComponent(e.issueKey)}>
            {e.issueKey}
          </Link>
        </Tooltip>
      )}
      <Box xcss={styles.grow}>
        <Tooltip content={change}>
          <Text weight="bold" maxLines={compact ? 2 : 1}>
            {change}
          </Text>
        </Tooltip>
      </Box>
      <Verdict decision={e.verdict?.decision} />
    </Inline>
  );
}
export function Outcome({ entry: e }) {
  const detail =
    {
      approved: "Approved and written",
      declined: "Declined. Nothing written.",
      refused: "Refused. Nothing written.",
      stale: "The issue changed. Nothing written.",
      interrupted: "The write was interrupted. Its result is unknown.",
    }[e.status] ||
    outcomes[e.status] ||
    e.status;
  return (
    <Stack space="space.025">
      <Tooltip content={detail}>
        <Text
          size="small"
          color={
            e.status === "interrupted" || e.status === "failed"
              ? "color.text.danger"
              : "color.text.subtle"
          }
        >
          {outcomes[e.status] || e.status}
        </Text>
      </Tooltip>
      {e.status === "interrupted" && (
        <Link href={"/browse/" + encodeURIComponent(e.issueKey)}>
          Check issue
        </Link>
      )}
    </Stack>
  );
}
export function UndoControl({ entry: e, busy, onUndo, withIcon = true }) {
  return e.canUndo ? (
    <Button
      appearance="subtle"
      spacing="compact"
      iconBefore={withIcon ? "undo" : undefined}
      isDisabled={busy || !reversal(e)}
      onClick={() => onUndo(e)}
    >
      Undo
    </Button>
  ) : null;
}
export function HistoryEntry({ entry: e, busy, onUndo, compact = false }) {
  const detail = historyDetail(e);
  if (compact) {
    const brief =
      e.status === "interrupted" || e.error || e.verdict?.decision === "deny"
        ? detail
        : e.before?.summary;
    return (
      <Box xcss={styles.row}>
        <Stack space="space.075">
          <ChangeLine entry={e} compact />
          {brief && (
            <Tooltip content={brief}>
              <Text size="small" color="color.text.subtle" maxLines={2}>
                {brief}
              </Text>
            </Tooltip>
          )}
          <Inline space="space.100" shouldWrap alignBlock="center">
            <Box xcss={styles.detail}>
              <Inline space="space.100" shouldWrap alignBlock="center">
                <People entry={e} />
                <Tooltip content={when(e.at)}>
                  <Text size="small" color="color.text.subtle">
                    {sourceName(e.source)} · {shortWhen(e.at)}
                  </Text>
                </Tooltip>
              </Inline>
            </Box>
            <Box xcss={styles.actions}>
              <Inline
                alignInline="end"
                space="space.075"
                shouldWrap
                alignBlock="center"
              >
                <Outcome entry={e} />
                <UndoControl entry={e} busy={busy} onUndo={onUndo} />
              </Inline>
            </Box>
          </Inline>
        </Stack>
      </Box>
    );
  }
  return (
    <Box xcss={styles.row}>
      <Inline
        space="space.150"
        spread="space-between"
        alignBlock="center"
        shouldWrap
      >
        <Box xcss={styles.detail}>
          <Stack space="space.050">
            <ChangeLine entry={e} compact={compact} />
            <Inline space="space.100" shouldWrap alignBlock="center">
              <Box xcss={styles.grow}>
                {detail && (
                  <Tooltip content={detail}>
                    <Text
                      size="small"
                      color="color.text.subtle"
                      maxLines={compact ? 2 : 1}
                    >
                      {detail}
                    </Text>
                  </Tooltip>
                )}
              </Box>
              <Tooltip content={when(e.at)}>
                <Text size="small" color="color.text.subtle">
                  {sourceName(e.source)} · {shortWhen(e.at)}
                </Text>
              </Tooltip>
            </Inline>
          </Stack>
        </Box>
        <People entry={e} />
        <Box xcss={styles.actions}>
          <Inline
            space="space.075"
            shouldWrap
            alignInline="end"
            alignBlock="center"
          >
            <Outcome entry={e} />
            <UndoControl entry={e} busy={busy} onUndo={onUndo} />
          </Inline>
        </Box>
      </Inline>
    </Box>
  );
}

export function UndoDialog({ entry, busy, act, onClose, notice }) {
  const [attempted, setAttempted] = useState(false);
  useEffect(() => {
    setAttempted(false);
  }, [entry?.id]);
  if (!entry) return null;
  return (
    <Modal
      width="small"
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <ModalHeader>
        <ModalTitle>Undo change on {entry.issueKey}?</ModalTitle>
      </ModalHeader>
      <ModalBody>
        <Stack space="space.150">
          <Text>Original change: {entry.change}</Text>
          <Text weight="bold">{reversal(entry)}</Text>
          <Text>
            Warden checks the current issue before applying this reversal. Other
            changes stay as they are.
          </Text>
          {attempted && notice?.ok === false && <Notice value={notice} />}
        </Stack>
      </ModalBody>
      <ModalFooter>
        <Button isDisabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button
          appearance="primary"
          isDisabled={busy}
          onClick={async () => {
            setAttempted(true);
            const result = await act(
              "undo",
              { id: entry.id },
              `${entry.issueKey}: change undone.`,
            );
            if (result) onClose();
          }}
        >
          {busy ? "Undoing…" : "Undo change"}
        </Button>
      </ModalFooter>
    </Modal>
  );
}

export function MandateMeaning({ mandate: m }) {
  const allowed = kinds
    .filter((k) => list(m.kinds).includes(k.value))
    .map((k) => k.label.toLowerCase());
  const never = [
    list(m.blockedLabels).length && "labels: " + m.blockedLabels.join(", "),
    list(m.protectedTypes).length &&
      "issue types: " + m.protectedTypes.join(", "),
  ].filter(Boolean);
  const ask = [
    ["holdLabels", "labels"],
    ["holdPriorities", "priorities"],
    ["holdStatuses", "statuses"],
    ["protectedGoals", "linked goals"],
  ]
    .filter(([key]) => list(m[key]).length)
    .map(([key, label]) => label + ": " + m[key].join(", "));
  return (
    <Stack space="space.075">
      <Text size="small">
        <Text weight="bold">May do: </Text>
        {list(m.projects).length
          ? (allowed.length ? allowed.join(", ") : "no actions") +
            " in " +
            m.projects.join(", ") +
            "."
          : "No projects allowed. Every write is refused."}
      </Text>
      <Text size="small">
        <Text weight="bold">Never: </Text>
        {never.length ? never.join("; ") + ". " : ""}Other projects and actions.
      </Text>
      <Text size="small">
        <Text weight="bold">Ask a person: </Text>
        {ask.length ? ask.join("; ") + ". " : ""}Runs above{" "}
        {m.holdAboveRun ?? 0} writes.
        {m.secondPerson ? " A different person must approve." : ""}
      </Text>
    </Stack>
  );
}
