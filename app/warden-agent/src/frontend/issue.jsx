import React, { useEffect, useState } from "react";
import ForgeReconciler, {
  Box,
  Button,
  Heading,
  Inline,
  SectionMessage,
  Spinner,
  Stack,
  Text,
} from "@forge/react";
import { view } from "@forge/bridge";
import {
  Approval,
  HistoryEntry,
  isStopped,
  kinds,
  list,
  Notice,
  reasonText,
  Reasons,
  RefreshControl,
  styles,
  UndoDialog,
  useSurface,
} from "./parts";

function IssuePanel() {
  const { data, error, notice, busy, refreshing, written, load, act } =
    useSurface("getIssue");
  const [undo, setUndo] = useState(null),
    [showAll, setShowAll] = useState(false);
  // Jira redraws its own fields on refresh and closes this panel with them, so
  // the confirmation gets a moment first, and an open dialog is never cut off.
  useEffect(() => {
    if (!written || busy || undo) return;
    const timer = setTimeout(() => view.refresh().catch(() => {}), 5000);
    return () => clearTimeout(timer);
  }, [written, busy, undo]);
  const feedback =
    notice || error ? (
      <Stack space="space.100">
        <Notice value={notice} />
        {error && (
          <SectionMessage appearance="error">
            <Text>
              {data ? "Could not refresh. Showing the last loaded data. " : ""}
              {error}
            </Text>
          </SectionMessage>
        )}
      </Stack>
    ) : null;
  if (!data)
    return (
      <Stack space="space.150">
        {feedback}
        {refreshing ? (
          <Spinner label="Loading agent standing" />
        ) : (
          <Button onClick={load}>Try again</Button>
        )}
      </Stack>
    );
  const stopped = isStopped(data.mandate),
    decision = stopped || !data.inScope ? "deny" : data.standing?.decision;
  const pending = list(data.pending);
  const history = list(data.history).filter(
    (e) =>
      e.status !== "pending" ||
      !pending.some(
        (a) =>
          [a.id, a.decisionId].includes(e.id) ||
          (a.issueKey === e.issueKey &&
            a.kind === e.kind &&
            a.change === e.change),
      ),
  );
  const title =
    decision === "allow"
      ? "Agents may change this issue"
      : decision === "hold"
        ? "Agent changes need a person"
        : "Agents may not change this issue";
  return (
    <Box xcss={styles.page}>
      <Stack space="space.150">
        <Stack space="space.075">
          <Inline
            spread="space-between"
            space="space.100"
            alignBlock="center"
            shouldWrap
          >
            <Box xcss={styles.grow}>
              <Text weight="bold">{title}</Text>
            </Box>
            <RefreshControl
              busy={busy || refreshing}
              onClick={load}
              label="Refresh this issue’s agent activity"
            />
          </Inline>
          {stopped ? (
            <Text size="small">
              {data.mandate.expired
                ? "The mandate expired."
                : "The mandate is " + data.mandate.status + "."}{" "}
              Every write is refused.
              {!data.viewer?.isAdmin ? " Ask a Jira admin to restore it." : ""}
            </Text>
          ) : !data.inScope ? (
            <Text size="small">This project is outside the mandate.</Text>
          ) : list(data.standing?.reasons).length ? (
            <Reasons reasons={data.standing.reasons} decision={decision} />
          ) : (
            <Text size="small" color="color.text.subtle">
              Allowed actions:{" "}
              {kinds
                .filter((k) => list(data.mandate.kinds).includes(k.value))
                .map((k) => k.label.toLowerCase())
                .join(", ") || "none"}
              .
            </Text>
          )}
          {stopped && data.viewer?.isAdmin && (
            <Inline space="space.100" shouldWrap>
              {data.mandate.expired && (
                <Button
                  appearance="primary"
                  isDisabled={busy || refreshing}
                  onClick={() =>
                    act(
                      "renewMandate",
                      { days: 30 },
                      "Mandate renewed for 30 days.",
                    )
                  }
                >
                  Renew for 30 days
                </Button>
              )}
              {data.mandate.status !== "active" && (
                <Button
                  appearance={data.mandate.expired ? "default" : "primary"}
                  isDisabled={busy || refreshing}
                  onClick={() =>
                    act("setStatus", { status: "active" }, "Mandate restored.")
                  }
                >
                  {data.mandate.status === "paused" ? "Resume" : "Reinstate"}
                </Button>
              )}
            </Inline>
          )}
        </Stack>
        {!data.viewer?.isAdmin && (
          <Text size="small" color="color.text.subtle">
            Read-only mandate. Actions appear where you have permission.
          </Text>
        )}
        {feedback}
        {pending.length > 0 && (
          <Stack space="space.075">
            <Heading size="small">
              Waiting for approval ({pending.length})
            </Heading>
            {pending.map((a, i) => (
              <Approval
                key={a.id}
                item={a}
                compact
                hideReasons={
                  list(a.reasons).length > 0 &&
                  reasonText(a.reasons, "hold") ===
                    reasonText(data.standing?.reasons, decision)
                }
                busy={busy || refreshing}
                act={act}
                stopped={stopped}
                primary={
                  i === pending.findIndex((request) => request.canDecide)
                }
              />
            ))}
          </Stack>
        )}
        <Stack space="space.075">
          <Heading size="small">Agent history</Heading>
          {history.length ? (
            (showAll ? history : history.slice(0, 3)).map((e) => (
              <HistoryEntry
                key={e.id}
                entry={e}
                compact
                busy={busy || refreshing}
                onUndo={setUndo}
              />
            ))
          ) : (
            <Text size="small" color="color.text.subtle">
              No completed agent changes.
            </Text>
          )}
          {history.length > 3 && (
            <Inline alignInline="end">
              <Button
                appearance="subtle"
                spacing="compact"
                onClick={() => setShowAll(!showAll)}
              >
                {showAll ? "Show recent 3" : "Show all " + history.length}
              </Button>
            </Inline>
          )}
        </Stack>
        <UndoDialog
          entry={undo}
          busy={busy}
          act={act}
          notice={notice}
          onClose={() => setUndo(null)}
        />
      </Stack>
    </Box>
  );
}
ForgeReconciler.render(
  <React.StrictMode>
    <IssuePanel />
  </React.StrictMode>,
);
