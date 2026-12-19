import React, { useEffect, useState } from "react";
import {
  Box,
  Button,
  Heading,
  Image,
  Inline,
  Link,
  Select,
  Spinner,
  Stack,
  Text,
  xcss,
} from "@forge/react";
import { invoke, rovo } from "@forge/bridge";
import { Field, Notice, list } from "./parts";
import { flowAlt, flowImage } from "./flow";

const layout = {
  illustration: xcss({ width: "100%", maxWidth: "680px", minWidth: 0 }),
  choice: xcss({ width: 0, minWidth: "240px", flexGrow: 1 }),
};

export function Setup({ mandate, options, busy, act, onDone }) {
  const [project, setProject] = useState(null);
  const [demoProject, setDemoProject] = useState(null);
  const [confirm, setConfirm] = useState(false);
  const [saving, setSaving] = useState(false);
  const disabled = busy || saving;
  const projects = options.projects.map((p) => ({
    value: p.key,
    label: `${p.name} (${p.key})`,
  }));
  const start = async (demo) => {
    if (disabled) return;
    setSaving(true);
    const key = (demo ? demoProject : project)?.value;
    try {
      const result = await act(
        demo ? "seedDemo" : "saveMandate",
        demo
          ? { projectKey: key }
          : { mandate: { ...mandate, projects: [key] } },
        demo ? `24 demo issues created in ${key}.` : `${key} is now allowed.`,
      );
      if (result) onDone(key);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Stack space="space.300">
      <Stack space="space.100">
        <Heading size="large">Rules between agents and Jira</Heading>
        <Text>
          The same request can end three ways. Your rules decide, not the
          wording of the prompt.
        </Text>
      </Stack>
      <Box xcss={layout.illustration}>
        <Image src={flowImage} alt={flowAlt} width="100%" />
      </Box>
      <Inline
        space="space.400"
        rowSpace="space.300"
        shouldWrap
        alignBlock="start"
      >
        <Box xcss={layout.choice}>
          <Stack space="space.150">
            <Stack space="space.050">
              <Heading size="small">Try it with demo issues</Heading>
              <Text size="small">
                For a test site. Creates 24 real issues in your chosen project.
              </Text>
            </Stack>
            <Field id="demo-project" label="Test project">
              <Select
                id="demo-project"
                options={projects}
                value={demoProject}
                isDisabled={disabled}
                onChange={(o) => {
                  setDemoProject(o);
                  setConfirm(false);
                }}
                placeholder="Choose a test project"
              />
            </Field>
            {confirm ? (
              <Stack space="space.100">
                <Text size="small" weight="bold">
                  Create 24 real issues in {demoProject?.value} and allow agent
                  changes there?
                </Text>
                <Inline space="space.100" shouldWrap>
                  <Button
                    appearance="primary"
                    isDisabled={disabled}
                    onClick={() => start(true)}
                  >
                    {saving ? "Creating issues…" : "Create 24 demo issues"}
                  </Button>
                  <Button
                    isDisabled={disabled}
                    onClick={() => setConfirm(false)}
                  >
                    Cancel
                  </Button>
                </Inline>
                <Text size="small" color="color.text.subtle">
                  Usually takes about 15 seconds.
                </Text>
              </Stack>
            ) : (
              <Inline>
                <Button
                  appearance="primary"
                  isDisabled={disabled || !demoProject}
                  onClick={() => setConfirm(true)}
                >
                  Create demo issues…
                </Button>
              </Inline>
            )}
          </Stack>
        </Box>
        <Box xcss={layout.choice}>
          <Stack space="space.150">
            <Stack space="space.050">
              <Heading size="small">Use an existing project</Heading>
              <Text size="small">
                Allow agent changes to existing issues under the current rules.
              </Text>
            </Stack>
            <Field id="setup-project" label="Project">
              <Select
                id="setup-project"
                options={projects}
                value={project}
                onChange={setProject}
                isDisabled={disabled}
                placeholder="Choose a project"
              />
            </Field>
            <Inline>
              <Button
                isDisabled={disabled || !project}
                onClick={() => start(false)}
              >
                {saving && !confirm
                  ? "Allowing project…"
                  : "Allow this project"}
              </Button>
            </Inline>
          </Stack>
        </Box>
      </Inline>
    </Stack>
  );
}

// simulate is read-only. Discover an actual issue rather than assuming that a
// newly installed project's issue numbers match those in the illustration.
export function SetupNext({ project, stopped, primary = true, onSimulate }) {
  // null until Jira answers, so neither version of this block flashes.
  const [enabled, setEnabled] = useState(null);
  const [issue, setIssue] = useState(null);
  const [loading, setLoading] = useState(true);
  const [lookupError, setLookupError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [opening, setOpening] = useState(false);
  const [notice, setNotice] = useState(null);
  const jql = `project = "${project.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}" ORDER BY created ASC`;
  useEffect(() => {
    rovo
      .isEnabled()
      .then(setEnabled)
      .catch(() => setEnabled(false));
  }, []);
  useEffect(() => {
    let current = true;
    setLoading(true);
    setLookupError("");
    invoke("simulate", {
      jql,
      kind: "transition",
      toStatus: "In Progress",
      max: 40,
    })
      .then((result) => {
        const data = /** @type {any} */ (result);
        if (data?.error) throw new Error(String(data.error));
        if (!Array.isArray(data?.rows))
          throw new Error("Could not find an example issue.");
        if (current)
          setIssue(
            data.rows.find((r) => r.decision === "allow") ||
              data.rows[0] ||
              null,
          );
      })
      .catch((error) => {
        if (current)
          setLookupError(error.message || "Could not find an example issue.");
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [jql, attempt]);
  if (enabled === false)
    return (
      <Stack space="space.150">
        <Heading size="medium">See what Warden would decide</Heading>
        <Text>
          Rovo is not available on this site, so the agent cannot run here. The
          simulator gives the same verdicts for your issues in {project}, and
          writes nothing.
        </Text>
        <Inline space="space.150" shouldWrap alignBlock="center">
          <Button
            appearance={primary ? "primary" : "default"}
            onClick={onSimulate}
          >
            Open the simulator
          </Button>
        </Inline>
      </Stack>
    );
  const prompt = issue
    ? `Propose moving ${issue.issueKey} to In Progress through Warden. Explain the verdict and the rule behind it. Leave any held change for a person to decide.`
    : `Find one issue in ${project} where a small change is allowed by the current Warden mandate. Explain the change, then propose it through Warden. Do not bypass the policy check.`;
  return (
    <Stack space="space.150">
      <Heading size="medium">Try your first proposal</Heading>
      {loading ? (
        <Inline space="space.100" alignBlock="center">
          <Spinner size="small" label="Finding an example issue" />
          <Text size="small">Finding an issue in {project}…</Text>
        </Inline>
      ) : issue ? (
        <Text>
          <Link href={`/browse/${issue.issueKey}`}>{issue.issueKey}</Link>
          {issue.summary ? `: ${issue.summary}` : ""}
        </Text>
      ) : (
        <Text size="small">
          {lookupError ||
            `No issues found in ${project}. Create an issue to try an agent proposal.`}
        </Text>
      )}
      <Inline space="space.150" shouldWrap alignBlock="center">
        {enabled && !stopped && (
          <Button
            appearance={primary ? "primary" : "default"}
            isDisabled={opening || loading}
            onClick={async () => {
              setOpening(true);
              setNotice(null);
              try {
                await rovo.open({
                  type: "forge",
                  agentName: "Triage Steward",
                  agentKey: "warden-triage-steward",
                  prompt,
                });
                setNotice({
                  ok: true,
                  message: "Rovo chat opened with your first proposal.",
                });
              } catch (error) {
                setNotice({
                  ok: false,
                  message: error.message || "Could not open Rovo. Try again.",
                });
              } finally {
                setOpening(false);
              }
            }}
          >
            {opening ? "Opening Rovo…" : "Ask Triage Steward"}
          </Button>
        )}
        {issue ? (
          <Link href={`/browse/${issue.issueKey}`}>Open issue</Link>
        ) : (
          !loading && (
            <Link
              href={`/issues/?jql=${encodeURIComponent(`project = "${project}"`)}`}
            >
              Open project issues
            </Link>
          )
        )}
        {lookupError && (
          <Button
            appearance="subtle"
            spacing="compact"
            isDisabled={loading}
            onClick={() => setAttempt((n) => n + 1)}
          >
            Find an issue again
          </Button>
        )}
      </Inline>
      <Notice value={notice} />
    </Stack>
  );
}
