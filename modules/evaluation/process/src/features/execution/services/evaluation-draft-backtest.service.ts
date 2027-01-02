import type { DatasetApi } from "@langwatch/dataset-contract";
import {
  type EvaluatorTestInput,
  evaluatorTestInputSchema,
  type EvaluatorTestResult,
  OnlineEvaluationBacktestColumnMissingError,
  OnlineEvaluationBacktestDatasetNotFoundError,
  OnlineEvaluationBacktestTopicsUnsupportedError,
  OnlineEvaluationTestUnavailableError,
  onlineEvaluationBacktestInputSchema,
  type OnlineEvaluationBacktestInput,
  type OnlineEvaluationBacktestResult,
  type OnlineEvaluationBacktestRow,
} from "@langwatch/evaluation-contract";
import { isLlmJudgeEvaluator } from "@langwatch/evaluator-contract";
import { nowEpochMs } from "@langwatch/time";
import type { TraceApi } from "@langwatch/trace-contract";

import {
  backtestAgreementOf,
  backtestMissingColumnsOf,
  backtestTallyOf,
  backtestVariablesOf,
  expectedTextOf,
  isCategoryDraft,
} from "../../../rules/evaluation-backtest.rules.ts";
import { callFreeDraftResultOf } from "../../../rules/evaluation-call-free.rules.ts";
import { draftDataOfVariables } from "../../../rules/evaluation-dispatch.rules.ts";
import {
  DRAFT_TEST_CONCURRENCY,
  DRAFT_TEST_DEADLINE_MS,
  draftTestTraceOf,
  OUT_OF_TIME,
  TIMED_OUT,
} from "../../../rules/evaluation-draft-test.rules.ts";
import type { JudgeTraceMedia } from "../../../rules/evaluation-judge-media-scan.rules.ts";
import { isTopicClusteringEngine } from "../../../rules/evaluation-topic-clustering.rules.ts";
import type { EvaluationCostService } from "./evaluation-cost.service.ts";
import { recordDraftTestCost } from "./evaluation-draft-test-cost.service.ts";
import { beforeDeadline, outOfTimeWhen } from "./evaluation-draft-test-deadline.service.ts";
import { failedRun } from "./evaluation-draft-test-failure.service.ts";
import { timedResultOf, type TimedResult } from "./evaluation-draft-test-judge.service.ts";
import type { EvaluationEditorFlagService } from "./evaluation-editor-flag.service.ts";
import type { EvaluationExecutionService } from "./evaluation-execution.service.ts";
import type { EvaluationVerdictRunService } from "./evaluation-verdict-run.service.ts";

/** The evaluator a draft holds: each row carries its variables, so the query is not read. */
type EvaluatorDraft = ReturnType<typeof evaluatorTestInputSchema.parse>["draft"];

type EvaluationDraftBacktestDeps = Readonly<{
  flag: Pick<EvaluationEditorFlagService, "isOn">;
  datasets: Pick<DatasetApi, "findDatasetPage">;
  runner: Pick<EvaluationVerdictRunService, "runDraft">;
  costs: Pick<EvaluationCostService, "recordEntry">;
  /** What the member may see: costs, and the content of the trace a row names. */
  traces: Pick<TraceApi, "resolveViewerProtections">;
  execution: Pick<EvaluationExecutionService, "readTraceMedia">;
  deadlineMs?: number;
}>;

type Protections = Awaited<ReturnType<TraceApi["resolveViewerProtections"]>>;

/** One row to judge: its id, its variables and the expected text. */
type BacktestRowInput = Readonly<{
  rowId: string;
  variables: Record<string, unknown>;
  /** The expected answer's text; "" when none was given. */
  expected: string;
  /** The trace the row was read from, whose files the judge gets; absent, there is none. */
  traceId?: string | undefined;
  /** The text a changed variable had in that trace. */
  captured?: Readonly<Record<string, string>> | undefined;
}>;

/** What every row of one run is judged with. */
type RowRun = Readonly<{
  projectId: string;
  /** The dataset the rows came from; undefined for rows the member typed. */
  datasetId: string | undefined;
  draft: EvaluatorDraft;
  userId: string;
  protections: Protections;
  signal: AbortSignal;
}>;

