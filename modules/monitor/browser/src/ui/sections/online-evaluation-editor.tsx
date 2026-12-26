/**
 * The online evaluation editor, new or existing: the name and Save in the header; What to
 * evaluate, How to judge and When it runs on the left; Test it on the right; the cost strip with
 * the daily cap at the foot.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { UnsavedChangesGuard } from "@langwatch/browser-host/unsaved-changes-guard";
import { PageLayout } from "@langwatch/design-system/page-layout";
import {
  Alert,
  Box,
  Field,
  Flex,
  Grid,
  HStack,
  IconButton,
  Input,
  Separator,
  Text,
  VStack,
} from "@langwatch/design-system/primitives";
import { ChevronRight, History, Pencil } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import {
  LentFollowUpActions,
  useFollowUpSave,
  useHasLentFollowUpActions,
} from "../../behavior/lent-follow-up.tsx";
import { monitorApi } from "../../behavior/monitor-api.ts";
import { useDecisionModels, type DecisionModels } from "../../behavior/use-decision-models.ts";
import { useEvaluatorSharers } from "../../behavior/use-evaluator-sharers.ts";
import { useEvaluatorsLeft, type EvaluatorsLeft } from "../../behavior/use-evaluators-left.ts";
import { useListedImages } from "../../behavior/use-listed-images.ts";
import { useMissingConversationIds } from "../../behavior/use-missing-conversation-ids.ts";
import { useModelCallable } from "../../behavior/use-model-callable.ts";
import {
  useOnlineEvaluationEstimate,
  type CostEstimate,
} from "../../behavior/use-online-evaluation-estimate.ts";
import {
  useOnlineEvaluationForm,
  type OnlineEvaluationForm,
} from "../../behavior/use-online-evaluation-form.ts";
import { useOnlineEvaluationPreview } from "../../behavior/use-online-evaluation-preview.ts";
import { useOnlineEvaluationTest } from "../../behavior/use-online-evaluation-test.ts";
import { usePromptCacheShare } from "../../behavior/use-prompt-cache-share.ts";
import { useTestReads } from "../../behavior/use-test-reads.ts";
import { useUnsavedChanges } from "../../behavior/use-unsaved-changes.ts";
import {
  UpstreamEvaluationsProvider,
  useUpstreamEvaluationChoices,
} from "../../behavior/use-upstream-evaluations.ts";
import { useWhatToEvaluate, type WhatToEvaluate } from "../../behavior/use-what-to-evaluate.ts";
import { type MonitorFailureNotice, useMonitorHost } from "../../model/monitor-host.ts";
import { testBatchLineOf } from "../../model/online-evaluation-batch-words.ts";
import { batchLimitNoteOf, batchOverlapNoteOf } from "../../model/online-evaluation-batch.ts";
import { sharedEvaluatorNoteOf, type EditContext } from "../../model/online-evaluation-edit.ts";
import { hasIssues } from "../../model/online-evaluation-form-issues.ts";
import {
  estimateEngineOf,
  judgeRunOf,
  sentenceReadingOf,
  unreadVariablesOf,
} from "../../model/online-evaluation-judge.ts";
import { judgedOnOf } from "../../model/online-evaluation-judged-on.ts";
import { optionalInputsOf } from "../../model/online-evaluation-own-inputs.ts";
import {
  checkedConditionsOf,
  conditionsApplyOf,
  hasKeptConditions,
} from "../../model/online-evaluation-preconditions.ts";
import { pricePerThousand } from "../../model/online-evaluation-price.ts";
import type { TemplateStart } from "../../model/online-evaluation-templates.ts";
import {
  testBlockedReason,
  versionBlockedReason,
} from "../../model/online-evaluation-test-gate.ts";
import {
  testCheckedWordsOf,
  testCutNoteOf,
  type TestEstimate,
  testPlanLineOf,
} from "../../model/online-evaluation-test-range.ts";
import { CostStrip } from "../blocks/cost-strip.tsx";
import { OnlyWhenConditions } from "../blocks/only-when-conditions.tsx";
import { SaveVersionDialog } from "../blocks/save-version-dialog.tsx";
import { MonitorLink } from "../elements/monitor-link.tsx";
import { HowToJudgeSection } from "./how-to-judge.tsx";
import { TemplateOriginSection } from "./template-origin.tsx";
import { type ListedRow, TestItPanel, type TestPreview } from "./test-it-panel.tsx";
import { type UsesVersion, VersionHistoryDialog } from "./version-history-dialog.tsx";
import { WhatToEvaluateSection } from "./what-to-evaluate.tsx";
import { WhenItRunsSection } from "./when-it-runs.tsx";

/** Why the strip shows no cost for the draft's model, if it should show none. */
function withheldOf({
  judge,
  decisionModels,
  isModelCallable,
}: {
  judge: OnlineEvaluationForm["judge"];
  decisionModels: DecisionModels;
  isModelCallable: boolean;
}): Extract<CostEstimate, { status: "estimated" }>["withheld"] {
  if (judge.engine === "llm_judge") return isModelCallable ? undefined : "model_not_callable";
  if (judge.engine !== "decision" || decisionModels.status !== "ready") return undefined;
  if (decisionModels.models.length === 0) return "no_decision_model";
  return judge.decisionModel ? undefined : "no_model_picked";
}

