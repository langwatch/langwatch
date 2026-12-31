import {
  type JudgeExample,
  type JudgeExamplesChange,
  judgeExamplesOf,
} from "@langwatch/evaluator-contract";
/**
 * The editor's form beyond What to evaluate: name, How to judge, sample, daily cap, version and
 * Save. A new evaluation saves its evaluator, then the online evaluation; an edit appends an
 * evaluator version only when How to judge changed, as the query is not versioned with it.
 * @see modules/monitor/specs/online-evaluation-editor-how-to-judge.feature
 */
import type { PiiPriceAnswer } from "@langwatch/monitor-client";
import {
  acceptEvaluator,
  acceptQuery,
  codeInputsOf,
  editJudge,
  type EditorDraft,
  type EndRuleIssues,
  fillModel,
  hasEndRuleIssues,
  hasModelCalls,
  isSameJudge,
  type JudgeDraft,
  judgeIssuesOf,
  judgeOverSelection,
  judgeRunOf,
  type JudgeWrite,
  judgeWriteOf,
  type KeptCondition,
  type KeptConditions,
  type NamedExpression,
  type QuerySelection,
  replaceExamples,
  savedCheckTypeOf,
  type SavedEvaluator,
  sentConditionsOf,
  sentDailyCapOf,
  sentSampleOf,
  type SentWhat,
  setConditions,
  setDailyCap,
  setLabel,
  setName,
  setSample,
} from "@langwatch/monitor-contract/draft";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import {
  examplesChangeOf,
  examplesChangeWordsOf,
  goneCorrectionsOf,
  type ExampleEdits,
  NO_EXAMPLE_EDITS,
  rebasedExamplesOf,
  sentExamplesOf,
  updatedExamplesOf,
  withSavedExamples,
  withStoredExamples,
} from "../model/judge-examples.ts";
import {
  asksPiiPriceOnSave,
  versionRunsPiiOf,
  type EditOrigin,
  type SavedMonitor,
} from "../model/online-evaluation-edit.ts";
import {
  keepsEvaluatorOf,
  labelAfterJudge,
  replacesEvaluatorOf,
  targetEvaluatorOf,
} from "../model/online-evaluation-evaluator-target.ts";
import {
  endRuleRefusalOf,
  hasIssues,
  queryRefusalOf,
  type FormIssues,
} from "../model/online-evaluation-form-issues.ts";
import { givenToJudgeOf } from "../model/online-evaluation-given.ts";
import { savedLabelOf } from "../model/online-evaluation-opened-draft.ts";
import type { OwnInputs } from "../model/online-evaluation-own-inputs.ts";
import { keptConditionsIssueOf } from "../model/online-evaluation-preconditions.ts";
import { hasSpanSlot, type TemplateStart } from "../model/online-evaluation-templates.ts";
import { isOlderThanPiiPrice, runsOlderPiiChecks } from "../model/pii-older-checks.ts";
import { piiChecksHavePrice } from "../model/pii-price-words.ts";
import type { DraftStep } from "./langy/langy-marks.ts";
import { monitorApi } from "./monitor-api.ts";
import type { HeldDraft } from "./open-drafts.store.ts";
import { refreshOnlineEvaluationList } from "./refresh-online-evaluation-list.ts";
import { useDefaultJudgeModel, type DefaultJudgeModel } from "./use-default-judge-model.ts";
import { useEvaluatorVersions } from "./use-evaluator-versions.ts";
import { refreshEvaluatorsLeft } from "./use-evaluators-left.ts";
import { useLatestPastLabel } from "./use-latest-past-label.ts";
import { usePiiCheckTerms } from "./use-pii-check-terms.ts";
import { usePiiModelUnavailability } from "./use-pii-redaction.ts";
import type { WhatToEvaluate } from "./use-what-to-evaluate.ts";

/** Where Save stands. */
export type SaveState =
  | Readonly<{ status: "idle" }>
  /** Save was pressed while the query was still being checked; it saves once the check passes. */
  | Readonly<{
      status: "waiting";
      version: SaveVersionInput | undefined;
      /** Whether the member said yes to the PII price before this save. */
      isPriceAnswered: boolean;
    }>
  | Readonly<{ status: "saving" }>
  | Readonly<{ status: "failed" }>;

/** Reports a failed call; `title` is shown whatever the error says. */
type SaveFailed = (error: unknown, fallbackTitle: string, title?: string) => void;

/** What Save would write, as text: the evaluation, and the judge it saves apart from it. */
export type WrittenForm = Readonly<{ evaluation: string; judge: string }>;

export type SaveVersionInput = Readonly<{
  /** Kept on the evaluator version this save appends. */
  message: string;
  /** Moves the label this evaluation uses to the new version. */
  moveLabel: boolean;
}>;

export type OnlineEvaluationForm = Readonly<{
  name: string;
  setName: (name: string) => void;
  judge: JudgeDraft;
  setJudge: (judge: JudgeDraft) => void;
  /** The picked evaluator as it was read again, which is no edit of the member's. */
  readEvaluator: (saved: SavedEvaluator) => void;
  /** Where the model a new LLM judge starts on stands. */
  defaultModel: DefaultJudgeModel;
  variables: readonly string[];
  /** The variables the judge is given, each with what the query reads for it. */
  given: readonly NamedExpression[];
  /** What the judge's text is shown over once the query was read. */
  selection: QuerySelection;
  /** What the saved evaluation reads while its query selects no variable (ADR-274). */
  ownInputs: OwnInputs | undefined;
  /** The share of matches judged, 0 to 1. */
  sample: number;
  setSample: (sample: number) => void;
  dailyCap: string;
  setDailyCap: (text: string) => void;
  /** The deploy label the evaluation follows; undefined follows the latest version. */
  label: string | undefined;
  setLabel: (label: string | undefined) => void;
  /** The conditions an edit kept from its earlier setup; a new evaluation has none. */
  conditions: KeptConditions;
  /** Replaces the kept conditions; an empty list removes the Only when block. */
  setConditions: (conditions: readonly KeptCondition[]) => void;
  issues: FormIssues;
  /** Whether the form itself can save; a refused query alone does not block a retry. */
  canSave: boolean;
  /** Whether a save switches PII detection on, which has a price to say yes to first. */
  asksPiiPrice: boolean;
  /** Whether it is PII detection older than its price that runs without the PII model. */
  runsSimplePiiCheck: boolean;
  /** Whether saving keeps PII detection older than its price, so it can run without a payer. */
  isOlderThanPiiPrice: boolean;
  /** Whether Save was pressed, so issues show from then on. */
  hasAttempted: boolean;
  /** Whether a save writes a version of the evaluator it runs; always true for a new evaluation. */
  isJudgeChanged: boolean;
  /** Whether Save keeps the saved evaluator this one started from, creating none. */
  reusesEvaluator: boolean;
  /** Whether an edit goes on running the evaluator it was saved with; false for a new one. */
  keepsEvaluator: boolean;
  save: (version?: SaveVersionInput) => Promise<boolean>;
  /** What each press of Save got as an answer to the PII price; the save it leads to carries it. */
  answerPrice: (answer: PiiPriceAnswer) => void;
  saveState: SaveState;
  /** Whether a save is writing, or waiting on the query check to write. */
  isSaving: boolean;
  write: JudgeWrite;
  /** What the version a save appends changes of the latest one's examples, in words. */
  examplesWords: string;
  /** Whether the member changed the examples and has not saved them. */
  isExamplesChanged: boolean;
  /** Reads again what a save is compared with, as its dialog opens. */
  refreshLatest: () => void;
  /** Shows the examples of the version the draft runs after a change Langy made or an Undo. */
  followExamples: (step: DraftStep) => void;
  /** Whether that version is being read, so `examplesWords` may be out of date. */
  isReadingLatest: boolean;
  /** What Save would write, less the default model the form filled in by itself. */
  written: WrittenForm;
  /** What this visit's saves already wrote, part by part: a save can stop half way. */
  persisted: Partial<WrittenForm>;
}>;

