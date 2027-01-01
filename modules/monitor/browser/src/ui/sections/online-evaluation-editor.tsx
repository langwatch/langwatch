/**
 * The online evaluation editor, new or existing: the name and Save in the header; What to
 * evaluate, How to judge and When it runs on the left; Test it on the right; the cost strip with
 * the daily cap at the foot.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import { UnsavedChangesGuard } from "@langwatch/browser-host/unsaved-changes-guard";
import { PageLayout } from "@langwatch/design-system/page-layout";
import { Alert, Box, Flex, Grid, HStack, Text, VStack } from "@langwatch/design-system/primitives";
import { isLangWatchDecisionModelId } from "@langwatch/model-provider-contract";
import {
  callsNoModel,
  hasModelCalls,
  describeBatchLimit,
  describeBatchOverlap,
  isExactCheck,
  judgeRunOf,
  sentenceReadingOf,
  sentSampleOf,
  unreadVariablesOf,
  withVariableRead,
} from "@langwatch/monitor-contract/draft";
import { History } from "lucide-react";
import { useRef, useState } from "react";

import { type LangyMark, langyMarksOf } from "../../behavior/langy/langy-marks.ts";
import { useLangyEdit } from "../../behavior/langy/use-langy-edit.ts";
import { useLangyMonitorActions } from "../../behavior/langy/use-langy-monitor-actions.ts";
import {
  LentFollowUpActions,
  useFollowUpSave,
  useHasLentFollowUpActions,
} from "../../behavior/lent-follow-up.tsx";
import { useEvaluationDraft } from "../../behavior/open-drafts.store.ts";
import { queryFixesOf } from "../../behavior/query-fixes.ts";
import { scrollToFirstIssue } from "../../behavior/scroll-to-first-issue.ts";
import { useAutoPausedPlan } from "../../behavior/use-auto-paused-plan.ts";
import { useEvaluatorSharers } from "../../behavior/use-evaluator-sharers.ts";
import { useEvaluatorVersions } from "../../behavior/use-evaluator-versions.ts";
import { useEvaluatorsLeft, type EvaluatorsLeft } from "../../behavior/use-evaluators-left.ts";
import { useFollowedElsewhere } from "../../behavior/use-followed-elsewhere.ts";
import { modelPriceOf, useJudgeEstimate } from "../../behavior/use-judge-estimate.ts";
import { useListedImages } from "../../behavior/use-listed-images.ts";
import { useMissingConversationIds } from "../../behavior/use-missing-conversation-ids.ts";
import type { CostEstimate } from "../../behavior/use-online-evaluation-estimate.ts";
import {
  useOnlineEvaluationForm,
  type OnlineEvaluationForm,
} from "../../behavior/use-online-evaluation-form.ts";
import { useOnlineEvaluationPreview } from "../../behavior/use-online-evaluation-preview.ts";
import { useOnlineEvaluationTest } from "../../behavior/use-online-evaluation-test.ts";
import { usePickedTraces } from "../../behavior/use-picked-traces.ts";
import { usePiiPriceConfirm } from "../../behavior/use-pii-price-confirm.ts";
import { usePromptCacheShare } from "../../behavior/use-prompt-cache-share.ts";
import { useTestReads } from "../../behavior/use-test-reads.ts";
import { useUnsavedChanges } from "../../behavior/use-unsaved-changes.ts";
import {
  UpstreamEvaluationsProvider,
  useUpstreamEvaluationChoices,
} from "../../behavior/use-upstream-evaluations.ts";
import { useWhatToEvaluate, type WhatToEvaluate } from "../../behavior/use-what-to-evaluate.ts";
import { useWidenedTest } from "../../behavior/use-widened-test.ts";
import { judgeModelNameOf } from "../../model/decision-models.ts";
import { runsOnExamples } from "../../model/judge-examples.ts";
import { verdictReadingOf } from "../../model/judge-verdict.ts";
import { type MonitorFailureNotice, useMonitorHost } from "../../model/monitor-host.ts";
import { testBatchLineOf } from "../../model/online-evaluation-batch-words.ts";
import {
  sharedEvaluatorNoteOf,
  type EditContext,
  type EditOrigin,
} from "../../model/online-evaluation-edit.ts";
import { hasIssues } from "../../model/online-evaluation-form-issues.ts";
import { checkedVariablesOf } from "../../model/online-evaluation-given.ts";
import { judgedOnOf } from "../../model/online-evaluation-judged-on.ts";
import type { MatchedItems } from "../../model/online-evaluation-langy-edit.ts";
import { openedEvaluationOf } from "../../model/online-evaluation-opened-draft.ts";
import { optionalInputsOf } from "../../model/online-evaluation-own-inputs.ts";
import {
  checkedConditionsOf,
  conditionsApplyOf,
  hasKeptConditions,
} from "../../model/online-evaluation-preconditions.ts";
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
import { pickedPlanLineOf } from "../../model/picked-test-traces.ts";
import { SpendingPlanProvider } from "../../model/spending-limit-context.ts";
import { CostStrip } from "../blocks/cost-strip.tsx";
import { OnlyWhenConditions } from "../blocks/only-when-conditions.tsx";
import { SaveVersionDialog } from "../blocks/save-version-dialog.tsx";
import { EditableName } from "../elements/editable-name.tsx";
import { EditorCrumbs } from "../elements/editor-crumbs.tsx";
import { LangyLight } from "../elements/langy-light.tsx";
import { SaveIssues } from "../elements/save-issues.tsx";
import { SectionRule } from "../elements/section-rule.tsx";
import { EditorTour } from "./editor-tour.tsx";
import { HowToJudgeSection } from "./how-to-judge.tsx";
import { PiiPriceDialog } from "./pii-price-dialog.tsx";
import { SavePiiVersionDialog } from "./save-pii-version-dialog.tsx";
import { TemplateSpanPicker } from "./template-span-picker.tsx";
import { type ListedRow, TestItPanel, type TestPreview } from "./test-it-panel.tsx";
import { type UsesVersion, VersionHistoryDialog } from "./version-history-dialog.tsx";
import { WhatToEvaluateSection } from "./what-to-evaluate.tsx";
import { WhenItRunsSection } from "./when-it-runs.tsx";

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

/** The evaluator an edit goes on writing to; none for a new one. */
function keptEvaluatorIdOf({
  form,
  edit,
}: {
  form: OnlineEvaluationForm;
  edit: EditContext | undefined;
}): string | undefined {
  return form.keepsEvaluator ? edit?.origin.evaluatorId : undefined;
}

