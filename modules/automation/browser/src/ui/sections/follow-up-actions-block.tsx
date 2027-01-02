/**
 * The "Follow-up actions" row of the online evaluation editor, lent to monitor: the evaluation's
 * triggers drawn as ticks with settings, saved as one set after the evaluation saves.
 * Spec: modules/monitor/specs/online-evaluation-editor-follow-up-actions.feature
 */
import type { FollowUpActionDraft } from "@langwatch/automation-contract";
import { Link } from "@langwatch/browser-host/link";
import { Checkbox } from "@langwatch/design-system/checkbox";
import {
  Alert,
  Box,
  Button,
  HStack,
  Input,
  Skeleton,
  Text,
} from "@langwatch/design-system/primitives";
import type { OnlineEvaluationFollowUpActionsProps } from "@langwatch/monitor-client";
import { useEffect, useId, useRef, useState, type Dispatch, type SetStateAction } from "react";

import { api } from "../../behavior/automation-api.ts";
import {
  heldFollowUpDraft,
  holdFollowUpDraft,
  releaseFollowUpDraft,
  useFollowUpActions,
  useFollowUpDestinations,
  useFollowUpParticipants,
  useFollowUpPrivacy,
  useSaveFollowUpActions,
} from "../../behavior/use-follow-up-actions.ts";
import {
  matchedResultFieldsOf,
  startingResultMapping,
  restrictedColumnsOf,
} from "../../features/authoring/model/dataset-mapping.ts";
import { AddParticipants } from "../../features/authoring/ui/sections/add-participants.tsx";
import { DatasetMappingEditor } from "../../features/authoring/ui/sections/dataset-mapping-editor.tsx";
import { useAutomationHost } from "../../model/automation-host.ts";
import {
  actionWords,
  buildTestFireInput,
  deliverySummary,
  type DeliveryDraft,
  type SlackDestination,
} from "../../model/delivery-draft.ts";
import {
  fitFailLine,
  fitFollowUpLevel,
  hasActionOnFail,
  buildFollowUpActions,
  deriveFollowUpIssues,
  seenFollowUpIds,
  hasFollowUpIssues,
  keptMappingOf,
  parseFollowUpBlock,
  tickedAlertDelivery,
  withLiveFollowUps,
  withoutScoreLine,
  withShownEdit,
  withStartingScoreLine,
  type FollowUpBlockState,
  type FollowUpDatasetRef,
  type FollowUpIssues,
  type FollowUpUndrawn,
  type StoredFollowUp,
} from "../../model/follow-up-block.ts";
import { startingScoreLineOf } from "../../model/follow-up-statement.ts";
import {
  describeTriggerCondition,
  followUpWhenWords,
} from "../../model/trigger-condition-words.ts";
import { DeliveryFields } from "../blocks/delivery-fields.tsx";
import {
  FailLineField,
  FollowUpActionChip,
  FollowUpIssueLine,
  FollowUpSettings,
  FollowUpWhenFields,
} from "../blocks/follow-up-controls.tsx";

type Kind = "alert" | "dataset" | "label" | "annotation";

const LABELS: Readonly<Record<Kind, string>> = {
  alert: "Send alert",
  dataset: "Add to dataset",
  label: "Add a label",
  annotation: "Add to annotation queue",
};

const KINDS: readonly Kind[] = ["alert", "dataset", "label", "annotation"];

function issueIdOf(kind: Kind): string {
  return `follow-up-${kind}-issue`;
}

/** The editor blocks its save on a missing destination; this guards a save that slips past. */
class FollowUpIssue extends Error {}

function UndrawnRow({ trigger, href }: { trigger: FollowUpUndrawn; href: string }) {
  return (
    <HStack flexBasis="100%" gap={2} data-testid="follow-up-undrawn">
      <Text textStyle="xs" color="fg.muted">
        {trigger.name} · {actionWords(trigger.action)} · {describeTriggerCondition(trigger)}
      </Text>
      <Link href={href}>
        <Text as="span" textStyle="xs" color="fg.info">
          Edit in Automations
        </Text>
      </Link>
    </HStack>
  );
}

