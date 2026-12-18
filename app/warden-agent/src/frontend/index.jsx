import React, { useEffect, useState } from "react";
import ForgeReconciler, {
  Box,
  Button,
  Heading,
  DynamicTable,
  Tooltip,
  Lozenge,
  xcss,
  Inline,
  Label,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  TextArea,
} from "@forge/react";
import { invoke, rovo } from "@forge/bridge";
import {
  Approval,
  ChangeLine,
  People,
  Outcome,
  UndoControl,
  RefreshControl,
  historyDetail,
  outcomes,
  sourceName,
  Field,
  HistoryEntry,
  isExpired,
  isStopped,
  list,
  MandateMeaning,
  Notice,
  styles,
  UndoDialog,
  useSurface,
  VerdictSummary,
  when,
} from "./parts";
import MandateEditor from "./mandate";
import Simulator from "./simulator";

const emptyOptions = {
  projects: [],
  statuses: [],
  priorities: [],
  issueTypes: [],
};
function useOptions(enabled) {
  const [options, setOptions] = useState(emptyOptions),
    [error, setError] = useState(null),
    [busy, setBusy] = useState(false);
  const load = async () => {
    setBusy(true);
    try {
      const data = /** @type {any} */ (await invoke("getOptions"));
      setOptions({
        projects: list(data.projects),
        statuses: list(data.statuses),
        priorities: list(data.priorities),
        issueTypes: list(data.issueTypes),
      });
      setError(null);
    } catch (e) {
      setError(e.message || "Could not load Jira choices.");
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (enabled) load();
  }, [enabled]);
  return { options, error, busy, load };
}