/** The version of a picked evaluator that runs, and what picks another one. */
function usesVersionOf({
  form,
  versions,
}: {
  form: OnlineEvaluationForm;
  versions: ReturnType<typeof useEvaluatorVersions>;
}): UsesVersion {
  return {
    value: form.label,
    onChange: form.setLabel,
    labels: versions.labels,
    latestVersion: versions.latest,
  };
}

type PreviewedTraces = Extract<TestPreview, { status: "ready" }>["traces"];

/**
 * What Test it lists before a run: nothing until the query parses, then the query's matches.
 * Matches already read stay listed when a later read fails; with none, the failure offers Retry.
 */
function previewOf({
  parses,
  traces,
  previous,
  isError,
  retry,
}: {
  parses: boolean;
  traces: PreviewedTraces | undefined;
  /** The matches of the range or query before, shown until these are read. */
  previous: PreviewedTraces | undefined;
  isError: boolean;
  retry: () => void;
}): TestPreview {
  if (!parses) return { status: "idle" };
  if (traces) return { status: "ready", traces };
  if (isError) return { status: "failed", retry };
  return { status: "loading", ...(previous?.length ? { previous } : {}) };
}

/** The scores a score judge answers with; undefined for any other result or engine. */
function scoreRangeOf(judge: OnlineEvaluationForm["judge"]) {
  const isJudge = judge.engine === "llm_judge" || judge.engine === "decision";
  if (!isJudge || judge.resultType !== "score") return undefined;
  return { min: judge.scoreMin, max: judge.scoreMax };
}

type EstimatedDraft = Extract<CostEstimate, { status: "estimated" }>["estimate"];

/** Whether results carry a score or a pass or fail; undefined for an engine that may do either. */
function answersOf(judge: OnlineEvaluationForm["judge"]): "score" | "verdict" | undefined {
  if (judge.engine === "query") return judge.query.resultType === "score" ? "score" : "verdict";
  if (isExactCheck(judge.engine)) return "verdict";
  const isJudge = judge.engine === "llm_judge" || judge.engine === "decision";
  if (!isJudge) return undefined;
  return judge.resultType === "score" ? "score" : "verdict";
}