/** What the picked model costs per 1,000 calls, once the strip has priced this engine. */
function modelPriceOf({
  estimate,
  engine,
}: {
  estimate: CostEstimate;
  engine: OnlineEvaluationForm["judge"]["engine"];
}): string | undefined {
  if (estimate.status !== "estimated" || estimate.withheld) return undefined;
  if (estimate.engine !== engine || engine === "code") return undefined;
  return pricePerThousand(
    estimate.estimate.costPerCallUsd,
    engine === "decision" ? "decisions" : "calls",
  );
}

/** The cost strip's estimate: the counted one, with the reason no price shows when there is one. */
function useEditorEstimate({
  projectId,
  what,
  form,
}: {
  projectId: string;
  what: ReturnType<typeof useWhatToEvaluate>;
  form: OnlineEvaluationForm;
}): CostEstimate {
  const judge = judgeRunOf(form.judge);
  const decisionModels = useDecisionModels({
    projectId,
    enabled: judge.engine === "decision",
  });
  const counted = useOnlineEvaluationEstimate({
    projectId,
    statement: what.sentStatement,
    level: what.savedLevel,
    parses: what.isConfirmed,
    engine: estimateEngineOf(form.judge),
    sample: judgedShareOf({ what, sample: form.sample }),
    preconditions: checkedConditionsOf({ kept: form.conditions, isBatch: what.isBatch }),
  });
  const isModelCallable = useModelCallable({
    projectId,
    model: judge.llmModel,
    enabled: judge.engine === "llm_judge",
  });
  // No price is shown for a model the project cannot run: none to run on, none chosen, or
  // one it cannot call.
  const withheld = withheldOf({ judge, decisionModels, isModelCallable });
  return counted.status === "estimated" && withheld ? { ...counted, withheld } : counted;
}

function useVersions({
  projectId,
  evaluatorId,
}: {
  projectId: string;
  evaluatorId: string | undefined;
}) {
  const query = monitorApi.evaluators.listVersions.useQuery(
    { projectId, evaluatorId: evaluatorId ?? "" },
    { enabled: !!evaluatorId },
  );
  const versions = query.data?.versions ?? [];
  const latest = versions.reduce<number | null>(
    (max, row) => (max === null || row.version > max ? row.version : max),
    null,
  );
  const labels = (query.data?.labels ?? []).flatMap((row) =>
    row.version === null ? [] : [{ label: row.label, version: row.version }],
  );
  return { latest, labels, isLoaded: !!query.data };
}

/** The notice a failed save shows; a title of its own wins over the error's. */
function failureNoticeOf(
  error: unknown,
  fallbackTitle: string,
  title?: string,
): MonitorFailureNotice {
  return title === undefined ? { error, fallbackTitle } : { error, fallbackTitle, title };
}

/** The notice a save ends on: the version it wrote, if it wrote one. */
function savedTitleOf({ version }: { version: number | null }): string {
  return version === null ? "Online evaluation saved" : `Saved as v${version}`;
}

/** The version of a picked evaluator that runs, and what picks another one. */
function usesVersionOf({
  form,
  versions,
}: {
  form: OnlineEvaluationForm;
  versions: ReturnType<typeof useVersions>;
}): UsesVersion {
  return {
    value: form.label,
    onChange: form.setLabel,
    labels: versions.labels,
    latestVersion: versions.latest,
  };
}

/** The code a saved code evaluator runs; Test it runs that version, never unsaved code. */
function savedCodeOf(edit: EditContext | undefined): string | undefined {
  const code = edit?.origin.base.type === "code" ? edit.origin.base.config.code : undefined;
  return typeof code === "string" ? code : undefined;
}