/** Whether the query's check answered that it cannot be saved, rather than not answering yet. */
export function isQueryWrong(what: WhatToEvaluate): boolean {
  return !what.isConfirmed && ["invalid", "failed", "empty"].includes(what.check.status);
}

/** A statement still being checked is no issue: Save waits for the check instead. */
function queryIssueOf(what: WhatToEvaluate): string | undefined {
  if (hasSpanSlot(what.statement)) return "Pick the span this evaluation reads before saving.";
  return isQueryWrong(what) ? "Fix the query in What to evaluate before saving." : undefined;
}

function issuesOf({
  name,
  what,
  judge,
  variables,
  dailyCapIssue,
  sample,
  savedSample,
  queryRefusal,
  piiUnavailableReason,
  conditions,
}: {
  conditions: KeptConditions;
  name: string;
  what: WhatToEvaluate;
  judge: JudgeDraft;
  variables: readonly string[];
  dailyCapIssue: string | undefined;
  sample: number;
  /** The sample the evaluation was saved with; kept as is, it never blocks a save. */
  savedSample: number | undefined;
  /** What the server refused in this very statement on the last save. */
  queryRefusal: string | undefined;
  /** Why the PII model cannot run for this project, when it cannot. */
  piiUnavailableReason?: string | undefined;
}): FormIssues {
  const endRule = what.savedLevel === "conversation" ? what.endRuleIssues : {};
  return {
    name: name.trim().length === 0 ? "Name this evaluation." : undefined,
    query: queryRefusal ?? queryIssueOf(what),
    endRule: hasEndRuleIssues(endRule) ? endRule : undefined,
    judge: judgeIssuesOf({
      judge,
      variables,
      deterministicIssues: what.deterministicIssues,
      piiUnavailableReason,
      isBatch: what.isBatch,
      expressions: Object.fromEntries(
        what.parts.variables.map((variable) => [variable.name, variable.expression]),
      ),
    }),
    dailyCap: dailyCapIssue,
    // A batch judges every item it matched; its cap bounds what it spends (ADR-261).
    sample:
      what.isBatch || (sample > 0 && sample <= 1) || sample === savedSample
        ? undefined
        : "Sample between 1% and 100% of matches.",
    conditions: keptConditionsIssueOf(conditions),
  };
}

/**
 * The draft fitted to the query read and to the project's default model, as the page shows it.
 * What it corrects is written back before the page is drawn, and is no edit of the member's.
 */
function useFittedDraft({
  projectId,
  held,
  given,
  selection,
}: {
  projectId: string;
  held: HeldDraft<EditorDraft>;
  given: readonly NamedExpression[];
  selection: QuerySelection;
}): { draft: EditorDraft; judge: JudgeDraft; defaultModel: DefaultJudgeModel } {
  const { draft, edit } = held;
  const read = acceptQuery({ draft, given, selection });
  const onQuery = judgeOverSelection({ source: read.form.judge, selection });
  const { defaultModel, model } = useDefaultJudgeModel({
    projectId,
    judge: onQuery,
    enabled: onQuery.engine !== "specialised",
  });
  const fitted = model === undefined ? read : fillModel({ draft: read, model, selection });
  useLayoutEffect(() => {
    // An edit made since this was drawn is fitted when it is drawn itself.
    if (fitted !== draft) edit((now) => (now === draft ? fitted : now));
  });
  const judge = judgeOverSelection({ source: fitted.form.judge, selection });
  return { draft: fitted, judge, defaultModel };
}

/**
 * Save pressed while the query is still being checked waits: it writes once the check accepts the
 * query and the form has no issue over it, and settles false otherwise, so the issue shows then.
 * It also stops when the judge now needs a yes to the PII price: the next Save asks for it.
 */
function useSaveAfterQueryCheck({
  what,
  hasFormIssues,
  needsPriceAnswer,
  saveState,
  setSaveState,
  commit,
}: {
  what: WhatToEvaluate;
  /** Worked out in the same render as `what`, so the confirmed query's variables are read. */
  hasFormIssues: boolean;
  /** Saving the judge as it stands needs a yes to the PII price. */
  needsPriceAnswer: boolean;
  saveState: SaveState;
  setSaveState: (state: SaveState) => void;
  commit: (version: SaveVersionInput | undefined) => Promise<boolean>;
}): (version: SaveVersionInput | undefined) => Promise<boolean> {
  const settleWaiting = useRef<((ok: boolean) => void) | undefined>(undefined);

  useEffect(() => {
    if (saveState.status !== "waiting") return;
    const settle = settleWaiting.current;
    const lacksPriceAnswer = needsPriceAnswer && !saveState.isPriceAnswered;
    if (what.isConfirmed && !hasFormIssues && !lacksPriceAnswer) {
      settleWaiting.current = undefined;
      void commit(saveState.version).then((ok) => settle?.(ok));
    } else if (what.isConfirmed || lacksPriceAnswer || isQueryWrong(what)) {
      settleWaiting.current = undefined;
      setSaveState({ status: "idle" });
      settle?.(false);
    }
  }, [saveState, what, hasFormIssues, needsPriceAnswer, commit, setSaveState]);

  return (version) => {
    // Save asks for the price before it gets here, so a judge that needs a yes has it.
    setSaveState({ status: "waiting", version, isPriceAnswered: needsPriceAnswer });
    return new Promise((resolve) => {
      settleWaiting.current = resolve;
    });
  };
}

/** The judge as the member left it: a model the form filled in by itself is no change of theirs. */
export function withoutFilledModel({
  judge,
  filledModel,
}: {
  judge: JudgeDraft;
  filledModel: string | undefined;
}): JudgeDraft {
  return judge.llmModel === filledModel ? { ...judge, llmModel: "" } : judge;
}

/** Whether Save writes nothing: the form has an issue, or a ticked follow-up action does. */
function isSaveBlocked({
  formIssues,
  isFollowUpBlocked,
}: {
  formIssues: FormIssues;
  isFollowUpBlocked: boolean | undefined;
}): boolean {
  return hasIssues(formIssues) || isFollowUpBlocked === true;
}