function useTestSend({ projectId }: { projectId: string }) {
  const host = useAutomationHost();
  const testFire = api.automation.testFireTemplate.useMutation();
  return {
    isSending: testFire.isPending,
    send: ({
      draft,
      name,
      automationId,
    }: {
      draft: DeliveryDraft;
      name: string;
      automationId: string | undefined;
    }) => {
      const input = buildTestFireInput({ draft, projectId, name, automationId });
      if (!input) return;
      testFire.mutate(input, {
        onSuccess: () => host.succeeded({ title: "Test sent" }),
        onError: (error) => host.failed({ error, fallbackTitle: "Couldn't send the test" }),
      });
    },
  };
}

function AlertSettings({
  state,
  onChange,
  slackConnections,
  onTest,
  isSending,
  issue,
  shownIssueId,
  onDone,
  canEmail,
  scoreLine,
}: {
  state: FollowUpBlockState;
  onChange: (state: FollowUpBlockState) => void;
  scoreLine: number;
  slackConnections: readonly SlackDestination[];
  onTest: () => void;
  isSending: boolean;
  /** What the alert misses before it can send, or undefined when it is ready. */
  issue: string | undefined;
  /** The id of the block's own line for that issue, while it shows. */
  shownIssueId: string | undefined;
  onDone: () => void;
  canEmail: boolean;
}) {
  const reasonId = useId();
  return (
    <FollowUpSettings label="Send alert" onDone={onDone}>
      <DeliveryFields
        draft={state.alert.delivery}
        slackConnections={slackConnections}
        datasets={[]}
        canEmail={canEmail}
        onChange={(delivery) =>
          delivery.action !== "ADD_TO_DATASET" &&
          onChange({ ...state, alert: { ...state.alert, delivery } })
        }
      />
      <FollowUpWhenFields
        when={state.alert.when}
        scoreLine={scoreLine}
        onChange={(when) => onChange({ ...state, alert: { ...state.alert, when } })}
      />
      <Button
        variant="plain"
        size="2xs"
        color="fg.info"
        disabled={issue !== undefined}
        aria-describedby={issue === undefined ? undefined : (shownIssueId ?? reasonId)}
        loading={isSending}
        onClick={onTest}
      >
        Send a test
      </Button>
      {issue !== undefined && shownIssueId === undefined && (
        <Text id={reasonId} textStyle="xs" color="fg.muted" data-testid="send-test-reason">
          {issue}
        </Text>
      )}
    </FollowUpSettings>
  );
}

/** Names the columns a privacy rule leaves empty or takes a part out of, when there are any. */
function restrictedColumnsLineOf({
  stays_empty: empty,
  loses_parts: partial,
}: ReturnType<typeof restrictedColumnsOf>): string | undefined {
  if (empty.length + partial.length === 0) return undefined;
  return [
    "Some data is restricted in this project.",
    ...(empty.length > 0 ? [`These columns stay empty: ${empty.join(", ")}.`] : []),
    ...(partial.length > 0 ? [`These can miss a part: ${partial.join(", ")}.`] : []),
  ].join(" ");
}

function DatasetSettings({
  projectId,
  state,
  onChange,
  datasets,
  variables,
  onDone,
}: {
  projectId: string;
  state: FollowUpBlockState;
  onChange: (state: FollowUpBlockState) => void;
  datasets: readonly FollowUpDatasetRef[];
  /** The evaluation's variables, which a column can take beside the result's own values. */
  variables: readonly string[];
  onDone: () => void;
}) {
  const { datasetId, kept } = state.dataset;
  const fields = matchedResultFieldsOf(variables);
  const mapping = keptMappingOf(kept);
  const privacy = useFollowUpPrivacy({ projectId });
  const columnsOfDataset = (id: string) => datasets.find((d) => d.id === id)?.columns ?? [];
  const columns = columnsOfDataset(datasetId);
  const shownMapping = mapping ?? startingResultMapping({ columns, fields, readsTrace: false });
  const restrictedLine = restrictedColumnsLineOf(
    restrictedColumnsOf({ mapping: shownMapping, privacy }),
  );
  const setDataset = (dataset: Partial<FollowUpBlockState["dataset"]>) =>
    onChange({ ...state, dataset: { ...state.dataset, ...dataset } });
  const pickDataset = (picked: Extract<DeliveryDraft, { action: "ADD_TO_DATASET" }>) => {
    const pickedColumns = columnsOfDataset(picked.datasetId);
    const datasetMapping = startingResultMapping({
      columns: pickedColumns,
      fields,
      readsTrace: true,
    });
    setDataset({
      datasetId: picked.datasetId,
      kept: pickedColumns.length > 0 ? { ...picked.kept, datasetMapping } : picked.kept,
    });
  };
  return (
    <FollowUpSettings label="Add to dataset" onDone={onDone}>
      <DeliveryFields
        draft={{ action: "ADD_TO_DATASET", datasetId, kept }}
        slackConnections={[]}
        datasets={datasets}
        onChange={(draft) => draft.action === "ADD_TO_DATASET" && pickDataset(draft)}
      />
      {columns.length > 0 && (
        <Box flexBasis="100%">
          <DatasetMappingEditor
            key={datasetId}
            columns={[...columns]}
            mapping={shownMapping}
            matchedResultFields={fields}
            onMappingChange={(datasetMapping) => setDataset({ kept: { ...kept, datasetMapping } })}
          />
          {restrictedLine && (
            <Text textStyle="xs" color="fg.muted" data-testid="follow-up-restricted-columns">
              {restrictedLine}
            </Text>
          )}
        </Box>
      )}
    </FollowUpSettings>
  );
}