/** What the cost strip counted, for the row under Langy's statement; none when it could not. */
function matchedItemsOf(estimate: CostEstimate): MatchedItems | undefined {
  if (estimate.status === "estimated") return estimate.estimate.matched;
  if (estimate.status === "counting") return estimate.kept?.matched ?? "counting";
  return estimate.status === "waiting" ? "counting" : undefined;
}

/**
 * A call's price for Test it. An own decision model's provider bills its calls and a skipped call
 * costs nothing, so nothing is said of either; any other call is billed at a price not known here.
 */
function pricedAs({
  costPerCallUsd,
  detail,
  judge,
}: Pick<EstimatedDraft, "costPerCallUsd"> &
  Pick<EstimatedDraft["pricing"], "detail"> & {
    judge: OnlineEvaluationForm["judge"];
  }): TestEstimate {
  if (costPerCallUsd !== null) return { costPerCallUsd };
  const isOwnModel =
    judge.engine === "decision" && !isLangWatchDecisionModelId(judge.decisionModel);
  return isOwnModel || detail === "hosted_off" ? {} : { isUnpriced: true };
}

/** What the cost strip counted, as Test it reuses it: its match count and the engine's price. */
function testEstimateOf({
  estimate,
  judge,
}: {
  estimate: CostEstimate;
  judge: OnlineEvaluationForm["judge"];
}): TestEstimate {
  if (estimate.status !== "estimated") return {};
  const { matched, window, costPerCallUsd, pricing } = estimate.estimate;
  const isWholeCount = window.days === 7 && !matched.isAtLeast;
  const isPriced = estimate.engine === judge.engine && !estimate.withheld;
  return {
    ...(isWholeCount ? { matchedPerDay: matched.perDay } : {}),
    ...(isPriced ? pricedAs({ costPerCallUsd, detail: pricing.detail, judge }) : {}),
  };
}

/** The project's evaluator the evaluation runs as it is, once one is picked. */
function pickedEvaluatorOf({ engine, saved }: OnlineEvaluationForm["judge"]) {
  return engine === "specialised" ? saved : null;
}

/** The labels that point at a version; undefined until they are read, or when they cannot be. */
function knownLabelsOf({ labels, isRead, isFailed }: ReturnType<typeof useEvaluatorVersions>) {
  return isRead && !isFailed ? labels.map((row) => row.label) : undefined;
}

/** The versions of the evaluator the edit opened, and of the one picked. */
type RunVersions = Record<"kept" | "picked", ReturnType<typeof useEvaluatorVersions>>;

/** Whether the version a save runs holds examples to name; older servers refuse the field. */
function isTaughtBy({
  form,
  versions,
  origin,
}: {
  form: OnlineEvaluationForm;
  versions: RunVersions;
  origin: EditOrigin | undefined;
}): boolean {
  const { label, keepsEvaluator } = form;
  if (!keepsEvaluator) return runsOnExamples({ ...versions.picked, label });
  const opened = origin?.judge.examples ?? [];
  return opened.length > 0 || runsOnExamples({ ...versions.kept, label });
}

type EditorDraft = Parameters<ReturnType<typeof useOnlineEvaluationTest>["rowsOf"]>[0];

/** The evaluation as Test it runs it, and the same one before unsaved examples stand in. */
function testDraftsOf({
  form,
  versions,
  origin,
  asks,
}: {
  form: OnlineEvaluationForm;
  versions: RunVersions;
  origin: EditOrigin | undefined;
  asks: Pick<EditorDraft, "statement" | "level" | "schedule" | "preconditions">;
}) {
  const picked = pickedEvaluatorOf(form.judge);
  const evaluatorId = form.keepsEvaluator ? origin?.evaluatorId : picked?.id;
  const isTaught = isTaughtBy({ form, versions, origin });
  const draft = {
    ...asks,
    write: form.write,
    mappings: form.ownInputs?.mappings,
    workflowId: picked?.workflowId ?? undefined,
    evaluatorId,
    examplesOf: evaluatorId && isTaught ? { evaluatorId, label: form.label } : undefined,
  };
  // Examples changed and not saved yet are the draft's own, so the test reads those.
  const usesOwnExamples = form.keepsEvaluator && form.isExamplesChanged;
  return { draft, tested: usesOwnExamples ? { ...draft, examplesOf: undefined } : draft };
}