/** What a save writes for the judge, and whether that differs from what is saved. */
function judgeSaveOf({
  judge,
  origin,
  start,
  variables,
  savedEvaluatorId,
  writtenExamples,
  appended,
}: {
  judge: JudgeDraft;
  origin: EditOrigin | undefined;
  start: TemplateStart | undefined;
  variables: readonly string[];
  /** The examples as the edit opened or last saved them: a refetch may bring another's. */
  writtenExamples: readonly JudgeExample[];
  /** The evaluator an earlier save of this form created. */
  savedEvaluatorId: string | undefined;
  /** The version a save that stopped half way wrote, which the next one goes on from. */
  appended: AppendedVersion | undefined;
}) {
  const adopted = judge.engine === "specialised" ? (judge.saved ?? undefined) : undefined;
  const keepsEvaluator = keepsEvaluatorOf({ judge, origin });
  // A judge replacing another evaluator starts from none of its settings. One set up before
  // evaluators were saved has no evaluator to replace: its first one keeps its settings.
  const written = keepsEvaluator || origin?.evaluatorId === undefined ? origin : undefined;
  const evaluatorId = written?.evaluatorId ?? savedEvaluatorId;
  const base = origin ? written?.base : start?.reuse?.base;
  const write = judgeWriteOf({ judge, variables, base, evaluatorId });
  if (!origin) {
    return {
      adopted,
      keepsEvaluator,
      write,
      savedWrite: undefined,
      isJudgeChanged: true,
      becomesFixedCheck: false,
    };
  }
  const savedWrite = judgeWriteOf({
    judge: { ...origin.judge, examples: writtenExamples },
    variables: codeInputsOf(origin.base),
    base: origin.base,
    evaluatorId: origin.evaluatorId,
  });
  const heads = appended ? [savedWrite, appended.write] : [savedWrite];
  const isJudgeChanged =
    keepsEvaluator && !adopted && heads.some((head) => !isSameJudge(write, head));
  const isSameCheck =
    write.type === savedWrite.type && write.evaluatorType === savedWrite.evaluatorType;
  const becomesFixedCheck = isJudgeChanged && !hasModelCalls(judge) && !isSameCheck;
  return { adopted, keepsEvaluator, write, savedWrite, isJudgeChanged, becomesFixedCheck };
}

/** What Save would write for the judge, as text: an evaluator picked as it is counts by its id. */
function writtenJudgeOf(input: Parameters<typeof judgeSaveOf>[0]): string {
  const { judge } = input;
  if (judge.engine === "specialised") return JSON.stringify({ evaluatorId: judge.saved?.id });
  return JSON.stringify(judgeSaveOf(input).write);
}

/** The member's edits of the form, each made on the draft as it is at that moment. */
function formEditsOf({
  edit,
  judge,
  selection,
  origin,
  showExamplesAt,
}: {
  edit: HeldDraft<EditorDraft>["edit"];
  /** Shows the examples of the version a label runs, with the member's changes to those held. */
  showExamplesAt: (at: { label: string | undefined; held: readonly JudgeExample[] }) => void;
  /** The judge as the page shows it, which the member edits. */
  judge: JudgeDraft;
  selection: QuerySelection;
  origin: EditOrigin | undefined;
}): Pick<
  OnlineEvaluationForm,
  | "setName"
  | "setJudge"
  | "readEvaluator"
  | "setSample"
  | "setDailyCap"
  | "setLabel"
  | "setConditions"
  | "followExamples"
> {
  return {
    setName: (name) => edit((draft) => setName({ draft, name })),
    setJudge: (next) => {
      edit((draft) =>
        setLabel({
          draft: editJudge({ draft, shown: judge, next, selection }),
          label: labelAfterJudge({ label: draft.form.label, judge, next, origin }),
        }),
      );
      const isBack =
        !keepsEvaluatorOf({ judge, origin }) && keepsEvaluatorOf({ judge: next, origin });
      if (isBack) showExamplesAt({ label: savedLabelOf(origin), held: next.examples });
    },
    readEvaluator: (saved) => edit((draft) => acceptEvaluator({ draft, saved })),
    setSample: (sample) => edit((draft) => setSample({ draft, sample })),
    setDailyCap: (dailyCap) => edit((draft) => setDailyCap({ draft, dailyCap })),
    setLabel: (label) => {
      edit((draft) => setLabel({ draft, label }));
      if (keepsEvaluatorOf({ judge, origin })) showExamplesAt({ label, held: judge.examples });
    },
    followExamples: ({ before, after }) => {
      const { judge: source, label } = after.form;
      const isKept = keepsEvaluatorOf({ judge: source.judge, origin });
      const wasKept = keepsEvaluatorOf({ judge: before.form.judge.judge, origin });
      if (!isKept || (wasKept && before.form.label === label)) return;
      showExamplesAt({ label, held: source.judge.examples });
    },
    setConditions: (conditions) =>
      edit((draft) => setConditions({ draft, conditions: { kind: "list", conditions } })),
  };
}

/**
 * The examples as the edit opened, last saved, or found them on the label picked since, and the
 * version they are of. A save drops the ones it did not write.
 */
function useWrittenExamples({
  projectId,
  origin,
  edit,
}: {
  projectId: string;
  origin: EditOrigin | undefined;
  edit: HeldDraft<EditorDraft>["edit"];
}) {
  const [written, setWritten] = useState<{
    examples: readonly JudgeExample[];
    version: number | undefined;
    /** What the member changed while another version was shown. */
    edits: ExampleEdits;
  }>(() => ({
    examples: origin?.judge.examples ?? [],
    version: origin?.monitor.evaluator?.version ?? undefined,
    edits: NO_EXAMPLE_EDITS,
  }));
  const { versions, labels, latest } = useEvaluatorVersions({
    projectId,
    evaluatorId: origin?.evaluatorId,
  });
  // Test it, the save and the evaluation then all read the same examples.
  const showExamplesAt = ({
    label,
    held,
  }: {
    label: string | undefined;
    held: readonly JudgeExample[];
  }) => {
    const version = labels.find((row) => row.label === label)?.version ?? latest;
    const row = versions.find((it) => it.version === version);
    if (!row) return;
    const to = judgeExamplesOf(row.engine);
    const { examples, edits } = rebasedExamplesOf({
      held,
      from: written.examples,
      to,
      edits: written.edits,
    });
    edit((draft) => replaceExamples({ draft, examples }));
    setWritten({ examples: to, version: row.version, edits });
  };
  const settleExamples = ({
    ok,
    judge,
    write: sent,
    stores,
  }: {
    ok: boolean;
    judge: JudgeDraft;
    write: JudgeWrite;
    /** The judge as each part of the save stored it. */
    stores: readonly (Readonly<{ write: JudgeWrite }> | undefined)[];
  }) => {
    const stored = stores.find(Boolean)?.write;
    if (!ok && !stored) return;
    const write = stored ?? sent;
    if (ok) {
      const examples = judgeExamplesOf(write.engine);
      setWritten((held) => ({ ...held, examples, edits: NO_EXAMPLE_EDITS }));
    }
    edit((draft) => {
      const { examples } = withSavedExamples({
        judge: draft.form.judge.judge,
        saved: judge,
        write,
      });
      return replaceExamples({ draft, examples });
    });
  };
  return { written, showExamplesAt, settleExamples };
}

