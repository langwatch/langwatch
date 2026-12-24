import type { DatasetApi } from "@langwatch/dataset-contract";
import {
  OnlineEvaluationBacktestColumnMissingError,
  OnlineEvaluationBacktestDatasetNotFoundError,
  OnlineEvaluationBacktestTopicsUnsupportedError,
  OnlineEvaluationTestUnavailableError,
  onlineEvaluationBacktestInputSchema,
  type OnlineEvaluationBacktestInput,
  type OnlineEvaluationBacktestResult,
  type OnlineEvaluationBacktestRow,
} from "@langwatch/evaluation-contract";
import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";
import type { TraceApi } from "@langwatch/trace-contract";

import type { BacktestRunHook } from "../../../rules/evaluation-backtest-run.rules.ts";
import {
  backtestAgreementOf,
  backtestMissingColumnsOf,
  backtestTallyOf,
  backtestVariablesOf,
  expectedTextOf,
  isCategoryDraft,
} from "../../../rules/evaluation-backtest.rules.ts";
import { callFreeDraftResultOf } from "../../../rules/evaluation-call-free.rules.ts";
import { evaluatorDataOfVariables } from "../../../rules/evaluation-dispatch.rules.ts";
import {
  DRAFT_TEST_CONCURRENCY,
  DRAFT_TEST_DEADLINE_MS,
  draftTestTraceOf,
  OUT_OF_TIME,
  TIMED_OUT,
} from "../../../rules/evaluation-draft-test.rules.ts";
import { isTopicClusteringEngine } from "../../../rules/evaluation-topic-clustering.rules.ts";
import type { EvaluationCostService } from "./evaluation-cost.service.ts";
import type { EvaluationDraftBudgetService } from "./evaluation-draft-budget.service.ts";
import { recordDraftTestCost } from "./evaluation-draft-test-cost.service.ts";
import { beforeDeadline, outOfTimeWhen } from "./evaluation-draft-test-deadline.service.ts";
import { failedRun } from "./evaluation-draft-test-failure.service.ts";
import type { EvaluationEditorFlagService } from "./evaluation-editor-flag.service.ts";
import type { EvaluationVerdictRunService } from "./evaluation-verdict-run.service.ts";

type Input = ReturnType<typeof onlineEvaluationBacktestInputSchema.parse>;
type Draft = Input["draft"];

type EvaluationDraftBacktestDeps = Readonly<{
  flag: Pick<EvaluationEditorFlagService, "isOn">;
  datasets: Pick<DatasetApi, "findDatasetPage">;
  runner: Pick<EvaluationVerdictRunService, "runDraft">;
  costs: Pick<EvaluationCostService, "recordEntry">;
  /** Asked before the first call of each request. */
  budgets: Pick<EvaluationDraftBudgetService, "assertNotSpent">;
  /** Whether the member holds `cost:view`, through the same protections trace reads use. */
  traces: Pick<TraceApi, "resolveViewerProtections">;
  deadlineMs?: number;
}>;

/** One dataset row a backtest judges: its id, the variables its columns give, the expected text. */
type BacktestRowInput = Readonly<{
  rowId: string;
  variables: Record<string, unknown>;
  /** The expected column's text; "" when none was picked or the cell is empty. */
  expected: string;
}>;