/** What Test it says of the rows it reads: how many, from when, and how to change them. */
function testReadsShownOf({
  what,
  picks,
  byHand,
  estimate,
  engine,
  preview,
  answered,
  judgedWindow,
  noun,
  widen,
}: {
  what: WhatToEvaluate;
  picks: ReturnType<typeof useTestReads>;
  byHand: ReturnType<typeof usePickedTraces>;
  estimate: TestEstimate;
  engine: OnlineEvaluationForm["judge"]["engine"];
  preview: ReturnType<typeof useOnlineEvaluationPreview>["data"];
  /** How many rows the read on screen answered with; undefined while another is read. */
  answered: number | undefined;
  /** The window the finished batch run judged. */
  judgedWindow: Readonly<{ from: string; to: string }> | undefined;
  noun: string;
  widen: ReturnType<typeof useWidenedTest>;
}) {
  const { range } = picks;
  const schedule = what.isBatch ? what.schedule : undefined;
  const window = judgedWindow ?? preview?.window;
  const listed = preview?.traces.length ?? 0;
  const counted = { listed, checkedMatches: preview?.checkedMatches };
  const isLatestBatch =
    schedule !== undefined && (byHand.reads ?? picks.reads).window === undefined;
  return {
    controls: {
      range,
      onRangeChange: picks.setRange,
      // Topics are found over the whole range, so there is no number of examples to pick.
      ...(engine === "topics" ? {} : { count: picks.count }),
      onCountChange: picks.setCount,
      hasLatestBatch: what.isBatch,
      noun,
    },
    batchLine:
      isLatestBatch && window
        ? testBatchLineOf({ window, timeZone: schedule.timezone })
        : undefined,
    planLine: byHand.isOn
      ? pickedPlanLineOf({ listed, estimate })
      : testPlanLineOf({ ...counted, hasMore: preview?.hasMore ?? false, range, estimate }),
    checkedWords: testCheckedWordsOf(counted),
    cutNote: byHand.isOn ? undefined : testCutNoteOf(preview?.cutToDays),
    picking: byHand.picking,
    leftOutNote: byHand.leftOutNoteOf(answered),
    widen,
  };
}