/** Takes the examples whose correction is gone out of the draft, once a save is refused. */
function useGoneCorrections({
  projectId,
  edit,
}: {
  projectId: string;
  edit: HeldDraft<EditorDraft>["edit"];
}): (error: unknown) => void {
  const utils = monitorApi.useUtils();
  return (error) => {
    const gone = goneCorrectionsOf(error);
    if (gone.length === 0) return;
    edit((draft) => {
      const { examples } = draft.form.judge.judge;
      const left = examples.filter(({ annotationId }) => !gone.includes(annotationId));
      return replaceExamples({ draft, examples: left });
    });
    void utils.evaluationReviews.getCorrections.invalidate({ projectId });
  };
}

/** What a save changes of the judge's examples, against the version it appends to. */
function useExamplesOfSave({
  projectId,
  origin,
  label: picked,
  keepsEvaluator,
  shown,
  appended,
  savedWrite,
  write,
  isJudgeChanged,
  onFailed,
}: {
  projectId: string;
  origin: EditOrigin | undefined;
  /** The label picked, which a kept evaluator is followed by. */
  label: string | undefined;
  keepsEvaluator: boolean;
  /** The version whose examples are shown. */
  shown: number | undefined;
  /** The version an earlier save already appended, which this one goes on from. */
  appended: AppendedVersion | undefined;
  savedWrite: JudgeWrite | undefined;
  write: JudgeWrite;
  /** A judge left as it was appends no version, so nothing is read. */
  isJudgeChanged: boolean;
  onFailed: SaveFailed;
}) {
  const label = keepsEvaluator ? picked : undefined;
  const pastLabel = useLatestPastLabel({ projectId, origin, label, shown });
  const pastLatest = appended ? undefined : pastLabel.latest;
  const appendsTo = appended?.write ?? pastLatest ?? savedWrite;
  // An example the member never saw is not theirs to remove: added since, it stays.
  const shownIds = judgeExamplesOf(savedWrite?.engine).map(({ annotationId }) => annotationId);
  const past = { known: new Set([...pastLabel.known, ...shownIds]) };
  const change = examplesChangeOf({
    from: appendsTo,
    to: write,
    ...(pastLatest ? { past } : {}),
  });
  const memberChange = examplesChangeOf({ from: savedWrite, to: write });
  /** The change against the version that is latest by now; none once that cannot be read. */
  const readChange = async (): Promise<JudgeExamplesChange | undefined> => {
    if (!isJudgeChanged || appended) return change;
    try {
      const latest = await pastLabel.readLatest();
      return latest
        ? examplesChangeOf({ from: latest, to: write, past })
        : examplesChangeOf({ from: savedWrite, to: write });
    } catch (error) {
      onFailed(error, "Couldn't read the evaluator's latest version");
      return undefined;
    }
  };
  return {
    change,
    readChange,
    words: examplesChangeWordsOf({
      change,
      updated: updatedExamplesOf({ from: appendsTo, to: write }),
      against: pastLatest?.version,
    }),
    // Until the whole edit is saved, the version that runs may not hold what the editor shows.
    isChanged: !!appended || sentExamplesOf(memberChange).examples !== undefined,
    refreshLatest: pastLabel.refresh,
    isReading: isJudgeChanged && !appended && pastLabel.isReading,
  };
}

export function useOnlineEvaluationForm({
  projectId,
  held,
  what,
  origin,
  assignedLabels,
  start: openedStart,
  onSaved,
  onFailed,
  isFollowUpBlocked,
}: {
  projectId: string;
  /** The draft the form edits; `what` is its query as read. */
  held: HeldDraft<EditorDraft>;
  what: WhatToEvaluate;
  origin?: EditOrigin | undefined;
  /** The saved evaluator's labels that point at a version; undefined while they are not known. */
  assignedLabels?: readonly string[] | undefined;
  /** The template a new evaluation starts from; its save records the template (ADR-265). */
  start?: TemplateStart | undefined;
  /** A ticked follow-up action misses its destination: Save marks it and writes nothing. */
  isFollowUpBlocked?: boolean;
  /** Save stays busy until what it returns settles: the follow-up actions save inside it. */
  onSaved: (saved: {
    monitorId: string;
    isNew: boolean;
    version: number | null;
  }) => void | Promise<void>;
  onFailed: SaveFailed;
}): OnlineEvaluationForm {
  const monitor = origin?.monitor;
  // The start as it opened: a refetch of its evaluator must not part it from the judge held here.
  const [start] = useState(openedStart);
  const [hasAttempted, setHasAttempted] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>({ status: "idle" });
  const givenAnswer = useRef<PiiPriceAnswer>({});
  // A new evaluation whose evaluator saved and whose online evaluation did not keeps that
  // evaluator, so pressing Save again does not write a second one.
  const [savedEvaluator, setSavedEvaluator] = useState<WrittenEvaluator | undefined>(undefined);
  // An edit whose version was appended and whose save then failed does not append a second one.
  const [appended, setAppended] = useState<AppendedVersion | undefined>(undefined);
  const [persisted, setPersisted] = useState<Partial<WrittenForm>>({});
  const {
    written: { examples: writtenExamples, version: shown },
    showExamplesAt,
    settleExamples,
  } = useWrittenExamples({ projectId, origin, edit: held.edit });
  const savedEvaluatorId = savedEvaluator?.id;

  const api = useSaveApi();

  const { ownInputs, given, variables, selection } = givenToJudgeOf({
    reading: what,
    origin,
    judge: held.draft.form.judge.judge,
  });
  const { draft, judge, defaultModel } = useFittedDraft({ projectId, held, given, selection });
  const { name, sample, dailyCap, label, conditions, filledModel } = draft.form;
  const inputs = { origin, start, variables, savedEvaluatorId, writtenExamples, appended };
  const { adopted, keepsEvaluator, write, savedWrite, isJudgeChanged, becomesFixedCheck } =
    judgeSaveOf({ ...inputs, judge });
  const taught = useExamplesOfSave({
    projectId,
    origin,
    label,
    keepsEvaluator,
    shown,
    appended,
    savedWrite,
    write,
    isJudgeChanged,
    onFailed,
  });
  const dropGone = useGoneCorrections({ projectId, edit: held.edit });
  const cap = sentDailyCapOf({ dailyCap, judge });
  const refusal = useQueryRefusal({
    statement: what.statement,
    endRuleKey: JSON.stringify(what.sent.endRule),
    onFailed,
  });
  const { piiUnavailable, runsSimplePiiCheck } = usePiiUnavailableOnSave({
    projectId,
    judge,
    origin,
  });
  const formIssues = issuesOf({
    piiUnavailableReason: piiUnavailable?.reason,
    name,
    what,
    judge,
    variables,
    dailyCapIssue: cap.issue,
    sample,
    savedSample: monitor?.sample,
    queryRefusal: undefined,
    conditions,
  });
  // The server's refusal is shown on the query but never blocks a save: saving again rechecks it.
  const issues = withRefusal({ formIssues, refusal });

  const { asksPiiPrice, needsPriceAnswer } = usePiiPriceOnSave({
    projectId,
    judge,
    origin,
    label,
    isJudgeChanged,
  });
  const reused = reusedEvaluatorOf(origin ? undefined : start);
  const writer: Omit<SaveWriter, "onWritten" | "priceAnswer"> = {
    projectId,
    write,
    savedWrite,
    examplesChange: taught.change,
    isJudgeChanged,
    becomesFixedCheck,
    adopted,
    keepsEvaluator,
    fields: {
      projectId,
      name: name.trim(),
      settings: settingsOf({ monitor, isJudgeKept: keepsEvaluator && !isJudgeChanged }),
      executionMode: "ON_MESSAGE",
      ...levelFieldsOf({ what, sample }),
      dailyCapUsd: cap.usd,
      evaluatorLabel: label ?? null,
    },
    label,
    conditions,
    template: start?.ref,
    reused,
    api,
    onSaved,
    onFailed: (error, ...titles) => {
      dropGone(error);
      refusal.onFailed(error, ...titles);
    },
  };

  const written: WrittenForm = {
    evaluation: JSON.stringify({ fields: writer.fields, conditions }),
    judge: writtenJudgeOf({ ...inputs, judge: withoutFilledModel({ judge, filledModel }) }),
  };
  const onWritten = (part: keyof WrittenForm) =>
    setPersisted((current) => ({ ...current, [part]: written[part] }));

  const commit = async (version: SaveVersionInput | undefined): Promise<boolean> => {
    refusal.clear();
    setSaveState({ status: "saving" });
    const priceAnswer = givenAnswer.current;
    const examplesChange = await taught.readChange();
    if (!examplesChange) {
      setSaveState({ status: "failed" });
      return false;
    }
    const stores: (Readonly<{ write: JudgeWrite }> | undefined)[] = [];
    const onEvaluatorSaved = (evaluator: WrittenEvaluator) => {
      setSavedEvaluator(evaluator);
      stores.push(evaluator);
    };
    const ok = origin
      ? await saveEdit({
          writer: { ...writer, examplesChange, onWritten, priceAnswer },
          saved: origin,
          version,
          appended,
          onAppended: (version) => {
            setAppended(version);
            stores.push(version);
          },
          assignedLabels,
          savedEvaluator,
          onEvaluatorSaved,
        })
      : await saveNew({
          writer: { ...writer, onWritten, priceAnswer },
          savedEvaluator,
          onEvaluatorSaved,
        });
    settleExamples({ ok, judge, write, stores });
    setSaveState(ok ? { status: "idle" } : { status: "failed" });
    return ok;
  };

  const answerPrice = (answer: PiiPriceAnswer) => {
    givenAnswer.current = answer;
  };

  const isBusy = saveState.status === "saving" || saveState.status === "waiting";
  const isBlocked = isSaveBlocked({ formIssues, isFollowUpBlocked });
  const waitForCheck = useSaveAfterQueryCheck({
    what,
    hasFormIssues: isBlocked,
    needsPriceAnswer,
    saveState,
    setSaveState,
    commit,
  });

  const save = (version?: SaveVersionInput): Promise<boolean> => {
    setHasAttempted(true);
    if (isBlocked || isBusy) return Promise.resolve(false);
    if (!what.isConfirmed) return waitForCheck(version);
    return commit(version);
  };

  return {
    ...formEditsOf({ edit: held.edit, judge, selection, origin, showExamplesAt }),
    name,
    judge,
    defaultModel,
    variables,
    given,
    selection,
    ownInputs,
    sample,
    dailyCap,
    label,
    conditions,
    issues,
    canSave: !isBlocked,
    asksPiiPrice,
    isOlderThanPiiPrice: staysOlderThanPiiPrice({ judge, origin }),
    runsSimplePiiCheck,
    isSaving: isBusy,
    hasAttempted,
    isJudgeChanged,
    reusesEvaluator: keptEvaluatorOf({ write, reused, savedEvaluator }) !== undefined,
    keepsEvaluator,
    save,
    answerPrice,
    saveState,
    write,
    examplesWords: taught.words,
    isExamplesChanged: taught.isChanged,
    refreshLatest: taught.refreshLatest,
    isReadingLatest: taught.isReading,
    written,
    persisted,
  };
}