/** The faint line between two sections. */
function SectionRule() {
  return <Separator borderColor="border.muted" marginX={3} />;
}

/**
 * What Test it lists before a run: nothing until the query parses, then the query's matches.
 * Matches already read stay listed when a later read fails; with none, the failure offers Retry.
 */
function previewOf({
  parses,
  traces,
  isError,
  retry,
}: {
  parses: boolean;
  traces: Extract<TestPreview, { status: "ready" }>["traces"] | undefined;
  isError: boolean;
  retry: () => void;
}): TestPreview {
  if (!parses) return { status: "idle" };
  if (traces) return { status: "ready", traces };
  return isError ? { status: "failed", retry } : { status: "loading" };
}

/** The scores a score judge answers with; undefined for any other result or engine. */
function scoreRangeOf(judge: OnlineEvaluationForm["judge"]) {
  const isJudge = judge.engine === "llm_judge" || judge.engine === "decision";
  if (!isJudge || judge.resultType !== "score") return undefined;
  return { min: judge.scoreMin, max: judge.scoreMax };
}

/** Whether results carry a score or a pass or fail; undefined for an engine that may do either. */
function answersOf(judge: OnlineEvaluationForm["judge"]): "score" | "verdict" | undefined {
  if (judge.engine === "query") return judge.query.resultType === "score" ? "score" : "verdict";
  const isJudge = judge.engine === "llm_judge" || judge.engine === "decision";
  if (!isJudge) return undefined;
  return judge.resultType === "score" ? "score" : "verdict";
}

/** What the cost strip counted, as Test it reuses it: its match count and the engine's price. */
function testEstimateOf({
  estimate,
  engine,
}: {
  estimate: CostEstimate;
  engine: OnlineEvaluationForm["judge"]["engine"];
}): TestEstimate {
  if (estimate.status !== "estimated") return {};
  const { matched, window, costPerCallUsd } = estimate.estimate;
  const isWholeCount = window.days === 7 && !matched.isAtLeast;
  const isPriced = estimate.engine === engine && !estimate.withheld;
  return {
    ...(isWholeCount ? { matchedPerDay: matched.perDay } : {}),
    ...(isPriced && costPerCallUsd !== null ? { costPerCallUsd } : {}),
  };
}

/** How Test it reads a verdict: the failing answers and whether answers are categories. */
function readingOf(judge: OnlineEvaluationForm["judge"]) {
  const isJudge = judge.engine === "llm_judge" || judge.engine === "decision";
  return {
    failOn: isJudge && judge.resultType !== "score" ? judge.failOn : [],
    isCategory: isJudge && judge.resultType === "category",
    isDeterministic: judge.engine === "query",
  };
}

/** The project's evaluator Specialised model runs, once one is picked. */
function pickedEvaluatorOf({ engine, saved }: OnlineEvaluationForm["judge"]) {
  return engine === "specialised" ? saved : null;
}