function LabelSettings({
  state,
  onChange,
  onDone,
}: {
  state: FollowUpBlockState;
  onChange: (state: FollowUpBlockState) => void;
  onDone: () => void;
}) {
  const setLabel = (label: Partial<FollowUpBlockState["label"]>) =>
    onChange({ ...state, label: { ...state.label, ...label } });
  return (
    <FollowUpSettings label="Add a label" onDone={onDone}>
      <HStack gap={1.5}>
        <Text as="span" textStyle="xs" color="fg.muted">
          Label
        </Text>
        <Input
          size="xs"
          width="180px"
          aria-label="Label name"
          placeholder="needs-review"
          value={state.label.label}
          onChange={(event) => setLabel({ label: event.target.value })}
        />
      </HStack>
      <Checkbox
        size="sm"
        checked={state.label.removeOnPass}
        onCheckedChange={({ checked }) => setLabel({ removeOnPass: checked === true })}
      >
        <Text as="span" textStyle="xs" color="fg.muted">
          Take it off when a later result passes
        </Text>
      </Checkbox>
    </FollowUpSettings>
  );
}

function AnnotationSettings({
  state,
  onChange,
  onDone,
}: {
  state: FollowUpBlockState;
  onChange: (state: FollowUpBlockState) => void;
  onDone: () => void;
}) {
  return (
    <FollowUpSettings label={LABELS.annotation} onDone={onDone}>
      <Box width="320px">
        <AddParticipants
          annotators={[...state.annotation.annotators]}
          setAnnotators={(annotators) =>
            onChange({ ...state, annotation: { ...state.annotation, annotators } })
          }
        />
      </Box>
    </FollowUpSettings>
  );
}

const OFF_AT_BATCH =
  "This works on one result at a time, so not while the evaluation runs in batches.";

/** Whether an action needs one result, so is off here; one already stored can be taken off. */
function isOffAtBatchLevel({
  kind,
  state,
  isBatch,
}: {
  kind: Kind;
  state: FollowUpBlockState;
  isBatch: boolean;
}): boolean {
  return isBatch && kind !== "alert" && !state[kind].on;
}

/** The state once an action is ticked or unticked; an alert starts from a channel it can use. */
function tickedStateOf({
  kind,
  on,
  state,
  slackConnections,
  canEmail,
}: {
  kind: Kind;
  on: boolean;
  state: FollowUpBlockState;
  slackConnections: readonly SlackDestination[];
  canEmail: boolean;
}): FollowUpBlockState {
  if (kind !== "alert") return { ...state, [kind]: { ...state[kind], on } };
  const current = state.alert.delivery;
  const delivery = on ? tickedAlertDelivery({ current, slackConnections, canEmail }) : current;
  return { ...state, alert: { ...state.alert, on, delivery } };
}