/** Whether the version an evaluation runs detects PII; undefined without one, or until read. */
function useVersionRunsPii({
  projectId,
  evaluatorId,
  label,
  replacesLatest,
}: {
  projectId: string;
  evaluatorId: string | undefined;
  label: string | undefined;
  replacesLatest: boolean;
}): boolean | undefined {
  const { data } = monitorApi.evaluators.listVersions.useQuery(
    { projectId, evaluatorId: evaluatorId ?? "" },
    { enabled: !!evaluatorId },
  );
  return versionRunsPiiOf({
    label,
    replacesLatest,
    versions: data?.versions ?? [],
    labels: data?.labels ?? [],
  });
}

/** Whether PII detection is older than its price once saved, which another evaluator is not. */
function staysOlderThanPiiPrice(input: {
  judge: JudgeDraft;
  origin: EditOrigin | undefined;
}): boolean {
  return isOlderThanPiiPrice(input.origin?.monitor) && !replacesEvaluatorOf(input);
}

/** Why PII detection cannot be saved; an older one can be, as the simple check answers it. */
function usePiiUnavailableOnSave({
  projectId,
  judge,
  origin,
}: {
  projectId: string;
  judge: JudgeDraft;
  origin: EditOrigin | undefined;
}): {
  piiUnavailable: ReturnType<typeof usePiiModelUnavailability>;
  runsSimplePiiCheck: boolean;
} {
  const unavailable = usePiiModelUnavailability({
    projectId,
    enabled: judgeRunOf(judge).engine === "pii",
  });
  const isOlder = !!unavailable && staysOlderThanPiiPrice({ judge, origin });
  const read = usePiiCheckTerms({ projectId, enabled: isOlder });
  const runsSimplePiiCheck = isOlder && read.status === "ready" && runsOlderPiiChecks(read.terms);
  return { piiUnavailable: runsSimplePiiCheck ? undefined : unavailable, runsSimplePiiCheck };
}

/**
 * Whether this save switches PII detection on, by the version it runs once saved, and whether
 * that has a price here to say yes to.
 */
function usePiiPriceOnSave({
  projectId,
  judge,
  origin,
  label,
  isJudgeChanged,
}: {
  projectId: string;
  judge: JudgeDraft;
  origin: EditOrigin | undefined;
  label: string | undefined;
  isJudgeChanged: boolean;
}): { asksPiiPrice: boolean; needsPriceAnswer: boolean } {
  const evaluatorId = targetEvaluatorOf({ judge, origin });
  const writesVersion = isJudgeChanged && judge.engine !== "specialised";
  const versionRunsPii = useVersionRunsPii({
    projectId,
    evaluatorId,
    label,
    replacesLatest: writesVersion,
  });
  const savedVersionRunsPii = useVersionRunsPii({
    projectId,
    evaluatorId: origin?.evaluatorId,
    label: savedLabelOf(origin),
    replacesLatest: false,
  });
  const asksPiiPrice = asksPiiPriceOnSave({
    judge,
    origin,
    versionRunsPii,
    savedVersionRunsPii,
    writesVersion,
  });
  const read = usePiiCheckTerms({ projectId, enabled: asksPiiPrice });
  const isFree = read.status === "ready" && !piiChecksHavePrice(read.terms);
  return { asksPiiPrice, needsPriceAnswer: asksPiiPrice && !isFree };
}

/**
 * Holds a save the server refused for its query (a loop, ADR-254) until the statement is edited or
 * saved again; any other failure goes to the host.
 */