/** The rows as the member may see them, with how many agreed and what they cost. */
function answerOf({
  rows,
  protections,
}: {
  rows: OnlineEvaluationBacktestRow[];
  protections: Protections;
}): EvaluatorTestResult {
  const canSeeCosts = protections.canSeeCosts === true;
  return {
    rows: canSeeCosts ? rows : rows.map((row) => ({ ...row, costUsd: null })),
    agreement: backtestTallyOf(rows.map((row) => row.agrees)),
    totalCostUsd: canSeeCosts ? rows.reduce((sum, row) => sum + (row.costUsd ?? 0), 0) : null,
    hasLateCosts: rows.some((row) => row.details === TIMED_OUT.details),
  };
}

/**
 * Runs an unsaved judge on a dataset's first rows, or on rows the member typed or edited, and
 * compares each verdict with the row's expected answer. Nothing is reported, no cap counts it, and
 * each priced call is an EVALUATION_TEST cost row, as a test's are (ADR-244).
 * @see modules/evaluation/specs/online-evaluation-backtest.feature
 */
export class EvaluationDraftBacktestService {
  static create(deps: EvaluationDraftBacktestDeps): EvaluationDraftBacktestService {
    return new EvaluationDraftBacktestService(deps);
  }

  private constructor(private readonly deps: EvaluationDraftBacktestDeps) {}

  async backtest({
    input: raw,
    by,
  }: {
    input: OnlineEvaluationBacktestInput;
    by: Readonly<{ id: string }>;
  }): Promise<OnlineEvaluationBacktestResult> {
    const input = onlineEvaluationBacktestInputSchema.parse(raw);
    const { projectId, datasetId, columns, expectedColumn, limit, draft } = input;
    const { signal, bounded, protections } = await this.start({ projectId, draft, by });
    const page = await bounded(
      this.deps.datasets.findDatasetPage({ projectId, slugOrId: datasetId, page: 1, limit }),
    );
    if (page === null) throw new OnlineEvaluationBacktestDatasetNotFoundError();
    const missing = backtestMissingColumnsOf({
      datasetColumns: page.columnTypes.map((column) => column.name),
      columns,
      expectedColumn,
    });
    if (missing.length > 0) throw new OnlineEvaluationBacktestColumnMissingError(missing);

    const inputs = page.datasetRecords.map((record) => ({
      rowId: record.id,
      variables: backtestVariablesOf({ entry: record.entry, columns }),
      expected: expectedColumn === null ? "" : expectedTextOf(record.entry[expectedColumn]),
    }));
    const rows = await this.judgeAll({
      projectId,
      // The dataset's own id: the input may name it by its slug.
      datasetId: page.id,
      draft,
      userId: by.id,
      protections,
      signal,
      inputs,
    });
    return { ...answerOf({ rows, protections }), rowCount: page.count };
  }

  /**
   * Runs an unsaved evaluator on the rows given, as typed or edited; no dataset is read. The judge
   * also gets the files of the trace a row names, read as the member (ADR-238).
   */
  async testRows({
    input: raw,
    by,
  }: {
    input: EvaluatorTestInput;
    by: Readonly<{ id: string }>;
  }): Promise<EvaluatorTestResult> {
    const { projectId, draft, rows: given } = evaluatorTestInputSchema.parse(raw);
    const { signal, protections } = await this.start({ projectId, draft, by });
    const rows = await this.judgeAll({
      projectId,
      datasetId: undefined,
      draft,
      userId: by.id,
      protections,
      signal,
      inputs: given.map(({ id, variables, expected, traceId, captured }) => ({
        rowId: id,
        variables,
        expected: expectedTextOf(expected),
        traceId,
        captured,
      })),
    });
    return answerOf({ rows, protections });
  }

  /** The deadline and what the member may see, read before any call is paid for. */
  private async start({
    projectId,
    draft,
    by,
  }: {
    projectId: string;
    draft: Pick<EvaluatorDraft, "engine">;
    by: Readonly<{ id: string }>;
  }) {
    const deadlineMs = this.deps.deadlineMs ?? DRAFT_TEST_DEADLINE_MS;
    const signal = AbortSignal.timeout(deadlineMs);
    const bounded = <T>(read: Promise<T>) => beforeDeadline({ read, signal, deadlineMs });
    if (!(await bounded(this.deps.flag.isOn(projectId)))) {
      throw new OnlineEvaluationTestUnavailableError();
    }
    if (isTopicClusteringEngine(draft.engine)) {
      throw new OnlineEvaluationBacktestTopicsUnsupportedError();
    }
    const protections = await bounded(
      this.deps.traces.resolveViewerProtections({ projectId, userId: by.id }),
    );
    return { signal, bounded, protections };
  }

