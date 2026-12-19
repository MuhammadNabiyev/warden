import React, { useEffect, useState } from "react";
import {
  Box,
  Button,
  DatePicker,
  Heading,
  Inline,
  Select,
  Stack,
  Tag,
  TagGroup,
  SectionMessage,
  Text,
  Textfield,
  Toggle,
} from "@forge/react";
import { invoke } from "@forge/bridge";
import { Field, kinds, list, MandateMeaning, styles, when } from "./parts";

export function Picker({
  id,
  label,
  values,
  options,
  onChange,
  disabled,
  hint,
}) {
  const merged = [
    ...new Map(
      [...list(values), ...list(options)].map((value) => {
        const option =
          typeof value === "string" ? { value, label: value } : value;
        return [option.value, option];
      }),
    ).values(),
  ];
  return (
    <Field id={id} label={label} hint={hint} inline>
      <Select
        id={id}
        isMulti
        isSearchable
        isDisabled={disabled}
        options={merged}
        value={list(values).map(
          (v) => merged.find((o) => o.value === v) || { value: v, label: v },
        )}
        onChange={(v) => onChange(list(v).map((o) => o.value))}
        placeholder="None selected"
      />
    </Field>
  );
}

// Forge Select has no creatable variant. Keep creation explicit and each stored value removable.
function Words({ id, label, values, onChange, disabled, hint, example }) {
  const [word, setWord] = useState("");
  const add = () => {
    const next = word.trim();
    if (next && !values.includes(next)) onChange([...values, next]);
    setWord("");
  };
  return (
    <Field id={id} label={label} hint={hint} inline>
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Box xcss={styles.grow}>
            <Textfield
              id={id}
              value={word}
              isDisabled={disabled}
              onChange={(e) => setWord(e.target.value)}
              placeholder={example}
            />
          </Box>
          <Button isDisabled={disabled || !word.trim()} onClick={add}>
            Add
          </Button>
        </Inline>
        {values.length > 0 && (
          <TagGroup>
            {values.map((v) => (
              <Tag
                key={v}
                text={v}
                isRemovable={!disabled}
                removeButtonLabel={`Remove ${v}`}
                onAfterRemoveAction={() =>
                  onChange(values.filter((x) => x !== v))
                }
              />
            ))}
          </TagGroup>
        )}
        {word.trim() && (
          <Text size="small" color="color.text.warning">
            Select Add to include this value before saving.
          </Text>
        )}
      </Stack>
    </Field>
  );
}

function Section({ title, children, description = "" }) {
  return (
    <Box xcss={styles.row}>
      <Stack space="space.200">
        <Heading size="small">{title}</Heading>
        {description && (
          <Text size="small" color="color.text.subtle">
            {description}
          </Text>
        )}
        {children}
      </Stack>
    </Box>
  );
}