function useQueryRefusal({
  statement,
  endRuleKey,
  onFailed,
}: {
  statement: string;
  /** The end rule as sent, so editing it forgets a refusal of it too. */
  endRuleKey: string;
  onFailed: SaveFailed;
}): {
  message: string | undefined;
  endRule: EndRuleIssues | undefined;
  clear: () => void;
  onFailed: SaveFailed;
} {
  const key = `${statement}\n${endRuleKey}`;
  const [refused, setRefused] = useState<
    { key: string; message?: string; endRule?: EndRuleIssues } | undefined
  >(undefined);
  // An edit forgets the refusal, so restoring the statement does not bring it back.
  if (refused !== undefined && refused.key !== key) setRefused(undefined);
  const isCurrent = refused?.key === key;
  return {
    message: isCurrent ? refused.message : undefined,
    endRule: isCurrent ? refused.endRule : undefined,
    clear: () => setRefused(undefined),
    onFailed: (error, fallbackTitle, title) => {
      const message = queryRefusalOf(error);
      const endRule = endRuleRefusalOf(error);
      if (message === undefined && endRule === undefined) onFailed(error, fallbackTitle, title);
      else setRefused({ key, message, endRule });
    },
  };
}

/** What to evaluate and the sample, as a save sends them. */
export function levelFieldsOf({ what, sample }: { what: WhatToEvaluate; sample: number }) {
  return { ...what.sent, sample: sentSampleOf({ isBatch: what.isBatch, sample }) };
}

/** The form's issues with what the server refused on the last save shown over them. */
function withRefusal({
  formIssues,
  refusal,
}: {
  formIssues: FormIssues;
  refusal: Readonly<{ message: string | undefined; endRule: EndRuleIssues | undefined }>;
}): FormIssues {
  return {
    ...formIssues,
    query: refusal.message ?? formIssues.query,
    endRule: refusal.endRule ?? formIssues.endRule,
  };
}

/** The procedures a save calls, read once per render like any hook. */
function useSaveApi() {
  return {
    utils: monitorApi.useUtils(),
    createEvaluator: monitorApi.evaluators.create.useMutation(),
    checkEvaluator: monitorApi.evaluators.checkUpdate.useMutation(),
    updateEvaluator: monitorApi.evaluators.update.useMutation(),
    assignLabel: monitorApi.evaluators.assignLabel.useMutation(),
    createMonitor: monitorApi.monitors.create.useMutation(),
    updateMonitor: monitorApi.monitors.update.useMutation(),
  };
}

/** What a save needs from the form and the API, so it runs outside the hook. */
type SaveWriter = Readonly<{
  projectId: string;
  write: JudgeWrite;
  savedWrite: JudgeWrite | undefined;
  /** What the next version of the kept evaluator changes of its examples. */
  examplesChange: JudgeExamplesChange;
  isJudgeChanged: boolean;
  /** The judge is replaced by a check or code that calls no model. */
  becomesFixedCheck: boolean;
  /** What the PII price dialog Save opened adds: switched off, or nothing. */
  priceAnswer: PiiPriceAnswer;
  /** The evaluator of the project picked as it is; a save points at it and writes nothing to it. */
  adopted: SavedEvaluator | undefined;
  /** An edit goes on running the evaluator it was saved with. */
  keepsEvaluator: boolean;
  /** The online evaluation's fields, the same for a new one and an edit. */
  fields: Readonly<
    SentWhat & {
      projectId: string;
      name: string;
      settings: StoredSettings;
      sample: number;
      executionMode: "ON_MESSAGE";
      dailyCapUsd: number | null;
      evaluatorLabel: string | null;
    }
  >;
  label: string | undefined;
  /** What an edit writes back as its preconditions; a new evaluation writes none. */
  conditions: KeptConditions;
  /** The template a new evaluation's evaluator records. */
  template: TemplateStart["ref"] | undefined;
  /** The saved evaluator a new evaluation started from, reused while its judge is unchanged. */
  reused: WrittenEvaluator | undefined;
  api: ReturnType<typeof useSaveApi>;
  /** Save stays busy until what it returns settles: the follow-up actions save inside it. */
  onSaved: (saved: {
    monitorId: string;
    isNew: boolean;
    version: number | null;
  }) => void | Promise<void>;
  onFailed: SaveFailed;
  /** One part of an edit is stored, whether or not the rest of the save is. */
  onWritten: (part: keyof WrittenForm) => void;
}>;

/** The settings object an online evaluation stores. */
type StoredSettings = Extract<NonNullable<SavedMonitor["parameters"]>, Record<string, unknown>>;

/**
 * The failing answers and decision asks an update writes. An update keeps what it leaves out, so
 * a judge without them sends null to clear the ones an earlier write stored; code has neither.
 */
export function judgeAnswersOf(write: JudgeWrite): {
  failOn?: string[] | null;
  decisionAsks?: JudgeWrite["decisionAsks"];
} {
  if (write.type === "code") return {};
  return { failOn: write.failOn, decisionAsks: write.decisionAsks };
}

/** An evaluator this form wrote, and the judge it wrote, so a retry knows if it changed since. */
type WrittenEvaluator = Readonly<{ id: string; write: JudgeWrite }>;

/** The saved evaluator a new evaluation started from, reused while its judge is as saved. */
function reusedEvaluatorOf(start: TemplateStart | undefined): WrittenEvaluator | undefined {
  if (!start?.reuse) return undefined;
  const { evaluatorId, base } = start.reuse;
  const variables = codeInputsOf(base);
  return { id: evaluatorId, write: judgeWriteOf({ judge: start.judge, variables, base }) };
}

/** The reused evaluator while Save would keep it: its judge as saved and none written yet. */
function keptEvaluatorOf({
  write,
  reused,
  savedEvaluator,
}: {
  write: JudgeWrite;
  reused: WrittenEvaluator | undefined;
  savedEvaluator: WrittenEvaluator | undefined;
}): WrittenEvaluator | undefined {
  if (savedEvaluator || !reused) return undefined;
  return isSameJudge(write, reused.write) ? reused : undefined;
}

/** A version an edit appended, kept until the whole edit is saved. */
type AppendedVersion = Readonly<{ write: JudgeWrite; version: number | null }>;

type SaveEditInput = Readonly<{
  writer: SaveWriter;
  saved: EditOrigin;
  version: SaveVersionInput | undefined;
  appended: AppendedVersion | undefined;
  onAppended: (appended: AppendedVersion | undefined) => void;
  /** The evaluator's labels that point at a version; undefined while they are not known. */
  assignedLabels: readonly string[] | undefined;
  /** The evaluator a save that stopped half way created in place of the one it ran. */
  savedEvaluator: WrittenEvaluator | undefined;
  onEvaluatorSaved: (evaluator: WrittenEvaluator) => void;
}>;

/**
 * The online evaluation's stored settings, written back while How to judge is unchanged; a new
 * judge carries its own, so settings matching the old one would be refused as never used.
 */
function settingsOf({
  monitor,
  isJudgeKept,
}: {
  monitor: SavedMonitor | undefined;
  isJudgeKept: boolean;
}): StoredSettings {
  const stored = monitor?.parameters;
  if (!isJudgeKept || !stored || typeof stored !== "object" || Array.isArray(stored)) return {};
  return stored;
}