function FollowUpChips({
  projectId,
  state,
  stateAsSet,
  setState,
  slackConnections,
  datasets,
  datasetsLoaded,
  issues,
  showIssues,
  automationsHref,
  canEmail,
  canEdit,
  isBatch,
  leaveBatch,
  scoreLine,
  variables,
}: {
  projectId: string;
  state: FollowUpBlockState;
  /** Before the row fitted it to the level and the score, so a tick stores no fitted part. */
  stateAsSet: FollowUpBlockState;
  setState: (state: FollowUpBlockState) => void;
  slackConnections: readonly SlackDestination[];
  datasets: readonly FollowUpDatasetRef[];
  datasetsLoaded: boolean;
  issues: FollowUpIssues;
  showIssues: boolean;
  automationsHref: (triggerId: string) => string;
  canEmail: boolean;
  /** Without triggers:update and triggers:delete the row only shows what is stored. */
  canEdit: boolean;
  isBatch: boolean;
  leaveBatch: OnlineEvaluationFollowUpActionsProps["leaveBatch"];
  /** Where an average score alert starts. */
  scoreLine: number;
  variables: readonly string[];
}) {
  const [open, setOpen] = useState<Kind | undefined>(undefined);
  const isOffAtBatch = (kind: Kind) => isOffAtBatchLevel({ kind, state, isBatch });
  const test = useTestSend({ projectId });
  const alertSummary = `${deliverySummary({ draft: state.alert.delivery, slackConnections, datasets })} · ${followUpWhenWords(state.alert.when)}`;
  const datasetSummary = deliverySummary({
    draft: { action: "ADD_TO_DATASET", datasetId: state.dataset.datasetId },
    slackConnections,
    datasets,
    datasetsLoaded,
  });
  const summaries: Readonly<Record<Kind, string>> = {
    alert: alertSummary,
    dataset: datasetSummary,
    label: state.label.label.trim() || "no label yet",
    annotation: state.annotation.annotators.map(({ name }) => name).join(", ") || "not picked yet",
  };
  // Shown only once Save was pressed, never while the member is still filling it in.
  const shownIssue = (kind: Kind) => (showIssues ? issues[kind] : undefined);
  const tick = (kind: Kind, on: boolean) => {
    setState(tickedStateOf({ kind, on, state: stateAsSet, slackConnections, canEmail }));
    setOpen(on ? kind : undefined);
  };
  return (
    <>
      {KINDS.map((kind) => (
        <FollowUpActionChip
          key={kind}
          label={LABELS[kind]}
          checked={state[kind].on}
          summary={state[kind].on && open !== kind ? summaries[kind] : undefined}
          issueId={shownIssue(kind) ? issueIdOf(kind) : undefined}
          disabled={!canEdit}
          offReason={isOffAtBatch(kind) ? OFF_AT_BATCH : undefined}
          offFix={leaveBatch}
          onCheckedChange={(on) => tick(kind, on)}
          onOpen={canEdit ? () => setOpen(kind) : undefined}
        />
      ))}
      {state.failLine && hasActionOnFail(state) && (
        <FailLineField
          line={state.failLine.line}
          onChange={canEdit ? (line) => setState({ ...state, failLine: { line } }) : undefined}
        />
      )}
      {open === "alert" && state.alert.on && (
        <AlertSettings
          state={state}
          onChange={setState}
          slackConnections={slackConnections}
          isSending={test.isSending}
          issue={issues.alert}
          shownIssueId={shownIssue("alert") ? issueIdOf("alert") : undefined}
          canEmail={canEmail}
          scoreLine={scoreLine}
          onTest={() =>
            test.send({
              draft: state.alert.delivery,
              name: "Follow-up alert",
              automationId: state.alert.triggerId,
            })
          }
          onDone={() => setOpen(undefined)}
        />
      )}
      {open === "dataset" && state.dataset.on && (
        <DatasetSettings
          projectId={projectId}
          state={state}
          onChange={setState}
          datasets={datasets}
          variables={variables}
          onDone={() => setOpen(undefined)}
        />
      )}
      {open === "label" && state.label.on && (
        <LabelSettings state={state} onChange={setState} onDone={() => setOpen(undefined)} />
      )}
      {open === "annotation" && state.annotation.on && (
        <AnnotationSettings state={state} onChange={setState} onDone={() => setOpen(undefined)} />
      )}
      {KINDS.map((kind) => {
        const message = shownIssue(kind);
        return (
          message && (
            <FollowUpIssueLine
              key={kind}
              id={issueIdOf(kind)}
              label={LABELS[kind]}
              message={message}
            />
          )
        );
      })}
      {state.undrawn.map((trigger) => (
        <UndrawnRow key={trigger.id} trigger={trigger} href={automationsHref(trigger.id)} />
      ))}
    </>
  );
}