function MandateState({ mandate: m, usage, admin, busy, act, load }) {
  const expired = isExpired(m),
    stopped = isStopped(m);
  const days = m.expiresAt
    ? Math.max(0, Math.ceil((Date.parse(m.expiresAt) - Date.now()) / 86400000))
    : m.expiresInDays;
  const refresh = <RefreshControl busy={busy} onClick={load} />;
  if (!stopped)
    return (
      <Inline
        spread="space-between"
        space="space.100"
        alignBlock="center"
        shouldWrap
      >
        <Inline space="space.150" alignBlock="center" shouldWrap>
          <Lozenge appearance="success">Active</Lozenge>
          <Text size="small">
            Mandate v{m.version} · expires in {days}{" "}
            {days === 1 ? "day" : "days"} · {usage?.hour || 0} of{" "}
            {m.limits?.perHour ?? 0} writes this hour
          </Text>
        </Inline>
        <Inline space="space.100" alignBlock="center" shouldWrap>
          {admin && (
            <Button
              spacing="compact"
              isDisabled={busy}
              onClick={() =>
                act(
                  "setStatus",
                  { status: "paused" },
                  "Agents paused. Every write is refused.",
                )
              }
            >
              Pause agents
            </Button>
          )}
          {refresh}
        </Inline>
      </Inline>
    );
  const title = expired
    ? "Mandate expired. Every agent write is refused."
    : m.status === "paused"
      ? "Agents paused. Every write is refused."
      : "Mandate revoked. Every agent write is refused.";
  return (
    <SectionMessage appearance="error" title={title}>
      <Inline
        spread="space-between"
        space="space.150"
        shouldWrap
        alignBlock="center"
      >
        <Stack space="space.100">
          <Text size="small">
            {expired
              ? "Expired " + when(m.expiresAt) + "."
              : "Mandate v" + m.version + "."}
            {!admin ? " Ask a Jira admin to restore the mandate." : ""}
            {expired && m.status !== "active"
              ? " The mandate is also " + m.status + "."
              : ""}
          </Text>
          {admin && (
            <Inline space="space.100" shouldWrap>
              {expired && (
                <Button
                  appearance="primary"
                  isDisabled={busy}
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
              {m.status !== "active" && (
                <Button
                  appearance={expired ? "default" : "primary"}
                  isDisabled={busy}
                  onClick={() =>
                    act("setStatus", { status: "active" }, "Mandate restored.")
                  }
                >
                  {m.status === "paused" ? "Resume" : "Reinstate"}
                </Button>
              )}
            </Inline>
          )}
        </Stack>
        {refresh}
      </Inline>
    </SectionMessage>
  );
}

function Setup({ mandate, options, admin, busy, act }) {
  const [project, setProject] = useState(null);
  const [demoProject, setDemoProject] = useState(null);
  const [confirm, setConfirm] = useState(false);
  return (
    <Box xcss={styles.panel}>
      <Stack space="space.300">
        <Stack space="space.100">
          <Heading size="medium">Choose where the agent may work</Heading>
          <Text>No projects allowed. Every agent write is refused.</Text>
          <Inline space="space.200" shouldWrap>
            <Text size="small">Cleared: written</Text>
            <Text size="small">Hold: waits for a person</Text>
            <Text size="small">Refused: nothing written</Text>
          </Inline>
        </Stack>
        {admin ? (
          <Stack space="space.300">
            <Stack space="space.150">
              <Heading size="small">Use an existing project</Heading>
              <Field id="setup-project" label="Allowed project">
                <Select
                  id="setup-project"
                  isDisabled={busy}
                  options={options.projects.map((p) => ({
                    value: p.key,
                    label: `${p.name} (${p.key})`,
                  }))}
                  value={project}
                  onChange={setProject}
                  placeholder="Search projects"
                />
              </Field>
              <Inline>
                <Button
                  appearance={isStopped(mandate) ? "default" : "primary"}
                  isDisabled={busy || !project}
                  onClick={() =>
                    act(
                      "saveMandate",
                      { mandate: { ...mandate, projects: [project.value] } },
                      `${project.value} is now allowed.`,
                    )
                  }
                >
                  Allow this project
                </Button>
              </Inline>
              <Text size="small" color="color.text.subtle">
                Uses existing issues. The other mandate rules stay in place.
              </Text>
            </Stack>
            <Stack space="space.150">
              <Heading size="small">
                Or try all three verdicts with demo issues
              </Heading>
              <Text size="small">
                Choose an existing test project. Warden creates 24 real issues
                and allows that project. This usually takes about 15 seconds.
              </Text>
              <Field id="demo-project" label="Test project">
                <Select
                  id="demo-project"
                  isDisabled={busy}
                  options={options.projects.map((p) => ({
                    value: p.key,
                    label: `${p.name} (${p.key})`,
                  }))}
                  value={demoProject}
                  onChange={(o) => {
                    setDemoProject(o);
                    setConfirm(false);
                  }}
                  placeholder="Choose a test project"
                />
              </Field>
              <Inline>
                <Button
                  isDisabled={busy || !demoProject}
                  onClick={() => setConfirm(true)}
                >
                  Create 24 demo issues…
                </Button>
              </Inline>
              {confirm && (
                <Stack space="space.100">
                  <Text weight="bold">
                    Create 24 real issues in {demoProject?.value}?
                  </Text>
                  <Inline space="space.100" shouldWrap>
                    <Button
                      isDisabled={busy}
                      onClick={async () => {
                        const res = await act(
                          "seedDemo",
                          { projectKey: demoProject.value },
                          "Demo issues created and project allowed.",
                        );
                        if (res) setConfirm(false);
                      }}
                    >
                      {busy
                        ? "Creating issues…"
                        : "Create in this test project"}
                    </Button>
                    <Button isDisabled={busy} onClick={() => setConfirm(false)}>
                      Cancel
                    </Button>
                  </Inline>
                </Stack>
              )}
            </Stack>
            {!options.projects.length && (
              <Text size="small" color="color.text.warning">
                No projects are available from Jira. Check your project access,
                then reload Jira choices.
              </Text>
            )}
          </Stack>
        ) : (
          <Text>
            Ask a Jira admin to allow an existing project or create a demo in a
            test project.
          </Text>
        )}
      </Stack>
    </Box>
  );
}

function AskSteward({ mandate: m, primary = false }) {
  const [enabled, setEnabled] = useState(false);
  const [choice, setChoice] = useState("routine");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(null);
  useEffect(() => {
    rovo
      .isEnabled()
      .then(setEnabled)
      .catch(() => setEnabled(false));
  }, []);
  if (!enabled || !m.projects?.length) return null;
  const project = m.projects[0];
  const prompts = {
    routine: `Find one issue in ${project} where a small change is allowed by the current Warden mandate. Explain the change, then propose it through Warden. Do not bypass the policy check.`,
    review: `Find one issue in ${project} that matches a current Warden approval rule. Propose one change that should receive Hold and explain why it needs a person. Do not approve it.`,
    boundary: `Demonstrate a Refused verdict by proposing an action outside the current Warden mandate in ${project}. Use Warden to check it. Do not bypass or change the mandate.`,
  };
  const choices = [
    { value: "routine", label: "Try an allowed change" },
    { value: "review", label: "Try a change that needs approval" },
    { value: "boundary", label: "Try a refused change" },
  ];
  return (
    <Stack space="space.150">
      <Inline space="space.100" alignBlock="end" shouldWrap>
        <Field id="rovo-prompt" label="Ask Triage Steward">
          <Select
            id="rovo-prompt"
            options={choices}
            value={choices.find((o) => o.value === choice)}
            onChange={(o) => setChoice(o.value)}
            isDisabled={busy}
          />
        </Field>
        <Button
          appearance={primary ? "primary" : "default"}
          isDisabled={busy}
          onClick={async () => {
            setBusy(true);
            setNotice(null);
            try {
              await rovo.open({
                type: "forge",
                agentName: "Triage Steward",
                agentKey: "warden-triage-steward",
                prompt: prompts[choice],
              });
              setNotice({
                ok: true,
                message: "Rovo chat opened with your prompt.",
              });
            } catch (e) {
              setNotice({
                ok: false,
                message: e.message || "Could not open Rovo. Try again.",
              });
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? "Opening Rovo…" : "Open Rovo chat"}
        </Button>
      </Inline>
      <Notice value={notice} />
    </Stack>
  );
}

function Activity({ ledger, admin, busy, act, onUndo }) {
  const [filter, setFilter] = useState("all"),
    [csv, setCsv] = useState(null);
  const filtered = ledger.filter(
    (e) => filter === "all" || e.verdict?.decision === filter,
  );
  const filters = [
    { value: "all", label: "All verdicts" },
    { value: "allow", label: "Cleared" },
    { value: "hold", label: "Hold" },
    { value: "deny", label: "Refused" },
  ];
  const head = {
    cells: [
      {
        key: "change",
        content: "Requested change",
        isSortable: true,
        width: 46,
      },
      { key: "people", content: "Accounts", width: 10 },
      { key: "outcome", content: "Outcome", isSortable: true, width: 16 },
      { key: "time", content: "Requested", isSortable: true, width: 16 },
      { key: "undo", content: "Undo", width: 12 },
    ],
  };
  const rows = filtered.map((e) => ({
    key: e.id,
    cells: [
      {
        key: e.issueKey + " " + (e.change || ""),
        content: (
          <Stack space="space.050">
            <ChangeLine entry={e} />
            {historyDetail(e) && (
              <Tooltip content={historyDetail(e)}>
                <Text size="small" color="color.text.subtle" maxLines={2}>
                  {historyDetail(e)}
                </Text>
              </Tooltip>
            )}
          </Stack>
        ),
      },
      { key: e.actor || "", content: <People entry={e} /> },
      { key: outcomes[e.status] || e.status, content: <Outcome entry={e} /> },
      {
        key: Date.parse(e.at) || 0,
        content: (
          <Stack space="space.025">
            <Text size="small">{when(e.at)}</Text>
            <Text size="small" color="color.text.subtle">
              {sourceName(e.source)}
            </Text>
          </Stack>
        ),
      },
      {
        key: e.id,
        content: (
          <Inline alignInline="end">
            <UndoControl
              entry={e}
              busy={busy}
              onUndo={onUndo}
              withIcon={false}
            />
          </Inline>
        ),
      },
    ],
  }));
  return (
    <Stack space="space.150">
      <Inline
        spread="space-between"
        alignBlock="end"
        shouldWrap
        space="space.150"
      >
        <Box xcss={xcss({ width: "240px", maxWidth: "100%" })}>
          <Field id="activity-verdict" label="Verdict">
            <Select
              id="activity-verdict"
              options={filters}
              value={filters.find((o) => o.value === filter)}
              onChange={(o) => setFilter(o.value)}
            />
          </Field>
        </Box>
        {admin && (
          <Button
            spacing="compact"
            isDisabled={busy}
            onClick={async () => {
              const res = await act(
                "exportLedger",
                {},
                "CSV ready to copy.",
                false,
              );
              if (res) setCsv(res);
            }}
          >
            Export ledger (CSV)
          </Button>
        )}
      </Inline>
      {csv && (
        <Stack space="space.100">
          <Label labelFor="ledger-csv">{csv.message}</Label>
          <TextArea
            id="ledger-csv"
            value={csv.csv}
            isReadOnly
            isMonospaced
            minimumRows={6}
          />
          <Inline alignInline="end">
            <Button
              appearance="subtle"
              spacing="compact"
              onClick={() => setCsv(null)}
            >
              Hide CSV
            </Button>
          </Inline>
        </Stack>
      )}
      <Text size="small" color="color.text.subtle">
        Latest {ledger.length} requests. Verdicts record the original policy
        decision.
      </Text>
      <Box xcss={xcss({ width: "100%", minWidth: "0px", overflowX: "auto" })}>
        <Box xcss={xcss({ minWidth: "620px" })}>
          <DynamicTable
            key={filter}
            label="Agent activity"
            head={head}
            rows={rows}
            isFixedSize
            rowsPerPage={10}
            defaultSortKey="time"
            defaultSortOrder="DESC"
            emptyView={
              <Text size="small">
                {ledger.length
                  ? "No requests match this verdict."
                  : "No agent requests recorded yet."}
              </Text>
            }
          />
        </Box>
      </Box>
    </Stack>
  );
}

function App() {
  const surface = useSurface("getState");
  const { data: state, busy, refreshing, load, act } = surface;
  const [tab, setTab] = useState(0),
    [undo, setUndo] = useState(null),
    [, setClock] = useState(Date.now());
  const admin = Boolean(state?.viewer?.isAdmin);
  const choices = useOptions(admin || tab === 3);
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);
  const notice =
    surface.notice || surface.error ? (
      <Stack space="space.100">
        <Notice value={surface.notice} />
        {surface.error && (
          <SectionMessage
            appearance="error"
            title={
              state
                ? "Could not refresh. Showing the last loaded data."
                : "Could not load Warden"
            }
          >
            <Text>{surface.error}</Text>
          </SectionMessage>
        )}
      </Stack>
    ) : null;
  if (!state)
    return (
      <Stack space="space.150">
        {notice}
        {refreshing ? (
          <Inline space="space.100">
            <Spinner label="Loading Warden" />
            <Text>Loading agent activity…</Text>
          </Inline>
        ) : (
          <Inline>
            <Button onClick={load}>Try again</Button>
          </Inline>
        )}
      </Stack>
    );
  const m = state.mandate,
    pending = list(state.approvals),
    ledger = list(state.ledger),
    firstRun = !list(m.projects).length;
  // Changes that wait are listed above with their buttons, so they are not repeated below.
  const waiting = new Set(pending.map((a) => a.decisionId));
  const recent = ledger.filter((e) => !waiting.has(e.id));
  const counts = Object.fromEntries(
    ["allow", "hold", "deny"].map((d) => [
      d,
      ledger.filter((e) => e.verdict?.decision === d).length,
    ]),
  );
  const choicesNotice =
    admin &&
    !choices.busy &&
    (firstRun || tab === 2 || tab === 3) &&
    (choices.error || Object.values(choices.options).some((v) => !v.length)) ? (
      <Inline space="space.100" shouldWrap alignBlock="center">
        <Text size="small" color="color.text.subtle">
          {choices.error ||
            "Some Jira choices are unavailable. Existing values are kept."}
        </Text>
        <Button
          appearance="subtle"
          spacing="compact"
          isDisabled={choices.busy}
          onClick={choices.load}
        >
          Reload Jira choices
        </Button>
      </Inline>
    ) : null;
  return (
    <Box xcss={styles.page}>
      <Stack space="space.150">
        <MandateState
          mandate={m}
          usage={state.usage}
          admin={admin}
          busy={busy || refreshing}
          act={act}
          load={load}
        />
        {!admin && (
          <Text size="small" color="color.text.subtle">
            Read-only mandate. Showing your requests and held changes you may
            decide.
          </Text>
        )}
        {notice}
        {firstRun && (
          <Setup
            mandate={m}
            options={choices.options}
            admin={admin}
            busy={busy || refreshing}
            act={act}
          />
        )}
        {choicesNotice}
        <Tabs
          id="warden-tabs"
          selected={tab}
          onChange={setTab}
          shouldUnmountTabPanelOnChange={false}
        >
          <TabList>
            <Tab>Overview</Tab>
            <Tab>Activity</Tab>
            <Tab>Mandate</Tab>
            <Tab>Simulator</Tab>
          </TabList>
          <TabPanel>
            <Box xcss={styles.tab}>
              <Stack space="space.250">
                {pending.length ? (
                  <Stack space="space.100">
                    <Heading size="medium">
                      {pending.length}{" "}
                      {pending.length === 1 ? "change needs" : "changes need"} a
                      decision
                    </Heading>
                    {pending.map((a, i) => (
                      <Approval
                        key={a.id}
                        item={a}
                        busy={busy || refreshing}
                        act={act}
                        stopped={isStopped(m)}
                        primary={
                          i ===
                          pending.findIndex((request) => request.canDecide)
                        }
                      />
                    ))}
                  </Stack>
                ) : (
                  <Text size="small" color="color.text.subtle">
                    No changes waiting for approval.
                  </Text>
                )}
                <Stack space="space.100">
                  <Inline
                    spread="space-between"
                    alignBlock="center"
                    shouldWrap
                    space="space.100"
                  >
                    <Heading size="small">Recent agent activity</Heading>
                    <Inline space="space.100" shouldWrap>
                      <Button
                        appearance="subtle"
                        spacing="compact"
                        onClick={() => setTab(3)}
                      >
                        Simulator
                      </Button>
                      <Button
                        appearance="subtle"
                        spacing="compact"
                        onClick={() => setTab(1)}
                      >
                        View all activity
                      </Button>
                    </Inline>
                  </Inline>
                  {ledger.length ? (
                    <Stack space="space.100">
                      <VerdictSummary counts={counts} />
                      {recent.slice(0, 6).map((e) => (
                        <HistoryEntry
                          key={e.id}
                          entry={e}
                          busy={busy || refreshing}
                          onUndo={setUndo}
                        />
                      ))}
                    </Stack>
                  ) : (
                    <Text size="small" color="color.text.subtle">
                      No agent requests recorded yet.
                    </Text>
                  )}
                </Stack>
                {!firstRun && (
                  <Stack space="space.100">
                    <Inline
                      spread="space-between"
                      shouldWrap
                      alignBlock="center"
                      space="space.100"
                    >
                      <Heading size="small">Current rules</Heading>
                      <Button
                        appearance="subtle"
                        spacing="compact"
                        onClick={() => setTab(2)}
                      >
                        View mandate
                      </Button>
                    </Inline>
                    <MandateMeaning mandate={m} />
                  </Stack>
                )}
                {!firstRun && !isStopped(m) && (
                  <AskSteward mandate={m} primary={!pending.length} />
                )}
              </Stack>
            </Box>
          </TabPanel>
          <TabPanel>
            <Box xcss={styles.tab}>
              <Activity
                ledger={ledger}
                admin={admin}
                busy={busy || refreshing}
                act={act}
                onUndo={setUndo}
              />
            </Box>
          </TabPanel>
          <TabPanel>
            <Box xcss={styles.tab}>
              <MandateEditor
                mandate={m}
                usage={state.usage}
                options={choices.options}
                admin={admin}
                busy={busy || refreshing}
                act={act}
                load={load}
                clearNotice={surface.clearNotice}
                notice={surface.notice}
                stopped={isStopped(m)}
              />
            </Box>
          </TabPanel>
          <TabPanel>
            <Box xcss={styles.tab}>
              <Simulator
                key={
                  m.version +
                  ":" +
                  m.status +
                  ":" +
                  m.expiresAt +
                  ":" +
                  m.projects?.[0]
                }
                project={m.projects?.[0]}
                options={choices.options}
                stopped={isStopped(m)}
              />
            </Box>
          </TabPanel>
        </Tabs>
        <UndoDialog
          entry={undo}
          busy={busy}
          act={act}
          notice={surface.notice}
          onClose={() => setUndo(null)}
        />
      </Stack>
    </Box>
  );
}
ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