function checkTypeOf({
  write,
  evaluatorId,
  adopted,
}: {
  write: JudgeWrite;
  evaluatorId: string;
  adopted?: SavedEvaluator | undefined;
}): string {
  if (adopted) return savedCheckTypeOf(adopted);
  return write.type === "code" ? `code/${evaluatorId}` : write.evaluatorType;
}

/**
 * Writes the evaluator of a new evaluation once. A retry reuses it, first writing the judge into
 * it when How to judge changed since. An evaluator picked as it is needs no write.
 */
async function createEvaluatorOnce({
  writer,
  savedEvaluator,
}: {
  writer: SaveWriter;
  savedEvaluator: WrittenEvaluator | undefined;
}): Promise<WrittenEvaluator | undefined> {
  const { write, adopted } = writer;
  if (adopted) return { id: adopted.id, write };
  const kept = keptEvaluatorOf({ write, reused: writer.reused, savedEvaluator });
  if (kept) return kept;
  if (savedEvaluator) {
    if (isSameJudge(write, savedEvaluator.write)) return savedEvaluator;
    try {
      const updated = await writer.api.updateEvaluator.mutateAsync({
        id: savedEvaluator.id,
        projectId: writer.projectId,
        name: writer.fields.name,
        type: write.type,
        config: write.config,
        ...judgeAnswersOf(write),
        ...sentExamplesOf(examplesChangeOf({ from: savedEvaluator.write, to: write })),
      });
      return { id: savedEvaluator.id, write: withStoredExamples({ write, stored: updated }) };
    } catch (error) {
      writer.onFailed(error, "Couldn't save the evaluator");
      return undefined;
    }
  }
  try {
    const created = await writer.api.createEvaluator.mutateAsync({
      projectId: writer.projectId,
      name: writer.fields.name,
      type: write.type,
      config: write.config,
      ...(write.failOn && !isDefaultFailOn(write) ? { failOn: write.failOn } : {}),
      ...(write.decisionAsks ? { decisionAsks: write.decisionAsks } : {}),
      ...sentExamplesOf(examplesChangeOf({ from: undefined, to: write })),
      ...(writer.template ? { template: writer.template } : {}),
    });
    refreshEvaluatorsLeft({ allowance: writer.api.utils.evaluators.getCreationAllowance });
    return { id: created.id, write: withStoredExamples({ write, stored: created }) };
  } catch (error) {
    writer.onFailed(error, "Couldn't save the evaluator");
    return undefined;
  }
}

async function saveNew({
  writer,
  savedEvaluator,
  onEvaluatorSaved,
}: {
  writer: SaveWriter;
  savedEvaluator: WrittenEvaluator | undefined;
  onEvaluatorSaved: (evaluator: WrittenEvaluator) => void;
}): Promise<boolean> {
  const evaluator = await createEvaluatorOnce({ writer, savedEvaluator });
  if (!evaluator) return false;
  // A reused evaluator is not this form's: a retry with another judge creates a new one.
  if (!writer.adopted && evaluator !== writer.reused) onEvaluatorSaved(evaluator);
  const { id } = evaluator;
  let monitorId: string;
  try {
    const created = await writer.api.createMonitor.mutateAsync({
      ...writer.fields,
      ...writer.priceAnswer,
      checkType: checkTypeOf({ write: writer.write, evaluatorId: id, adopted: writer.adopted }),
      preconditions: [],
      evaluatorId: id,
    });
    await refreshOnlineEvaluationList({
      list: writer.api.utils.monitors.getAllForProject,
      projectId: writer.projectId,
    });
    monitorId = created.id;
  } catch (error) {
    writer.onFailed(error, "Couldn't save the online evaluation");
    return false;
  }
  await writer.onSaved({ monitorId, isNew: true, version: null });
  return true;
}

/** The evaluator version a save writes, and first asks about. */
function versionWriteOf({ writer, evaluatorId }: { writer: SaveWriter; evaluatorId: string }) {
  const { write, projectId, examplesChange } = writer;
  const { type, config } = write;
  return {
    id: evaluatorId,
    projectId,
    type,
    config,
    ...judgeAnswersOf(write),
    ...sentExamplesOf(examplesChange),
  };
}

/** Writes one evaluator version: what it stored and its number, null when none is named. */
async function writeVersion({
  writer,
  evaluatorId,
  message,
  failedTitle,
}: {
  writer: SaveWriter;
  evaluatorId: string;
  message: string | undefined;
  failedTitle: string | undefined;
}): Promise<AppendedVersion | "failed"> {
  const { write } = writer;
  try {
    // The evaluator keeps its own name: it may be a library evaluator other runs share.
    // failOn and the asks go with every version: the write lands on the latest evaluator,
    // which can differ from the version a label shows here.
    const updated = await writer.api.updateEvaluator.mutateAsync({
      ...versionWriteOf({ writer, evaluatorId }),
      ...(message ? { commitMessage: message } : {}),
    });
    void writer.api.utils.evaluators.listVersions.invalidate({
      projectId: writer.projectId,
      evaluatorId,
    });
    return {
      write: withStoredExamples({ write, stored: updated }),
      version: updated.version ?? null,
    };
  } catch (error) {
    writer.onFailed(error, "Couldn't save the evaluator", failedTitle);
    return "failed";
  }
}

/** The version a failed save already appended for the same judge, which is not appended again. */
function appendedVersionOf({
  writer,
  appended,
}: Pick<SaveEditInput, "writer" | "appended">): SaveEditInput["appended"] {
  // Read before isJudgeChanged: once the evaluator refetches, the appended judge is the saved one.
  return appended && isSameJudge(writer.write, appended.write) ? appended : undefined;
}

/** Whether the server would take the new judge: asked before the query it reads is saved. */
async function isJudgeAccepted({
  writer,
  evaluatorId,
  appended,
}: Pick<SaveEditInput, "writer" | "appended"> & { evaluatorId: string }): Promise<boolean> {
  if (appendedVersionOf({ writer, appended })) return true;
  if (!writer.isJudgeChanged || !writer.savedWrite) return true;
  try {
    await writer.api.checkEvaluator.mutateAsync(versionWriteOf({ writer, evaluatorId }));
    return true;
  } catch (error) {
    writer.onFailed(error, "Couldn't save the evaluator");
    return false;
  }
}

/** Appends the evaluator version an edit of How to judge makes; null when nothing was written. */
async function appendVersion({
  writer,
  evaluatorId,
  version,
  appended,
  onAppended,
  failedTitle,
}: Pick<SaveEditInput, "writer" | "version" | "appended" | "onAppended"> & {
  evaluatorId: string;
  /** Shown whatever the error says, when the evaluation is already saved without this judge. */
  failedTitle: string | undefined;
}): Promise<{ ok: boolean; version: number | null }> {
  const kept = appendedVersionOf({ writer, appended });
  if (kept) return { ok: true, ...kept };
  if (!writer.isJudgeChanged || !writer.savedWrite) return { ok: true, version: null };
  const message = version?.message.trim();
  const written = await writeVersion({ writer, evaluatorId, message, failedTitle });
  if (written === "failed") return { ok: false, version: null };
  onAppended(written);
  return { ok: true, version: written.version };
}