/** Test it for the editor: the run, why it cannot start, and how to start it. */
function useEditorTest({
  projectId,
  what,
  form,
  estimate,
  uses,
  versions,
  origin,
}: {
  projectId: string;
  what: WhatToEvaluate;
  form: OnlineEvaluationForm;
  estimate: TestEstimate;
  /** The version of the evaluator picked that a save runs. */
  uses: UsesVersion;
  versions: RunVersions;
  /** The saved evaluation an edit opened, whose evaluator it may go on running. */
  origin: EditOrigin | undefined;
}) {
  const test = useOnlineEvaluationTest({ projectId, monitorId: origin?.monitor.id });
  const picks = useTestReads({ isBatch: what.isBatch });
  const level = what.savedLevel;
  const schedule = what.isBatch ? what.schedule : undefined;
  const byHand = usePickedTraces({
    what,
    isTopics: form.judge.engine === "topics",
    leaveBatch: leaveBatchOf(what),
  });
  const reads = byHand.reads ?? picks.reads;
  const parses =
    what.isConfirmed && (byHand.isOn ? byHand.statement !== undefined : picks.issue === undefined);
  // Traces picked by hand are judged whether or not they meet the evaluation's conditions.
  const preconditions = byHand.isOn
    ? undefined
    : checkedConditionsOf({ kept: form.conditions, isBatch: what.isBatch });
  const statement = byHand.statement ?? what.sentStatement;
  // With nothing for the judge to read the listing is refused; How to judge says what is missing.
  const isRead = form.ownInputs !== undefined || form.variables.length > 0;
  const listing = {
    projectId,
    statement,
    level,
    schedule,
    ownInputs: form.ownInputs,
    preconditions,
    ...reads,
    parses: parses && isRead,
  };
  const preview = useOnlineEvaluationPreview({ ...listing, keepsPrevious: true });
  // While another range or query is read, `data` is still the answer to the one before.
  const answer = preview.isPlaceholderData ? undefined : preview.data;
  const hasNoConversationIds = useMissingConversationIds({
    projectId,
    picks,
    isListEmpty: !byHand.isOn && level === "conversation" && answer?.traces.length === 0,
  });
  const itemsNoun = batchItemsOf(what) ?? (level === "conversation" ? "conversations" : "traces");
  const widen = useWidenedTest({
    listing,
    what,
    noun: itemsNoun,
    preview: answer,
    isSkipped: hasNoConversationIds || byHand.isOn,
    picks,
  });
  const { engine } = judgeRunOf(form.judge);
  const hasUnreadImages = useListedImages({
    projectId,
    traceIds: preview.data?.traces.map((trace) => trace.traceId) ?? [],
    window: reads.window,
    readsText: !what.isBatch && (engine === "llm_judge" || engine === "decision"),
  });
  const picked = pickedEvaluatorOf(form.judge);
  const blockedReason =
    testBlockedReason({
      isQueryConfirmed: what.isConfirmed,
      hasJudgeIssues: form.issues.judge.length > 0,
    }) ?? (picked ? versionBlockedReason({ version: picked.version, uses }) : undefined);
  const { draft, tested } = testDraftsOf({
    form,
    versions,
    origin,
    asks: { statement, level, schedule, preconditions },
  });
  const listed = previewOf({
    parses: parses && isRead,
    traces: answer?.traces,
    previous: preview.data?.traces,
    isError: preview.isError,
    retry: () => void preview.refetch(),
  });
  const input = { draft: tested, reads };
  const run = test.runFor(input);
  const rows = test.rowsOf(tested);
  const isAnswered =
    run.status === "done" || Object.values(rows).some(({ status }) => status === "done");
  return {
    run,
    rows,
    budgetStop: isAnswered ? test.budgetStopOf(tested) : undefined,
    preview: listed,
    hasMore: preview.data?.hasMore ?? false,
    runsWith: {
      reads,
      version: picked?.version,
      examplesOf: tested.examplesOf,
      examples: form.judge.examples.map(({ annotationId }) => annotationId),
    },
    hasNoConversationIds,
    hasUnreadImages,
    reads: testReadsShownOf({
      what,
      picks,
      byHand,
      estimate,
      engine: form.judge.engine,
      preview: preview.data,
      answered: answer?.traces.length,
      judgedWindow: run.status === "done" ? run.result.window : undefined,
      noun: itemsNoun,
      widen,
    }),
    blockedReason,
    runBlockedReason: blockedReason ?? (byHand.isOn ? byHand.blockedReason : picks.issue),
    // Listed rows run side by side; a batch is judged as one window, so it runs whole.
    onRun: () =>
      void (!what.isBatch && listed.status === "ready" && listed.traces.length > 0
        ? test.startAll(input, listed.traces)
        : test.start(input)),
    onRunOne: (row: ListedRow) => void test.startOne(input, row),
    // A dataset run reads rows of its own, so the picked traces leave its query alone.
    datasetDraft: {
      ...draft,
      statement: what.sentStatement,
      preconditions: checkedConditionsOf({ kept: form.conditions, isBatch: what.isBatch }),
    },
  };
}