/** Test it for the editor: the run, why it cannot start, and how to start it. */
function useEditorTest({
  projectId,
  edit,
  what,
  form,
  estimate,
  uses,
}: {
  projectId: string;
  edit: EditContext | undefined;
  what: WhatToEvaluate;
  form: OnlineEvaluationForm;
  estimate: TestEstimate;
  /** The version of the evaluator picked that a save runs. */
  uses: UsesVersion;
}) {
  const test = useOnlineEvaluationTest({ projectId });
  const picks = useTestReads({ isBatch: what.isBatch });
  const { range, reads } = picks;
  const level = what.savedLevel;
  const schedule = what.isBatch ? what.schedule : undefined;
  const parses = what.isConfirmed && picks.issue === undefined;
  const preconditions = checkedConditionsOf({ kept: form.conditions, isBatch: what.isBatch });
  // With nothing for the judge to read the listing is refused; How to judge says what is missing.
  const isRead = form.ownInputs !== undefined || form.variables.length > 0;
  const preview = useOnlineEvaluationPreview({
    projectId,
    statement: what.sentStatement,
    level,
    schedule,
    ownInputs: form.ownInputs,
    preconditions,
    ...reads,
    parses: parses && isRead,
  });
  const hasNoConversationIds = useMissingConversationIds({
    projectId,
    window: reads.window,
    isListEmpty: level === "conversation" && preview.data?.traces.length === 0,
  });
  const { engine } = judgeRunOf(form.judge);
  const hasUnreadImages = useListedImages({
    projectId,
    traceIds: preview.data?.traces.map((trace) => trace.traceId) ?? [],
    window: reads.window,
    readsText: !what.isBatch && (engine === "llm_judge" || engine === "decision"),
  });
  const picked = pickedEvaluatorOf(form.judge);
  const savedCode = picked ? undefined : savedCodeOf(edit);
  const ownCodeEvaluatorId = savedCode === undefined ? undefined : edit?.origin.evaluatorId;
  const savedCodeEvaluatorId = picked ? picked.id : ownCodeEvaluatorId;
  const blockedReason =
    testBlockedReason({
      isQueryConfirmed: what.isConfirmed,
      hasJudgeIssues: form.issues.judge.length > 0,
      write: form.write,
      savedCodeEvaluatorId,
      isCodeChanged: savedCode !== undefined && savedCode !== form.judge.code,
    }) ?? (picked ? versionBlockedReason({ version: picked.version, uses }) : undefined);
  const savedCodeVersion = (picked ?? edit?.origin.monitor.evaluator)?.version ?? undefined;
  const draft = {
    statement: what.sentStatement,
    write: form.write,
    level,
    schedule,
    mappings: form.ownInputs?.mappings,
    preconditions,
    savedCodeEvaluatorId,
    savedCodeVersion,
    workflowId: picked?.workflowId ?? undefined,
  };
  const listed = previewOf({
    parses: parses && isRead,
    traces: preview.data?.traces,
    isError: preview.isError,
    retry: () => void preview.refetch(),
  });
  const input = { draft, reads };
  const run = test.runFor(input);
  const batchWindow = run.status === "done" ? run.result.window : preview.data?.window;
  const isLatestBatch = schedule !== undefined && reads.window === undefined;
  const noun = level === "conversation" ? "conversations" : "traces";
  return {
    run,
    rows: test.rowsOf(draft),
    preview: listed,
    hasNoConversationIds,
    hasUnreadImages,
    reads: {
      controls: {
        range,
        onRangeChange: picks.setRange,
        // Topics are found over the whole range, so there is no number of examples to pick.
        ...(form.judge.engine === "topics" ? {} : { count: picks.count }),
        onCountChange: picks.setCount,
        hasLatestBatch: what.isBatch,
        noun: batchItemsOf(what) ?? noun,
      },
      batchLine:
        isLatestBatch && batchWindow
          ? testBatchLineOf({ window: batchWindow, timeZone: schedule.timezone })
          : undefined,
      planLine: testPlanLineOf({
        listed: preview.data?.traces.length ?? 0,
        hasMore: preview.data?.hasMore ?? false,
        checkedMatches: preview.data?.checkedMatches,
        range,
        estimate,
      }),
      checkedWords: testCheckedWordsOf({
        listed: preview.data?.traces.length ?? 0,
        checkedMatches: preview.data?.checkedMatches,
      }),
      cutNote: testCutNoteOf(preview.data?.cutToDays),
    },
    noun: batchItemsOf(what) ?? noun,
    blockedReason,
    runBlockedReason: blockedReason ?? picks.issue,
    // Listed rows run side by side; a batch is judged as one window, so it runs whole.
    onRun: () =>
      void (!what.isBatch && listed.status === "ready" && listed.traces.length > 0
        ? test.startAll(input, listed.traces)
        : test.start(input)),
    onRunOne: (row: ListedRow) => void test.startOne(input, row),
    draft,
  };
}

/**
 * The evaluation's name as the page title, the breadcrumb's size at rest and as a field, with an
 * Edit button that turns it into one. A new evaluation with no name opens as the field.
 */