async function moveLabel({
  writer,
  label,
  evaluatorId,
  version,
  isJudgeLive,
}: {
  writer: SaveWriter;
  label: string;
  evaluatorId: string;
  version: number;
  /** The label points at no version, so the evaluation already runs the one just written. */
  isJudgeLive: boolean;
}): Promise<boolean> {
  try {
    await writer.api.assignLabel.mutateAsync({
      projectId: writer.projectId,
      evaluatorId,
      label,
      version,
    });
    return true;
  } catch (error) {
    const title = `Couldn't move ${label} to v${version}`;
    const effect = isJudgeLive ? "" : ", so the new judge is not in use";
    writer.onFailed(error, title, `${title}${effect}. Save again to finish.`);
    return false;
  }
}

/** Writes the online evaluation an edit changes; false when it failed. */
async function updateSavedMonitor({
  writer,
  saved,
  evaluatorId,
  keepsSavedCap = false,
}: Pick<SaveEditInput, "writer" | "saved"> & {
  evaluatorId: string;
  /** The judge saved before still runs after this write, so its daily cap stays. */
  keepsSavedCap?: boolean;
}): Promise<boolean> {
  const { write, adopted, keepsEvaluator, isJudgeChanged } = writer;
  // An unchanged judge keeps the check type it was saved with, whatever the form would name.
  const checkType =
    keepsEvaluator && !isJudgeChanged
      ? saved.monitor.checkType
      : checkTypeOf({ write, evaluatorId, adopted });
  try {
    await writer.api.updateMonitor.mutateAsync({
      ...writer.fields,
      ...writer.priceAnswer,
      ...(keepsSavedCap ? { dailyCapUsd: saved.monitor.dailyCapUsd ?? null } : {}),
      checkType,
      id: saved.monitor.id,
      preconditions: sentConditionsOf(writer.conditions),
      mappings: saved.monitor.mappings ?? null,
      evaluatorId,
    });
    // A cap that is still to be lifted counts as unsaved, so leaving asks about it.
    if (!keepsSavedCap) writer.onWritten("evaluation");
    return true;
  } catch (error) {
    writer.onFailed(error, "Couldn't save the online evaluation");
    return false;
  }
}

/** Whether the save turns a judge with a daily cap into a check that calls no model. */
function hasCapToLift({ writer, saved }: Pick<SaveEditInput, "writer" | "saved">): boolean {
  const isCapped = typeof saved.monitor.dailyCapUsd === "number";
  return isCapped && writer.becomesFixedCheck && writer.fields.dailyCapUsd === null;
}

/**
 * The new judge goes live last, by its version or by moving the label, so a save that stops half
 * way never runs it over the old query. The daily cap of a judge that becomes a check with no model
 * is lifted by a write of its own, once that check runs. Save can retry every call.
 */
async function writeKeptEvaluator(
  input: SaveEditInput & { evaluatorId: string },
): Promise<{ ok: boolean; version: number | null }> {
  const { writer, saved, version, assignedLabels } = input;
  const savedLabel = saved.monitor.evaluatorLabel;
  // A label that points at no version runs the latest, so appending puts the judge live there too.
  const isHeldByLabel = !!savedLabel && !!assignedLabels?.includes(savedLabel);
  const stopped = { ok: false, version: null };
  const liftsCap = hasCapToLift({ writer, saved });
  const updateMonitor = () => updateSavedMonitor({ ...input, keepsSavedCap: liftsCap });
  if (!isHeldByLabel && !((await isJudgeAccepted(input)) && (await updateMonitor()))) {
    return stopped;
  }
  const failedTitle = isHeldByLabel
    ? undefined
    : "The evaluation was saved, but the judge was not saved. Save again to finish.";
  const written = await appendVersion({ ...input, failedTitle });
  if (!written.ok) return stopped;
  const { label } = writer;
  const moveTo = version?.moveLabel ? written.version : null;
  const movesLabel = !!label && moveTo !== null;
  // A judge whose label is still to be moved counts as unsaved, so leaving asks about it.
  if (!movesLabel) writer.onWritten("judge");
  if (isHeldByLabel && !(await updateMonitor())) return stopped;
  const ok = await putJudgeLive({ input, moveTo, liftsCap });
  return { ok, version: written.version };
}

/** Moves the label to the new version when asked, then lifts the cap once the old judge is out. */
async function putJudgeLive({
  input,
  moveTo,
  liftsCap,
}: {
  input: SaveEditInput & { evaluatorId: string };
  moveTo: number | null;
  liftsCap: boolean;
}): Promise<boolean> {
  const { writer, evaluatorId, assignedLabels } = input;
  const { label } = writer;
  // The evaluation is written by now, so it follows the label picked, not the saved one.
  const isPickHeld = !!label && !!assignedLabels?.includes(label);
  // With the labels not known, the one picked may still run the judge saved before.
  const mayRunSavedJudge = !!label && (assignedLabels === undefined || isPickHeld);
  if (!!label && moveTo !== null) {
    const isJudgeLive = !isPickHeld;
    const moved = await moveLabel({ writer, label, evaluatorId, version: moveTo, isJudgeLive });
    if (!moved) return false;
    writer.onWritten("judge");
  } else if (mayRunSavedJudge) {
    writer.onWritten("evaluation");
    return true;
  }
  return liftsCap ? updateSavedMonitor(input) : true;
}

/** Points the evaluation at another evaluator: one picked as it is, or one this save creates. */
async function writeOtherEvaluator(
  input: SaveEditInput,
): Promise<{ ok: boolean; version: number | null }> {
  const { writer, savedEvaluator } = input;
  const evaluator = await createEvaluatorOnce({ writer, savedEvaluator });
  if (!evaluator) return { ok: false, version: null };
  if (!writer.adopted) input.onEvaluatorSaved(evaluator);
  const ok = await updateSavedMonitor({ ...input, evaluatorId: evaluator.id });
  if (ok) writer.onWritten("judge");
  return { ok, version: null };
}

function writeEdit(input: SaveEditInput): Promise<{ ok: boolean; version: number | null }> {
  const { evaluatorId } = input.saved;
  return input.writer.keepsEvaluator && evaluatorId !== undefined
    ? writeKeptEvaluator({ ...input, evaluatorId })
    : writeOtherEvaluator(input);
}

async function saveEdit(input: SaveEditInput): Promise<boolean> {
  const { writer, saved } = input;
  const { ok, version } = await writeEdit(input);
  const { projectId } = writer;
  const { utils } = writer.api;
  void utils.monitors.getById.invalidate({ projectId, id: saved.monitor.id });
  // Read after the last write: a save that stopped half way may have changed the row too.
  const listed = refreshOnlineEvaluationList({ list: utils.monitors.getAllForProject, projectId });
  if (!ok) return false;
  await listed;
  input.onAppended(undefined);
  await writer.onSaved({ monitorId: saved.monitor.id, isNew: false, version });
  return true;
}

/** A pass/fail judge failing on `false` is what every judge reads with none stored. */
export function isDefaultFailOn(write: JudgeWrite): boolean {
  return write.evaluatorType === "langevals/llm_boolean" && sameJson(write.failOn, ["false"]);
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}