function EditorHeader({
  listHref,
  form,
  isEdit,
  hasHistory,
  evaluatorsLeft,
  nameError,
  nameMark,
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
  nameMark: LangyMark;
  onHistory: () => void;
  onSave: () => void;
}) {
  return (
    <PageLayout.Header>
      <EditorCrumbs
        links={[
          { href: listHref, label: "Online evaluations" },
          ...(isEdit ? [] : [{ href: `${listHref}/templates`, label: "New online evaluation" }]),
        ]}
      >
        <LangyLight mark={nameMark} label="name" testId="langy-name">
          <EditableName
            name={form.name}
            onChange={form.setName}
            nameError={nameError}
            placeholder="Name this evaluation"
          />
        </LangyLight>
      </EditorCrumbs>
      <HStack gap={1}>
        {evaluatorsLeft && !form.reusesEvaluator && (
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
  versions,
}: {
  projectId: string;
  evaluatorId: string;
  uses: UsesVersion;
  versions: ReturnType<typeof useEvaluatorVersions>;
  form: OnlineEvaluationForm;
  nextVersion: number | null;
  isVersionOpen: boolean;
  onVersionClose: () => void;
  isHistoryOpen: boolean;
  onHistoryClose: () => void;
}) {
  const canMoveLabel = useMonitorHost().hasPermission("evaluators:deploy");
  const saveVersion: Parameters<typeof SaveVersionDialog>[0] = {
    open: isVersionOpen,
    onClose: onVersionClose,
    nextVersion,
    examplesWords: form.examplesWords,
    isComparing: form.isReadingLatest,
    label: form.label,
    canMoveLabel,
    isSaving: form.isSaving,
    onSave: (input) => {
      void form.save(input).then((ok) => {
        if (ok) onVersionClose();
      });
    },
  };
  return (
    <>
      {form.judge.engine === "pii" && !form.asksPiiPrice ? (
        <SavePiiVersionDialog
          {...saveVersion}
          projectId={projectId}
          evaluatorId={evaluatorId}
          versions={versions}
        />
      ) : (
        <SaveVersionDialog {...saveVersion} />
      )}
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

/** At batch level, what one batch judges as a plural noun; undefined at the other levels. */
function batchItemsOf(what: WhatToEvaluate): string | undefined {
  if (!what.isBatch) return undefined;
  return what.level === "conversation" ? "conversations" : "traces";
}

/** The press that judges each item as it arrives again, rather than in batches. */
function leaveBatchOf(what: WhatToEvaluate) {
  const items = what.level === "conversation" ? "conversations" : "traces";
  return { label: `Switch to ${items}`, onFix: () => what.setLevel(what.level) };
}

/** Whether this member can have Langy write the query, as the Query tab offers it. */
function canAskLangyOf(host: ReturnType<typeof useMonitorHost>): boolean {
  return host.isEditorEnabled() === true && host.hasPermission("evaluations:manage");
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
  return describeBatchLimit({
    schedule: what.schedule,
    matchedPerDay: estimate.estimate.matched.perDay,
    items,
  });
}

/** What a refused Save says over the form. */
function saveMessageOf(form: OnlineEvaluationForm): string | undefined {
  if (!form.hasAttempted || (form.canSave && !hasIssues(form.issues))) return undefined;
  return form.issues.query ?? "Fix the marked fields to save.";
}

function batchOverlapNoteFor(what: WhatToEvaluate): string | undefined {
  if (!what.isBatch) return undefined;
  return describeBatchOverlap({ schedule: what.schedule, item: what.level });
}

/** Whether Save would go through and needs a yes to the PII price first. */
function asksPrice({
  canSave,
  asksPiiPrice,
}: Pick<ReturnType<typeof useOnlineEvaluationForm>, "canSave" | "asksPiiPrice">): boolean {
  return canSave && asksPiiPrice;
}

type SavePrice = {
  projectId: string;
  form: OnlineEvaluationForm;
  origin: EditContext["origin"] | undefined;
  asked: ReturnType<typeof usePiiPriceConfirm>;
};

function SavePriceDialog(props: SavePrice) {
  return props.asked.pending ? <OpenSavePriceDialog {...props} /> : null;
}

/** Offers to save it switched off, unless the judge this save writes would start elsewhere. */
function OpenSavePriceDialog({ projectId, form, origin, asked }: SavePrice) {
  const writesVersion = form.keepsEvaluator && form.isJudgeChanged;
  const isFollowedElsewhere = useFollowedElsewhere({
    projectId,
    monitorId: origin?.monitor.id,
    evaluatorId: writesVersion ? origin?.evaluatorId : undefined,
  });
  const pending = asked.pending && { ...asked.pending, offersOff: !isFollowedElsewhere };
  return <PiiPriceDialog projectId={projectId} asked={{ ...asked, pending }} />;
}

/** What to know before saving an evaluation set up before this editor. */
function SaveNotes({ notes }: { notes: readonly string[] }) {
  if (notes.length === 0) return null;
  return (
    <Box marginX={3} marginBottom={3}>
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

/** Whether the model picked for an LLM judge has no price: its call is sized, but has no rate. */
function isUnpricedJudge({
  estimate,
  judge,
}: {
  estimate: CostEstimate;
  judge: OnlineEvaluationForm["judge"];
}): boolean {
  if (judge.engine !== "llm_judge" || judge.llmModel === "") return false;
  if (estimate.status !== "estimated" || estimate.withheld) return false;
  const { basis, tokensPerCall } = estimate.estimate.pricing;
  return estimate.engine === "llm_judge" && basis === "unpriced" && tokensPerCall !== null;
}

/** Adds a variable to the prompt; a picked evaluator's prompt is edited where it is saved. */
function readVariableOf({ judge, setJudge }: OnlineEvaluationForm) {
  if (pickedEvaluatorOf(judge)) return undefined;
  return (name: string) => setJudge(withVariableRead({ judge, name }));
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
  const held = useEvaluationDraft({
    projectId,
    monitorId: origin?.monitor.id,
    opens: () => openedEvaluationOf({ projectId, origin, start }),
  });
  const what = useWhatToEvaluate({ projectId, held });
  const langy = useLangyEdit({ what, held, firstTab: "plain" });
  const evaluatorsLeft = useEvaluatorsLeft({ projectId, enabled: !origin });
  const followUps = useFollowUpSave();
  const hasFollowUps = useHasLentFollowUpActions();
  const versions = useEvaluatorVersions({ projectId, evaluatorId: origin?.evaluatorId });
  const isLeavingSaved = useRef(false);
  const leaveTo = (href: string) => {
    isLeavingSaved.current = true;
    host.navigate(href);
  };
  const form = useOnlineEvaluationForm({
    projectId,
    held,
    what,
    origin,
    assignedLabels: knownLabelsOf(versions),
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
  const estimate = useJudgeEstimate({
    projectId,
    judge: form.judge,
    statement: what.sentStatement,
    level: what.savedLevel,
    parses: what.isConfirmed,
    sample: sentSampleOf({ isBatch: what.isBatch, sample: form.sample }),
    preconditions: checkedConditionsOf({ kept: form.conditions, isBatch: what.isBatch }),
  });
  // What the judge is once it runs: a picked evaluator this editor can read is that judge.
  const running = judgeRunOf(form.judge);
  const isJudgeRouted = host.isJudgeRouted() === true;
  const picked = pickedEvaluatorOf(form.judge);
  const pickedVersions = useEvaluatorVersions({ projectId, evaluatorId: picked?.id });
  const pickedUses = usesVersionOf({ form, versions: pickedVersions });
  const testEstimate = testEstimateOf({ estimate, judge: running });
  const test = useEditorTest({
    projectId,
    what,
    form,
    estimate: testEstimate,
    uses: pickedUses,
    versions: { kept: versions, picked: pickedVersions },
    origin,
  });
  const matched = matchedItemsOf(estimate);
  const [isVersionOpen, setIsVersionOpen] = useState(false);
  const piiPrice = usePiiPriceConfirm();
  const isLangyDriving = useLangyMonitorActions({
    projectId,
    origin,
    held,
    what,
    form,
    isSaving: [form.isSaving, isVersionOpen, piiPrice.pending !== null].includes(true),
    matched,
    test: {
      tested: test,
      listed: test.preview,
      hasMore: test.hasMore,
      noun: test.reads.controls.noun,
      estimate: testEstimate,
      blockedReason: test.runBlockedReason,
      runsWith: test.runsWith,
      onRun: test.onRun,
    },
  });
  const marks = langyMarksOf({
    held,
    selection: form.selection,
    origin,
    followExamples: form.followExamples,
  });
  const sharedNote = sharedEvaluatorNoteOf(
    useEvaluatorSharers({
      projectId,
      monitorId: origin?.monitor.id,
      evaluatorId: form.keepsEvaluator && form.isJudgeChanged ? origin?.evaluatorId : undefined,
    }),
  );
  const promptCacheShare = usePromptCacheShare({ projectId, monitorId: origin?.monitor.id });
  const plan = useAutoPausedPlan({ enabled: true });
  const [isHistoryOpen, setIsHistoryOpen] = useState(false);
  const issues = shownIssuesOf({ form, isPicked: Boolean(picked) });
  const formPane = useRef<HTMLDivElement>(null);
  const upstream = useUpstreamEvaluationChoices({ projectId, monitorId: origin?.monitor.id });

  const unsaved = useUnsavedChanges({
    written: form.written,
    persisted: form.persisted,
    hasMore: hasFollowUps && followUps.isChanged,
    isDraftEdited: held.draft.revision > 0,
  });

  const save = () => {
    // The version dialog opens only on a form that can save; otherwise Save marks what is missing.
    if (origin && form.isJudgeChanged && form.canSave) {
      form.refreshLatest();
      setIsVersionOpen(true);
      return;
    }
    void form.save();
    if (!form.canSave || hasIssues(form.issues)) scrollToFirstIssue(formPane.current);
  };
  const onSave = () =>
    piiPrice.ask({
      isPii: asksPrice(form),
      offersOff: true,
      run: (answer) => {
        form.answerPrice(answer);
        save();
      },
    });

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
          nameMark={marks.name}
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
              <SaveIssues message={saveMessageOf(form)} />
              {origin && (
                <SaveNotes notes={[...origin.notes, ...(sharedNote ? [sharedNote] : [])]} />
              )}
              <VStack align="stretch" gap={1.5}>
                {start && <TemplateSpanPicker projectId={projectId} start={start} what={what} />}
                <WhatToEvaluateSection
                  what={what}
                  reading={sentenceReadingOf(form.judge)}
                  endRuleIssues={form.issues.endRule}
                  unreadNames={unreadVariablesOf({ judge: form.judge, variables: form.variables })}
                  onReadVariable={readVariableOf(form)}
                  matched={matched}
                  langy={langy}
                />
                {hasKeptConditions(form.conditions) && (
                  <OnlyWhenConditions
                    kept={form.conditions}
                    onChange={form.setConditions}
                    issue={issues.conditions}
                    apply={conditionsApplyOf({ origin, isBatch: what.isBatch })}
                  />
                )}
                <SectionRule />
                <LangyLight
                  mark={marks.judge}
                  label="how to judge"
                  words="Langy changed how to judge"
                  testId="langy-judge"
                >
                  <HowToJudgeSection
                    projectId={projectId}
                    evaluatorId={keptEvaluatorIdOf({ form, edit })}
                    judge={form.judge}
                    onChange={form.setJudge}
                    onEvaluatorRead={form.readEvaluator}
                    defaultModel={form.defaultModel}
                    variables={checkedVariablesOf({ ...form, isRead: what.isRead })}
                    ownInputs={form.ownInputs}
                    issues={issues.judge}
                    savedNote={form.keepsEvaluator ? edit?.judgeReadOnlyReason : undefined}
                    uses={pickedUses}
                    isBatch={what.isBatch}
                    query={queryFixesOf({ what, langy, canAskLangy: canAskLangyOf(host) })}
                    modelPrice={modelPriceOf({ estimate, engine: running.engine })}
                  />
                </LangyLight>
                <SectionRule />
                <WhenItRunsSection
                  sample={form.sample}
                  onSampleChange={form.setSample}
                  sampleError={issues.sample}
                  sampleMark={marks.sample}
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
                        leaveBatch={leaveBatchOf(what)}
                        scoreRange={scoreRangeOf(running)}
                        answers={answersOf(running)}
                        variables={form.variables}
                      />
                    ) : undefined
                  }
                />
              </VStack>
            </Box>
            <Box overflowY="auto" minHeight={0} bg="bg.subtle" paddingX={5} paddingY={3}>
              <SpendingPlanProvider value={plan}>
                <TestItPanel
                  run={test.run}
                  rows={test.rows}
                  budgetStop={test.budgetStop}
                  preview={test.preview}
                  hasNoConversationIds={test.hasNoConversationIds}
                  hasUnreadImages={test.hasUnreadImages}
                  reads={test.reads}
                  canViewCost={canViewCost}
                  blockedReason={test.runBlockedReason}
                  reading={verdictReadingOf(running)}
                  judgedOn={judgedOnOf({ judge: running, statement: what.statement })}
                  statement={what.statement}
                  onRun={test.onRun}
                  onRunOne={test.onRunOne}
                  backtest={{
                    projectId,
                    draft: test.datasetDraft,
                    variables: form.variables,
                    optionalVariables: optionalInputsOf({
                      ownInputs: form.ownInputs,
                      judge: form.judge,
                    }),
                    blockedReason: test.blockedReason,
                    canViewCost,
                  }}
                  isTopics={form.judge.engine === "topics"}
                />
              </SpendingPlanProvider>
            </Box>
          </Grid>
          <CostStrip
            estimate={estimate}
            hasModelCalls={hasModelCalls(running)}
            modelName={judgeModelNameOf({ judge: running, isJudgeRouted })}
            promptCacheShare={promptCacheShare}
            dailyCap={
              // An exact check calls no model, so it has no spend to cap (ADR-247).
              callsNoModel(running)
                ? undefined
                : {
                    value: form.dailyCap,
                    onChange: form.setDailyCap,
                    error: issues.dailyCap,
                    mark: marks.dailyCap,
                    isWorkflow: picked?.type === "workflow",
                    isUnpriced: isUnpricedJudge({ estimate, judge: running }),
                  }
            }
          />
        </Flex>

        <EditorTour isNew={!origin} isLangyDriving={isLangyDriving} />
        <SavePriceDialog projectId={projectId} form={form} origin={origin} asked={piiPrice} />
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
            versions={versions}
          />
        )}
      </Box>
    </UpstreamEvaluationsProvider>
  );
}