/**
 * Runs an unsaved online evaluation on a page of a dataset, each variable read from a column,
 * and compares each verdict with the expected column. Nothing is reported, no cap counts it, and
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
    run: hook,
  }: {
    input: OnlineEvaluationBacktestInput;
    by: Readonly<{ id: string }>;
    /** Set by a background run, which stores every cost and hides them on read (ADR-281). */
    run?: BacktestRunHook;
  }): Promise<OnlineEvaluationBacktestResult> {
    const input = onlineEvaluationBacktestInputSchema.parse(raw);
    const { projectId, datasetId, columns, expectedColumn, limit, page: pageNumber, draft } = input;
    const deadlineMs = this.deps.deadlineMs ?? DRAFT_TEST_DEADLINE_MS;
    const signal = AbortSignal.timeout(deadlineMs);
    const bounded = <T>(read: Promise<T>) => beforeDeadline({ read, signal, deadlineMs });
    if (!(await bounded(this.deps.flag.isOn(projectId)))) {
      throw new OnlineEvaluationTestUnavailableError();
    }
    if (isTopicClusteringEngine(draft.engine)) {
      throw new OnlineEvaluationBacktestTopicsUnsupportedError();
    }
    // Read before any call is paid for, so a failed read costs nothing.
    const protections = await bounded(
      this.deps.traces.resolveViewerProtections({ projectId, userId: by.id }),
    );
    const page = await bounded(
      this.deps.datasets.findDatasetPage({
        projectId,
        slugOrId: datasetId,
        page: pageNumber,
        limit,
      }),
    );
    if (page === null) throw new OnlineEvaluationBacktestDatasetNotFoundError();
    const missing = backtestMissingColumnsOf({
      datasetColumns: page.columnTypes.map((column) => column.name),
      columns,
      expectedColumn,
    });
    if (missing.length > 0) throw new OnlineEvaluationBacktestColumnMissingError(missing);

    const inputs = page.datasetRecords.slice(0, hook?.rows).map((record) => ({
      rowId: record.id,
      variables: backtestVariablesOf({ entry: record.entry, columns }),
      expected: expectedColumn === null ? "" : expectedTextOf(record.entry[expectedColumn]),
    }));
    if (inputs.length > 0) {
      await bounded(this.deps.budgets.assertNotSpent({ projectId, draft }));
      await hook?.beforeCalls(inputs.map((row) => row.rowId));
    }
    const rows = await this.judgeAll({
      projectId,
      // The dataset's own id: the input may name it by its slug.
      datasetId: page.id,
      draft,
      userId: by.id,
      signal,
      inputs,
      ...(hook === undefined ? {} : { costIdOf: hook.costIdOf }),
    });
    const canSeeCosts = hook !== undefined || protections.canSeeCosts === true;
    return {
      rows: canSeeCosts ? rows : rows.map((row) => ({ ...row, costUsd: null })),
      rowCount: page.count,
      agreement: backtestTallyOf(rows.map((row) => row.agrees)),
      totalCostUsd: canSeeCosts ? rows.reduce((sum, row) => sum + (row.costUsd ?? 0), 0) : null,
      hasLateCosts: rows.some((row) => row.details === TIMED_OUT.details),
    };
  }

  /** Runs every row, a few at a time; a row not started before the deadline is skipped. */
  private async judgeAll({
    inputs,
    ...run
  }: {
    projectId: string;
    datasetId: string;
    draft: Draft;
    userId: string;
    signal: AbortSignal;
    costIdOf?: BacktestRunHook["costIdOf"];
    inputs: readonly BacktestRowInput[];
  }): Promise<OnlineEvaluationBacktestRow[]> {
    const rows: OnlineEvaluationBacktestRow[] = [];
    const isCategory = isCategoryDraft(run.draft);
    for (let start = 0; start < inputs.length; start += DRAFT_TEST_CONCURRENCY) {
      const batch = inputs.slice(start, start + DRAFT_TEST_CONCURRENCY);
      const judged = await Promise.all(
        batch.map(async ({ rowId, variables, expected }) => {
          const result = run.signal.aborted
            ? OUT_OF_TIME
            : await this.judgeOne({ ...run, rowId, variables });
          const {
            traceId: _rowId,
            conversationId: _none,
            ...verdict
          } = draftTestTraceOf({
            traceId: rowId,
            variables,
            result,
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
    signal,
    rowId,
    variables,
    costIdOf,
  }: {
    projectId: string;
    datasetId: string;
    draft: Draft;
    userId: string;
    signal: AbortSignal;
    rowId: string;
    variables: Record<string, unknown>;
    costIdOf?: BacktestRunHook["costIdOf"];
  }): Promise<SingleEvaluationResult> {
    const callFree = callFreeDraftResultOf({ engine: draft.engine, variables });
    if (callFree.kind === "answered") return callFree.result;
    const run = Promise.resolve()
      .then(() =>
        this.deps.runner.runDraft({
          projectId,
          evaluatorType: draft.evaluatorType,
          data: evaluatorDataOfVariables({ evaluatorType: draft.evaluatorType, variables }),
          settings: draft.settings,
          engine: draft.engine,
          ...(draft.workflowId === undefined ? {} : { workflowId: draft.workflowId }),
          ...(draft.evaluatorVersion === undefined
            ? {}
            : { evaluatorVersion: draft.evaluatorVersion }),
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
          datasetRow: { datasetId, rowId },
          ...(costIdOf === undefined ? {} : { costId: costIdOf(rowId) }),
          result,
        });
        return result;
      })
      .catch((error: unknown) => failedRun({ projectId, traceId: rowId, error }));
    return Promise.race([run, outOfTimeWhen(signal)]);
  }
}