function EditableName({
  form,
  nameError,
}: {
  form: OnlineEvaluationForm;
  nameError: string | undefined;
}) {
  const [isEditing, setIsEditing] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (isEditing) field.current?.focus();
  }, [isEditing]);
  const isField = isEditing || form.name.trim() === "" || !!nameError;
  if (!isField) {
    return (
      <HStack gap={1} minWidth={0}>
        <Box minWidth={0} flex="0 1 auto" data-testid="evaluation-title">
          <PageLayout.Heading textStyle="sm" fontWeight="medium">
            {form.name}
          </PageLayout.Heading>
        </Box>
        <IconButton
          size="xs"
          variant="ghost"
          color="fg.muted"
          aria-label="Edit name"
          onClick={() => setIsEditing(true)}
          data-testid="edit-evaluation-name"
        >
          <Pencil size={14} />
        </IconButton>
      </HStack>
    );
  }
  return (
    <Field.Root invalid={!!nameError} width="auto" flex={1} minWidth={0} maxWidth="420px">
      <HStack gap={2} width="full">
        <Input
          ref={field}
          size="xs"
          aria-label="Name"
          placeholder="Name this evaluation"
          borderColor={nameError ? undefined : "transparent"}
          bg="transparent"
          paddingX={2}
          textStyle="sm"
          _hover={{ borderColor: "border" }}
          _placeholder={{ color: "fg.subtle" }}
          value={form.name}
          onChange={(event) => form.setName(event.target.value)}
          onFocus={() => setIsEditing(true)}
          onBlur={() => setIsEditing(false)}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === "Escape") setIsEditing(false);
          }}
          data-testid="evaluation-name"
        />
        {nameError && (
          <Field.ErrorText whiteSpace="nowrap" marginTop={0}>
            {nameError}
          </Field.ErrorText>
        )}
      </HStack>
    </Field.Root>
  );
}

function EditorHeader({
  listHref,
  form,
  isEdit,
  hasHistory,
  evaluatorsLeft,
  nameError,
  onHistory,
  onSave,
}: {
  listHref: string;
  form: OnlineEvaluationForm;
  isEdit: boolean;
  /** Whether it still runs the evaluator it was saved with, whose versions History lists. */
  hasHistory: boolean;
  evaluatorsLeft: EvaluatorsLeft | null;
  nameError: string | undefined;
  onHistory: () => void;
  onSave: () => void;
}) {
  return (
    <PageLayout.Header>
      <HStack gap={1.5} minWidth={0} flex={1}>
        <Text as="span" textStyle="sm" color="fg.muted" whiteSpace="nowrap">
          <MonitorLink href={listHref}>Online evaluations</MonitorLink>
        </Text>
        <Box color="fg.subtle" flexShrink={0}>
          <ChevronRight size={14} aria-hidden />
        </Box>
        {!isEdit && (
          <>
            <Text as="span" textStyle="sm" color="fg.muted" whiteSpace="nowrap">
              <MonitorLink href={`${listHref}/templates`}>New online evaluation</MonitorLink>
            </Text>
            <Box color="fg.subtle" flexShrink={0}>
              <ChevronRight size={14} aria-hidden />
            </Box>
          </>
        )}
        <EditableName form={form} nameError={nameError} />
      </HStack>
      <HStack gap={1}>
        {evaluatorsLeft && (
          <Text
            textStyle="xs"
            color="fg.muted"
            whiteSpace="nowrap"
            marginEnd={2}
            data-testid="evaluators-left"
          >
            {`${evaluatorsLeft.left} of ${evaluatorsLeft.max} evaluators left`}
          </Text>
        )}
        {hasHistory && (
          <PageLayout.HeaderButton onClick={onHistory} data-testid="open-history">
            <History size={14} /> History
          </PageLayout.HeaderButton>
        )}
        <PageLayout.HeaderButton
          primary
          variant="solid"
          colorPalette="orange"
          onClick={onSave}
          loading={form.isSaving}
          data-testid="save-evaluation"
        >
          {isEdit ? "Save changes" : "Turn on"}
        </PageLayout.HeaderButton>
      </HStack>
    </PageLayout.Header>
  );
}

function VersionDialogs({
  projectId,
  evaluatorId,
  form,
  nextVersion,
  isVersionOpen,
  onVersionClose,
  isHistoryOpen,
  onHistoryClose,
  uses,
}: {
  projectId: string;
  evaluatorId: string;
  uses: UsesVersion;
  form: OnlineEvaluationForm;
  nextVersion: number | null;
  isVersionOpen: boolean;
  onVersionClose: () => void;
  isHistoryOpen: boolean;
  onHistoryClose: () => void;
}) {
  const canMoveLabel = useMonitorHost().hasPermission("evaluators:deploy");
  return (
    <>
      <SaveVersionDialog
        open={isVersionOpen}
        onClose={onVersionClose}
        nextVersion={nextVersion}
        label={form.label}
        canMoveLabel={canMoveLabel}
        isSaving={form.isSaving}
        onSave={(input) => {
          void form.save(input).then((ok) => {
            if (ok) onVersionClose();
          });
        }}
      />
      <VersionHistoryDialog
        open={isHistoryOpen}
        onClose={onHistoryClose}
        projectId={projectId}
        evaluatorId={evaluatorId}
        uses={uses}
      />
    </>
  );
}