  /** Runs every row, a few at a time; a row not started before the deadline is skipped. */
  private async judgeAll({
    inputs,
    ...run
  }: RowRun & Readonly<{ inputs: readonly BacktestRowInput[] }>): Promise<
    OnlineEvaluationBacktestRow[]
  > {
    const rows: OnlineEvaluationBacktestRow[] = [];
    const isCategory = isCategoryDraft(run.draft);
    for (let start = 0; start < inputs.length; start += DRAFT_TEST_CONCURRENCY) {
      const batch = inputs.slice(start, start + DRAFT_TEST_CONCURRENCY);
      const judged = await Promise.all(
        batch.map(async ({ rowId, variables, expected, traceId, captured }) => {
          const timed = run.signal.aborted
            ? { result: OUT_OF_TIME }
            : await this.judgeOne({ ...run, rowId, variables, traceId, captured });
          const {
            traceId: _rowId,
            conversationId: _none,
            ...verdict
          } = draftTestTraceOf({
            traceId: rowId,
            variables,
            ...timed,
          });
          const agreement = backtestAgreementOf({ trace: verdict, expected, isCategory });
          return {
            rowId,
            ...verdict,
            expected: expected === "" ? null : expected,
            agrees: agreement === "not_compared" ? null : agreement === "agrees",
          };
        }),
      );
      rows.push(...judged);
    }
    return rows;
  }

  /** One call; a failure is that row's error, never the whole backtest's. */
  private async judgeOne({
    projectId,
    datasetId,
    draft,
    userId,
    protections,
    signal,
    rowId,
    variables,
    traceId,
    captured,
  }: RowRun & Omit<BacktestRowInput, "expected">): Promise<TimedResult> {
    const callFree = callFreeDraftResultOf({ engine: draft.engine, variables });
    if (callFree.kind === "answered") return { result: callFree.result };
    const startedAt = nowEpochMs();
    const run = this.traceMediaOf({ projectId, draft, traceId, captured, protections })
      .then((traceMedia) =>
        this.deps.runner.runDraft({
          projectId,
          evaluatorType: draft.evaluatorType,
          data: draftDataOfVariables({ evaluatorType: draft.evaluatorType, variables }),
          settings: draft.settings,
          engine: draft.engine,
          ...(draft.workflowId === undefined ? {} : { workflowId: draft.workflowId }),
          ...(draft.evaluatorVersion === undefined
            ? {}
            : { evaluatorVersion: draft.evaluatorVersion }),
          ...(draft.evaluatorId !== undefined && isLlmJudgeEvaluator(draft.evaluatorType)
            ? { evaluatorId: draft.evaluatorId }
            : {}),
          ...(draft.code === undefined ? {} : { unsavedCode: draft.code }),
          ...(traceMedia === undefined ? {} : { traceMedia }),
          signal,
        }),
      )
      .then((result) => {
        void recordDraftTestCost({
          costs: this.deps.costs,
          projectId,
          draft,
          userId,
          traceId: rowId,
          row: { ...(datasetId === undefined ? {} : { datasetId }), rowId },
          result,
        });
        return result;
      })
      .catch((error: unknown) => failedRun({ projectId, traceId: rowId, error }));
    const result = await Promise.race([run, outOfTimeWhen(signal)]);
    return timedResultOf({ result, evaluatorType: draft.evaluatorType, startedAt });
  }

  /** The files of the row's trace, which its text leaves out; only an LLM judge gets any. */
  private async traceMediaOf({
    projectId,
    draft,
    traceId,
    captured,
    protections,
  }: Pick<RowRun, "projectId" | "draft" | "protections"> &
    Pick<BacktestRowInput, "traceId" | "captured">): Promise<JudgeTraceMedia | undefined> {
    if (traceId === undefined || !isLlmJudgeEvaluator(draft.evaluatorType)) return undefined;
    const media = await this.deps.execution.readTraceMedia({ projectId, traceId, protections });
    return captured === undefined ? media : { ...media, capturedAs: captured };
  }
}