type RefetchFollowUps = (options: {
  throwOnError: boolean;
}) => Promise<{ data?: readonly StoredFollowUp[] | undefined }>;

/** The evaluation's live actions read again; throws when the read fails. */
async function readLiveFollowUps(refetch: RefetchFollowUps): Promise<readonly StoredFollowUp[]> {
  return (await refetch({ throwOnError: true })).data ?? [];
}

/**
 * Saves the block's set. A failed save may have removed actions already, so the draft is matched
 * to the live set read again; while that read has not succeeded, the next save reads it first.
 */
async function saveFollowUpBlock({
  draft,
  stored,
  monitorId,
  savedId,
  name,
  isBlocked,
  unread,
  refetch,
  setState,
  saveSet,
}: {
  draft: FollowUpBlockState;
  stored: readonly StoredFollowUp[] | undefined;
  monitorId: string | undefined;
  savedId: string;
  name: string;
  isBlocked: boolean;
  unread: { current: boolean };
  refetch: RefetchFollowUps;
  setState: Dispatch<SetStateAction<FollowUpBlockState | undefined>>;
  saveSet: (input: {
    monitorId: string;
    actions: FollowUpActionDraft[];
    seen: string[] | undefined;
  }) => Promise<void>;
}): Promise<void> {
  let state = draft;
  let baseline = stored;
  if (monitorId && unread.current) {
    const live = await readLiveFollowUps(refetch);
    baseline = live;
    unread.current = false;
    state = withLiveFollowUps({ state, live, monitorId });
    // Edits made while the read waited stay: the shown draft is matched to the same live set.
    setState((current) => current && withLiveFollowUps({ state: current, live, monitorId }));
  }
  const actions = buildFollowUpActions({ state, monitorId: savedId, evaluationName: name });
  if (isUnchanged({ actions, stored: baseline, monitorId: savedId, name })) {
    releaseFollowUpDraft(savedId);
    return;
  }
  if (isBlocked) throw new FollowUpIssue("A follow-up action misses its destination.");
  try {
    // A held draft never read the actions its failed save may have left, so it replaces them all.
    const seen = heldFollowUpDraft(savedId) ? undefined : seenFollowUpIds(state);
    await saveSet({ monitorId: savedId, actions, seen });
  } catch (error) {
    if (!monitorId) holdFollowUpDraft({ monitorId: savedId, state });
    else unread.current = true;
    if (monitorId) {
      const live = await readLiveFollowUps(refetch).catch(() => undefined);
      if (live) {
        unread.current = false;
        setState((current) => current && withLiveFollowUps({ state: current, live, monitorId }));
      }
    }
    throw error;
  }
  releaseFollowUpDraft(savedId);
}

/** Whether the set is what the stored actions already hold, so there is nothing to save. */
function isUnchanged({
  actions,
  stored,
  monitorId,
  name,
}: {
  actions: readonly FollowUpActionDraft[];
  stored: readonly StoredFollowUp[] | undefined;
  monitorId: string;
  name: string;
}): boolean {
  const triggers = stored ?? [];
  const before = buildFollowUpActions({
    state: parseFollowUpBlock({ triggers, monitorId, email: undefined }),
    monitorId,
    evaluationName: name,
  });
  return JSON.stringify(actions) === JSON.stringify(before);
}

/** Whether the member's row would write something other than what is stored. */
function isChangedFrom({
  state,
  stored,
  monitorId = "new",
}: {
  state: FollowUpBlockState | undefined;
  stored: readonly StoredFollowUp[] | undefined;
  monitorId: string | undefined;
}): boolean {
  if (!state) return false;
  const actions = buildFollowUpActions({ state, monitorId, evaluationName: "" });
  return !isUnchanged({ actions, stored, monitorId, name: "" });
}