const ISSUE_LINE = '[role="alert"]:not([data-testid="save-issues"])';
const MARKED_FIELD = '[aria-invalid="true"], [data-invalid]';

/** After a refused Save, centres the first issue line, or the first marked field without one. */
function scrollToFirstIssue(pane: HTMLElement | null): void {
  requestAnimationFrame(() => {
    const target = pane?.querySelector(ISSUE_LINE) ?? pane?.querySelector(MARKED_FIELD);
    target?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  });
}

/** A batch judges every item it matched, so its estimate is never sampled (ADR-261). */
function judgedShareOf({ what, sample }: { what: WhatToEvaluate; sample: number }): number {
  return what.isBatch ? 1 : sample;
}

/** At batch level, what one batch judges as a plural noun; undefined at the other levels. */
function batchItemsOf(what: WhatToEvaluate): string | undefined {
  if (!what.isBatch) return undefined;
  return what.level === "conversation" ? "conversations" : "traces";
}

/** At batch level, the limit note when the estimate matches more a window than a batch judges. */
function batchLimitNoteFor({
  what,
  estimate,
}: {
  what: WhatToEvaluate;
  estimate: CostEstimate;
}): string | undefined {
  const items = batchItemsOf(what);
  if (!items || estimate.status !== "estimated") return undefined;
  return batchLimitNoteOf({
    schedule: what.schedule,
    matchedPerDay: estimate.estimate.matched.perDay,
    items,
  });
}

function batchOverlapNoteFor(what: WhatToEvaluate): string | undefined {
  if (!what.isBatch) return undefined;
  return batchOverlapNoteOf({ schedule: what.schedule, item: what.level });
}

/** Says why Save did nothing, once Save was pressed. */
function SaveIssues({ form }: { form: ReturnType<typeof useOnlineEvaluationForm> }) {
  if (!form.hasAttempted || (form.canSave && !hasIssues(form.issues))) return null;
  return (
    <Text
      role="alert"
      textStyle="sm"
      color="fg.error"
      marginX={3}
      marginBottom={2}
      data-testid="save-issues"
    >
      {form.issues.query ?? "Fix the marked fields to save."}
    </Text>
  );
}

/** What to know before saving an evaluation set up before this editor. */
function SaveNotes({ notes }: { notes: readonly string[] }) {
  if (notes.length === 0) return null;
  return (
    <Box marginX={3} marginBottom={3} maxWidth="736px">
      <Alert.Root status="warning" size="sm" data-testid="save-notes">
        <Alert.Indicator />
        <Alert.Content>
          <Alert.Title>Before you save</Alert.Title>
          {notes.map((note) => (
            <Alert.Description key={note}>{note}</Alert.Description>
          ))}
        </Alert.Content>
      </Alert.Root>
    </Box>
  );
}

/** A picked evaluator says at once what it lacks: its card shows no field to complete. */
function shownIssuesOf({
  form,
  isPicked,
}: {
  form: OnlineEvaluationForm;
  isPicked: boolean;
}): Partial<OnlineEvaluationForm["issues"]> & Pick<OnlineEvaluationForm["issues"], "judge"> {
  if (form.hasAttempted) return form.issues;
  return { judge: isPicked ? form.issues.judge : [] };
}

/** Whether the judge's call is sized, but no cost rule or catalogue entry prices it. */
function isUnpricedJudge({
  estimate,
  engine,
}: {
  estimate: ReturnType<typeof useOnlineEvaluationEstimate>;
  engine: string | null;
}): boolean {
  if (estimate.status !== "estimated" || estimate.engine !== "llm_judge") return false;
  const { basis, tokensPerCall } = estimate.estimate.pricing;
  return engine === "llm_judge" && basis === "unpriced" && tokensPerCall !== null;
}