const copyMandate = (mandate) => ({
  ...mandate,
  limits: { ...mandate.limits },
});
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export default function MandateEditor({
  mandate,
  usage,
  options,
  admin,
  busy,
  act,
  load,
  clearNotice,
  notice,
  stopped,
}) {
  const [form, setForm] = useState(() => ({
    base: copyMandate(mandate),
    draft: copyMandate(mandate),
  }));
  const [graphKey, setGraphKey] = useState(""),
    [graph, setGraph] = useState(null),
    [checking, setChecking] = useState(false),
    [saving, setSaving] = useState(false),
    [saveFailed, setSaveFailed] = useState(false),
    [failureMessage, setFailureMessage] = useState(""),
    [waitingLatest, setWaitingLatest] = useState(false),
    [savedMessage, setSavedMessage] = useState(null);
  // Clean forms follow server changes. Dirty forms keep both their draft and loaded version.
  useEffect(() => {
    if (saveFailed && notice?.ok === false && notice.action === "saveMandate")
      setFailureMessage(notice.message);
  }, [saveFailed, notice]);
  useEffect(() => {
    setForm((current) =>
      same(current.base, current.draft)
        ? { base: copyMandate(mandate), draft: copyMandate(mandate) }
        : current,
    );
  }, [mandate]);
  const { base, draft } = form;
  const dirty = !same(base, draft),
    remoteChanged = !same(base, mandate),
    disabled = busy || saving || waitingLatest;
  const set = (key, value) => {
    setSavedMessage(null);
    setForm((current) => ({
      ...current,
      draft: { ...current.draft, [key]: value },
    }));
  };
  const numbers = [
    draft.holdAboveRun,
    draft.maxPending,
    draft.limits?.perRun,
    draft.limits?.perHour,
    draft.limits?.perDay,
  ];
  const valid =
    numbers.every(
      (v) =>
        v !== "" && v != null && Number.isInteger(Number(v)) && Number(v) >= 0,
    ) &&
    Boolean(draft.expiresAt && Number.isFinite(Date.parse(draft.expiresAt)));
  const loadLatest = async () => {
    setSaving(true);
    clearNotice();
    try {
      const latest = await load();
      if (latest?.mandate) {
        setForm({
          base: copyMandate(latest.mandate),
          draft: copyMandate(latest.mandate),
        });
        setSaveFailed(false);
        setFailureMessage("");
        setWaitingLatest(false);
        setSavedMessage("Latest mandate loaded.");
      }
    } finally {
      setSaving(false);
    }
  };
  const save = async () => {
    setSaving(true);
    setSavedMessage(null);
    const next = {
      ...draft,
      version: base.version,
      holdAboveRun: Number(draft.holdAboveRun),
      maxPending: Number(draft.maxPending),
      limits: Object.fromEntries(
        Object.entries(draft.limits).map(([k, v]) => [k, Number(v)]),
      ),
    };
    try {
      const result = await act(
        "saveMandate",
        { mandate: next },
        "Mandate saved.",
        false,
      );
      if (!result) {
        setSaveFailed(true);
        return;
      }
      setSaveFailed(false);
      if (result.mandate)
        setForm({
          base: copyMandate(result.mandate),
          draft: copyMandate(result.mandate),
        });
      const latest = await load();
      const saved = latest?.mandate || result.mandate;
      if (saved) {
        setForm({ base: copyMandate(saved), draft: copyMandate(saved) });
        setWaitingLatest(false);
        setSavedMessage("Mandate saved.");
      } else {
        setWaitingLatest(true);
        setSavedMessage("Saved. Load the latest version before editing again.");
      }
    } finally {
      setSaving(false);
    }
  };
  const multi = (key, label, opts, hint) => (
    <Picker
      id={"mandate-" + key}
      label={label}
      values={list(draft[key])}
      options={opts}
      onChange={(value) => set(key, value)}
      disabled={disabled}
      hint={hint}
    />
  );
  const words = (key, label, hint) => (
    <Words
      id={"mandate-" + key}
      example={key === "protectedGoals" ? "Name of one goal" : "One label"}
      label={label}
      values={list(draft[key])}
      onChange={(value) => set(key, value)}
      disabled={disabled}
      hint={hint}
    />
  );
  const numeric = (key, label, limit = false) => (
    <Field id={"mandate-" + key} label={label} inline>
      <Textfield
        id={"mandate-" + key}
        type="number"
        min={0}
        value={String((limit ? draft.limits[key] : draft[key]) ?? "")}
        isDisabled={disabled}
        onChange={(e) =>
          limit
            ? set("limits", { ...draft.limits, [key]: e.target.value })
            : set(key, e.target.value)
        }
      />
    </Field>
  );
  if (!admin)
    return (
      <Stack space="space.150">
        <MandateMeaning mandate={mandate} />
        <Text size="small" color="color.text.subtle">
          Limits: {mandate.limits?.perRun ?? 0} per run,{" "}
          {mandate.limits?.perHour ?? 0} per hour, {mandate.limits?.perDay ?? 0}{" "}
          per day. Up to {mandate.maxPending ?? 0} waiting changes. Expires{" "}
          {when(mandate.expiresAt)}.
        </Text>
      </Stack>
    );
  return (
    <Stack space="space.200">
      <Text size="small" color="color.text.subtle">
        Editing v{base.version} · updated {when(base.updatedAt)}
        {dirty ? " · unsaved changes" : ""}
      </Text>
      <Section title="May do">
        <Inline space="space.200" shouldWrap>
          {multi(
            "projects",
            "Allowed projects",
            options.projects.map((p) => ({
              value: p.key,
              label: p.name + " (" + p.key + ")",
            })),
          )}
          {multi("kinds", "Allowed actions", kinds)}
        </Inline>
        <Text size="small" color="color.text.subtle">
          Other projects and actions are refused.
        </Text>
      </Section>
      <Section title="Never">
        <Inline space="space.200" shouldWrap>
          {words("blockedLabels", "Blocked labels")}
          {multi("protectedTypes", "Protected issue types", options.issueTypes)}
        </Inline>
      </Section>
      <Section title="Ask a person first">
        <Inline space="space.200" shouldWrap>
          {words("holdLabels", "Sensitive labels")}
          {multi("holdPriorities", "Sensitive priorities", options.priorities)}
        </Inline>
        <Inline space="space.200" shouldWrap>
          {multi(
            "holdStatuses",
            "Destination statuses",
            options.statuses,
            "Done includes all statuses in Jira’s Done category.",
          )}
          {words(
            "protectedGoals",
            "Protected goal names",
            "Linked issues need approval. If the graph is unavailable, the change waits.",
          )}
        </Inline>
        <Inline space="space.200" shouldWrap>
          {numeric("holdAboveRun", "Ask above this many writes per run")}
          {numeric("maxPending", "Maximum waiting changes")}
        </Inline>
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Toggle
            id="second-person"
            label="Require a different approver"
            isChecked={Boolean(draft.secondPerson)}
            isDisabled={disabled}
            onChange={() => set("secondPerson", !draft.secondPerson)}
          />
          <Text size="small">
            Require a different approver from the requester
          </Text>
        </Inline>
      </Section>
      <Section title="Limits">
        <Inline space="space.200" shouldWrap>
          {numeric("perRun", "Writes per run", true)}
          {numeric("perHour", "Writes per hour", true)}
          {numeric("perDay", "Writes per 24 hours", true)}
        </Inline>
        <Field
          id="expiry"
          label="Expiry date"
          hint="Expires at 23:59 UTC on this date."
        >
          <DatePicker
            id="expiry"
            dateFormat="D MMM YYYY"
            value={String(draft.expiresAt || "").slice(0, 10)}
            onChange={(value) =>
              set("expiresAt", value ? value + "T23:59:00Z" : "")
            }
            isDisabled={disabled}
          />
        </Field>
        <Text size="small" color="color.text.subtle">
          Used: {usage?.hour || 0} of {mandate.limits?.perHour ?? 0} this hour;{" "}
          {usage?.day || 0} of {mandate.limits?.perDay ?? 0} in 24 hours.
        </Text>
      </Section>
      <Box xcss={styles.panel}>
        <Stack space="space.150">
          <Heading size="small">
            {dirty ? "Unsaved mandate changes" : "Saved mandate"}
          </Heading>
          <MandateMeaning mandate={draft} />
          {(saveFailed || remoteChanged || waitingLatest) && (
            <SectionMessage
              appearance="warning"
              title={
                saveFailed
                  ? "Could not save this draft"
                  : "The saved mandate has changed"
              }
            >
              <Text>
                {saveFailed
                  ? failureMessage ||
                    (notice?.ok === false
                      ? notice.message
                      : "The server did not accept these rules.")
                  : waitingLatest
                    ? "Load the latest version before editing again."
                    : "Your draft is kept on screen with the version it was loaded from."}
              </Text>
              <Text>Loading the latest version replaces this draft.</Text>
            </SectionMessage>
          )}
          {savedMessage && <Text size="small">{savedMessage}</Text>}
          {!valid && (
            <Text size="small" color="color.text.danger">
              Use a valid expiry date and whole numbers of zero or more.
            </Text>
          )}
          <Inline space="space.100" shouldWrap>
            <Button
              appearance={stopped ? "default" : "primary"}
              isDisabled={
                disabled || !dirty || !valid || remoteChanged || saveFailed
              }
              onClick={save}
            >
              {saving ? "Saving…" : "Save mandate"}
            </Button>
            {saveFailed || remoteChanged || waitingLatest ? (
              <Button isDisabled={busy || saving} onClick={loadLatest}>
                Load the latest version
              </Button>
            ) : (
              <Button
                isDisabled={disabled || !dirty}
                onClick={() => {
                  setForm({ base, draft: copyMandate(base) });
                  setSavedMessage(null);
                }}
              >
                Discard changes
              </Button>
            )}
          </Inline>
        </Stack>
      </Box>
      <Section title="Check linked goals">
        <Inline space="space.100" shouldWrap alignBlock="end">
          <Field id="graph-key" label="Issue key">
            <Textfield
              id="graph-key"
              value={graphKey}
              isDisabled={busy}
              placeholder={(mandate.projects?.[0] || "PROJECT") + "-1"}
              onChange={(e) => setGraphKey(e.target.value)}
            />
          </Field>
          <Button
            isDisabled={busy || checking || !graphKey.trim()}
            onClick={async () => {
              setChecking(true);
              setGraph(null);
              try {
                const res = /** @type {any} */ (
                  await invoke("checkGraph", { issueKey: graphKey.trim() })
                );
                setGraph(res?.message);
              } catch (e) {
                setGraph(e.message || "Could not check the goals. Try again.");
              } finally {
                setChecking(false);
              }
            }}
          >
            {checking ? "Checking…" : "Check linked goals"}
          </Button>
        </Inline>
        {graph && <Text size="small">{graph}</Text>}
      </Section>
      {mandate.status !== "revoked" && (
        <Inline
          spread="space-between"
          space="space.100"
          shouldWrap
          alignBlock="center"
        >
          <Text size="small" color="color.text.subtle">
            Revoking the mandate refuses every agent write.
          </Text>
          <Button
            appearance="danger"
            isDisabled={busy}
            onClick={() =>
              act("setStatus", { status: "revoked" }, "Mandate revoked.")
            }
          >
            Revoke mandate
          </Button>
        </Inline>
      )}
    </Stack>
  );
}