export function FollowUpActionsBlock({
  projectId,
  monitorId,
  registerSave,
  showIssues,
  onBlockedChange,
  onChangedChange,
  isBatch = false,
  leaveBatch,
  scoreRange,
  answers,
  variables = [],
}: OnlineEvaluationFollowUpActionsProps) {
  const host = useAutomationHost();
  const stored = useFollowUpActions({ projectId, monitorId });
  const { slackConnections, datasets, datasetsLoaded } = useFollowUpDestinations({ projectId });
  const saveSet = useSaveFollowUpActions({ projectId });
  // Set after a failed save whose live set could not be read again; the next save reads it first.
  const unread = useRef(false);
  // A new evaluation whose actions failed to save opens as saved with what the member ticked.
  const [stateAsSet, setState] = useState<FollowUpBlockState | undefined>(
    heldFollowUpDraft(monitorId) ??
      (monitorId ? undefined : parseFollowUpBlock({ triggers: [], monitorId, email: undefined })),
  );
  if (!stateAsSet && stored.data) {
    setState(parseFollowUpBlock({ triggers: stored.data, monitorId, email: undefined }));
  }
  const participants = useFollowUpParticipants();
  const canEdit = host.hasPermission("triggers:update") && host.hasPermission("triggers:delete");
  const [openedAnswers] = useState(answers);
  const [readAnswers, setReadAnswers] = useState(answers);
  if (answers !== readAnswers) {
    setReadAnswers(answers);
    if (answers === undefined && stateAsSet && canEdit) {
      const saved = openedAnswers === undefined ? stored.data : undefined;
      const before = saved && parseFollowUpBlock({ triggers: saved, monitorId, email: undefined });
      setState(withoutScoreLine({ state: stateAsSet, stored: before }));
    }
  }
  const canEmail = host.hasEmailProvider();
  // Without edit rights the row shows what is stored, never a level-fitted replacement.
  const scoreLine = startingScoreLineOf(scoreRange);
  const state =
    stateAsSet &&
    (canEdit
      ? withStartingScoreLine({
          state: fitFailLine({
            state: fitFollowUpLevel({ state: stateAsSet, isBatch }),
            answers,
            scoreLine,
          }),
          scoreLine,
        })
      : stateAsSet);
  const issues: FollowUpIssues =
    state && canEdit
      ? deriveFollowUpIssues({
          state,
          slackConnections,
          canEmail,
          allowsInsecureLocalUrls: host.allowsInsecureLocalUrls(),
          datasets: datasetsLoaded ? datasets : undefined,
          participants,
        })
      : {};
  const isBlocked = hasFollowUpIssues(issues);

  useEffect(() => {
    onBlockedChange(isBlocked);
    return () => onBlockedChange(false);
  }, [isBlocked, onBlockedChange]);

  const editable = canEdit ? state : undefined;
  const isChanged = isChangedFrom({
    // As the member set it: what the row fits to the level or the score is not their change.
    state: canEdit ? stateAsSet : undefined,
    stored: stored.data,
    monitorId,
  });
  useEffect(() => {
    onChangedChange?.(isChanged);
    return () => onChangedChange?.(false);
  }, [isChanged, onChangedChange]);
  useEffect(() => {
    registerSave(
      editable &&
        (({ monitorId: savedId, name }) =>
          saveFollowUpBlock({
            draft: editable,
            stored: stored.data,
            monitorId,
            savedId,
            name,
            isBlocked,
            unread,
            refetch: stored.refetch,
            setState,
            saveSet,
          })),
    );
    return () => registerSave(undefined);
  });

  if (stored.isError && !state) {
    return (
      <Alert.Root status="error" size="sm" data-testid="follow-up-load-failed">
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Title>Couldn't load the follow-up actions.</Alert.Title>
        </Alert.Content>
        <Button size="xs" variant="outline" onClick={() => void stored.refetch()}>
          Retry
        </Button>
      </Alert.Root>
    );
  }
  if (!state || !stateAsSet) {
    return <Skeleton height="30px" width="420px" data-testid="follow-up-loading" />;
  }
  const slug = host.project()?.slug ?? "";
  return (
    <FollowUpChips
      projectId={projectId}
      state={state}
      stateAsSet={stateAsSet}
      setState={(next) => setState(withShownEdit({ asSet: stateAsSet, shown: state, next }))}
      slackConnections={slackConnections}
      datasets={datasets}
      datasetsLoaded={datasetsLoaded}
      issues={issues}
      showIssues={showIssues}
      canEmail={canEmail}
      canEdit={canEdit}
      isBatch={isBatch}
      leaveBatch={leaveBatch}
      scoreLine={scoreLine}
      variables={variables}
      automationsHref={(triggerId) =>
        `/${slug}/automations/automations?drawer.open=automationStatement&drawer.automationId=${triggerId}`
      }
    />
  );
}