export function OnlineEvaluationEditor({
  projectId,
  projectSlug,
  edit,
  start,
}: {
  projectId: string;
  projectSlug: string;
  edit?: EditContext | undefined;
  /** The template a new evaluation opens with, unsaved (ADR-265). */
  start?: TemplateStart | undefined;
}) {
  const host = useMonitorHost();
  const canViewCost = host.hasPermission("cost:view");
  const origin = edit?.origin;
  const listHref = `/${projectSlug}/online-evaluations`;
  const what = useWhatToEvaluate({
    projectId,
    initialStatement: origin?.monitor.query ?? start?.statement,
    isSaved: origin !== undefined,
    initialLevel: origin?.monitor.level ?? start?.level,
    initialEndRule: origin?.monitor.endRule,
    initialSchedule: origin?.monitor.schedule,
  });
  const evaluatorsLeft = useEvaluatorsLeft({ projectId, enabled: !origin });
  const followUps = useFollowUpSave();
  const hasFollowUps = useHasLentFollowUpActions();
  const versions = useVersions({ projectId, evaluatorId: origin?.evaluatorId });
  const isLeavingSaved = useRef(false);
  const leaveTo = (href: string) => {
    isLeavingSaved.current = true;
    host.navigate(href);
  };
  const form = useOnlineEvaluationForm({
    projectId,
    what,
    origin,
    assignedLabels: versions.labels.map((row) => row.label),
    start,
    onSaved: async ({ monitorId, isNew, version }) => {
      // The follow-up actions save after the evaluation, which stays saved if they fail; a new
      // one then opens as saved, so Save again retries the actions and not the evaluation.
      const error = await followUps.run({ monitorId, name: form.name });
      host.succeeded({ title: savedTitleOf({ version }) });
      if (error === undefined) {
        leaveTo(listHref);
        return;
      }
      const title = "Couldn't save the follow-up actions";
      host.failed({ error, fallbackTitle: title, title });
      if (isNew) leaveTo(`${listHref}/${monitorId}/edit`);
    },
    onFailed: (...failure) => host.failed(failureNoticeOf(...failure)),
    isFollowUpBlocked: hasFollowUps && followUps.isBlocked,
  });
  const estimate = useEditorEstimate({ projectId, what, form });
  // What the judge is once it runs: a picked evaluator this editor can read is that judge.
  const running = judgeRunOf(form.judge);
  const picked = pickedEvaluatorOf(form.judge);
  const pickedVersions = useVersions({ projectId, evaluatorId: picked?.id });
  const pickedUses = usesVersionOf({ form, versions: pickedVersions });
  const testEstimate = testEstimateOf({ estimate, engine: running.engine });
  const test = useEditorTest({
    projectId,
    edit,
    what,
    form,
    estimate: testEstimate,
    uses: pickedUses,
  });
  const sharedNote = sharedEvaluatorNoteOf(
    useEvaluatorSharers({
      projectId,
      monitorId: origin?.monitor.id,
      evaluatorId: form.keepsEvaluator && form.isJudgeChanged ? origin?.evaluatorId : undefined,
    }),
  );
  const promptCacheShare = usePromptCacheShare({ projectId, monitorId: origin?.monitor.id });
  const [isVersionOpen, setIsVersionOpen] = useState(false);
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const issues = shownIssuesOf({ form, isPicked: Boolean(picked) });
  const formPane = useRef<HTMLDivElement>(null);
  const upstream = useUpstreamEvaluationChoices({ projectId, monitorId: origin?.monitor.id });

  const unsaved = useUnsavedChanges({
    written: form.written,
    persisted: form.persisted,
    isFollowUpChanged: hasFollowUps && followUps.isChanged,
  });

  const onSave = () => {
    // The version dialog opens only on a form that can save; otherwise Save marks what is missing.
    if (origin && form.isJudgeChanged && form.canSave) {
      setIsVersionOpen(true);
      return;
    }
    void form.save();
    if (!form.canSave || hasIssues(form.issues)) scrollToFirstIssue(formPane.current);
  };

  return (
    <UpstreamEvaluationsProvider value={upstream}>
      <UnsavedChangesGuard hasUnsavedChanges={() => unsaved.isChanged && !isLeavingSaved.current} />
      <Box display="contents" {...unsaved.watch}>
        <EditorHeader
          listHref={listHref}
          form={form}
          isEdit={!!origin}
          hasHistory={form.keepsEvaluator}
          evaluatorsLeft={picked ? null : evaluatorsLeft}
          nameError={issues.name}
          onHistory={() => setIsHistoryOpen(true)}
          onSave={onSave}
        />

        <Flex direction="column" flex={1} minHeight={0} width="full">
          <Grid
            flex={1}
            minHeight={0}
            templateColumns={{ base: "minmax(0, 1fr)", lg: "minmax(0, 56fr) minmax(0, 44fr)" }}
          >
            <Box
              ref={formPane}
              overflowY="auto"
              minHeight={0}
              borderRightWidth={{ base: 0, lg: "1px" }}
              borderBottomWidth={{ base: "1px", lg: 0 }}
              borderColor="border"
              paddingX={4}
              paddingTop={3}
              paddingBottom={24}
            >
              <SaveIssues form={form} />
              {origin && (
                <SaveNotes notes={[...origin.notes, ...(sharedNote ? [sharedNote] : [])]} />
              )}
              <VStack align="stretch" gap={1.5} maxWidth="760px">
                {start && <TemplateOriginSection projectId={projectId} start={start} what={what} />}
                <WhatToEvaluateSection
                  what={what}
                  reading={sentenceReadingOf(form.judge)}
                  endRuleIssues={form.issues.endRule}
                  unreadNames={unreadVariablesOf({ judge: form.judge, variables: form.variables })}
                />
                {hasKeptConditions(form.conditions) && (
                  <OnlyWhenConditions
                    conditions={form.conditions.conditions}
                    onChange={form.setConditions}
                    issue={issues.conditions}
                    apply={conditionsApplyOf({ origin, isBatch: what.isBatch })}
                  />
                )}
                <SectionRule />
                <HowToJudgeSection
                  projectId={projectId}
                  judge={form.judge}
                  onChange={form.setJudge}
                  defaultModel={form.defaultModel}
                  variables={form.variables}
                  ownInputs={form.ownInputs}
                  issues={issues.judge}
                  savedNote={form.keepsEvaluator ? edit?.judgeReadOnlyReason : undefined}
                  uses={pickedUses}
                  isBatch={what.isBatch}
                  modelPrice={modelPriceOf({ estimate, engine: running.engine })}
                />
                <SectionRule />
                <WhenItRunsSection
                  sample={form.sample}
                  onSampleChange={form.setSample}
                  sampleError={issues.sample}
                  batchItems={batchItemsOf(what)}
                  batchLimitNote={batchLimitNoteFor({ what, estimate })}
                  batchOverlapNote={batchOverlapNoteFor(what)}
                  followUps={
                    hasFollowUps ? (
                      <LentFollowUpActions
                        projectId={projectId}
                        monitorId={origin?.monitor.id}
                        registerSave={followUps.register}
                        showIssues={form.hasAttempted}
                        onBlockedChange={followUps.setBlocked}
                        onChangedChange={followUps.setChanged}
                        isBatch={what.isBatch}
                        scoreRange={scoreRangeOf(running)}
                        answers={answersOf(running)}
                      />
                    ) : undefined
                  }
                />
              </VStack>
            </Box>
            <Box overflowY="auto" minHeight={0} bg="bg.subtle" paddingX={5} paddingY={3}>
              <TestItPanel
                run={test.run}
                rows={test.rows}
                preview={test.preview}
                hasNoConversationIds={test.hasNoConversationIds}
                hasUnreadImages={test.hasUnreadImages}
                reads={test.reads}
                canViewCost={canViewCost}
                blockedReason={test.runBlockedReason}
                reading={readingOf(running)}
                judgedOn={judgedOnOf({ judge: running, statement: what.statement })}
                statement={what.statement}
                onRun={test.onRun}
                onRunOne={test.onRunOne}
                backtest={{
                  projectId,
                  draft: test.draft,
                  variables: form.variables,
                  optionalVariables: optionalInputsOf({
                    ownInputs: form.ownInputs,
                    judge: form.judge,
                  }),
                  blockedReason: test.blockedReason,
                  canViewCost,
                  monitorId: origin?.monitor.id,
                  estimate: testEstimate,
                  noun: test.noun,
                }}
              />
            </Box>
          </Grid>
          <CostStrip
            estimate={estimate}
            promptCacheShare={promptCacheShare}
            dailyCap={
              // A deterministic evaluation calls no model, so it has no spend to cap (ADR-247).
              running.engine === "query"
                ? undefined
                : {
                    value: form.dailyCap,
                    onChange: form.setDailyCap,
                    error: issues.dailyCap,
                    isWorkflow: picked?.type === "workflow",
                    isUnpriced: isUnpricedJudge({ estimate, engine: running.engine }),
                  }
            }
          />
        </Flex>

        {form.keepsEvaluator && origin?.evaluatorId && (
          <VersionDialogs
            projectId={projectId}
            evaluatorId={origin.evaluatorId}
            form={form}
            nextVersion={versions.latest === null ? null : versions.latest + 1}
            isVersionOpen={isVersionOpen}
            onVersionClose={() => setIsVersionOpen(false)}
            isHistoryOpen={isHistoryOpen}
            onHistoryClose={() => setIsHistoryOpen(false)}
            uses={usesVersionOf({ form, versions })}
          />
        )}
      </Box>
    </UpstreamEvaluationsProvider>
  );
}
