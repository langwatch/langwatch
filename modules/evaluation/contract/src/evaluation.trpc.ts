/**
 * Every `evaluations.*` procedure, declared once. The names are the browser's
 * cache keys, so they are the wire names the surface has always called.
 * @see specs/evaluators/azure-safety-byok-gating.feature
 */
import { defineTrpcContract } from "@langwatch/module";

import {
  customEvaluatorSchema,
  evaluationInputsInputSchema,
  evaluationInputsSchema,
  evaluationProjectScopeSchema,
  evaluatorTestInputSchema,
  evaluatorTestResultSchema,
  onlineEvaluationBacktestInputSchema,
  onlineEvaluationBacktestResultSchema,
  onlineEvaluationBacktestRunFindInputSchema,
  onlineEvaluationBacktestRunFoundSchema,
  onlineEvaluationBacktestRunRowsInputSchema,
  onlineEvaluationBacktestRunRowsSchema,
  onlineEvaluationBacktestRunStartedSchema,
  onlineEvaluationBacktestRunStartInputSchema,
  onlineEvaluationBacktestRunStopInputSchema,
  onlineEvaluationBacktestRunStopRequestedSchema,
  onlineEvaluationEstimateInputSchema,
  onlineEvaluationEstimateSchema,
  onlineEvaluationTestInputSchema,
  onlineEvaluationTestPreviewInputSchema,
  onlineEvaluationTestPreviewSchema,
  onlineEvaluationTestResultSchema,
  onlineEvaluationTraceBacktestInputSchema,
  onlineEvaluationTraceBacktestResultSchema,
  runTraceEvaluationInputSchema,
  warmupEvaluatorsInputSchema,
} from "./evaluation-trpc.schemas.ts";
import {
  monitorPerformanceForProjectInputSchema,
  onlineEvaluationBatchesInputSchema,
  onlineEvaluationBatchesSchema,
  onlineEvaluationLatestResultsInputSchema,
  onlineEvaluationLatestResultsSchema,
  onlineEvaluationPerformanceSchema,
  onlineEvaluationResultsInputSchema,
  onlineEvaluationResultsSchema,
  onlineEvaluationSummariesInputSchema,
  onlineEvaluationSummariesSchema,
  onlineEvaluationTopicsInputSchema,
  onlineEvaluationTopicsSchema,
} from "./evaluation.performance.ts";
import {
  evaluationRunOutcomeSchema,
  evaluationWarmupSchema,
  evaluatorCatalogueSchema,
} from "./evaluation.responses.ts";
import {
  onlineEvaluationBackfillPreviewInputSchema,
  onlineEvaluationBackfillPreviewSchema,
  onlineEvaluationBackfillSchema,
  onlineEvaluationBackfillStartInputSchema,
  onlineEvaluationBackfillStateInputSchema,
  onlineEvaluationBackfillStateSchema,
  onlineEvaluationBackfillStopInputSchema,
} from "./online-evaluation-backfill.ts";

export const evaluationTrpc = defineTrpcContract("evaluations")
  /**
   * Every evaluator LangWatch knows, each annotated with the environment
   * variables this project is missing and whether this install carries its
   * code at all.
   */
  .query("availableEvaluators")
  .withInput(evaluationProjectScopeSchema)
  .withOutput(evaluatorCatalogueSchema)

  /** The project's own workflow-backed evaluators. */
  .query("availableCustomEvaluators")
  .withInput(evaluationProjectScopeSchema)
  .withOutput(customEvaluatorSchema.array())

  /**
   * Scores one trace with one evaluator, now, and reports the result into the
   * evaluation pipeline.
   */
  .mutation("runEvaluation")
  .withInput(runTraceEvaluationInputSchema)
  .withOutput(evaluationRunOutcomeSchema)

  /**
   * Runs an unsaved online evaluation on up to 10 traces of the last 7 days its query matches, or
   * on the previewed `traceIds` it still matches. Reports nothing; each call's cost is an
   * EVALUATION_TEST cost row (ADR-244).
   */
  .mutation("testOnlineEvaluation")
  .withInput(onlineEvaluationTestInputSchema)
  .withOutput(onlineEvaluationTestResultSchema)

  /**
   * Runs an unsaved online evaluation on a dataset's first rows, each variable read from a column,
   * and compares each verdict with an expected column. Reports nothing; each call's cost is an
   * EVALUATION_TEST cost row.
   */
  .mutation("backtestOnlineEvaluation")
  .withInput(onlineEvaluationBacktestInputSchema)
  .withOutput(onlineEvaluationBacktestResultSchema)

  /**
   * Runs an unsaved evaluator on rows the member typed, edited or picked, and compares each verdict
   * with the row's expected answer. Reports nothing; each call's cost is an EVALUATION_TEST cost
   * row.
   */
  .mutation("testEvaluator")
  .withInput(evaluatorTestInputSchema)
  .withOutput(evaluatorTestResultSchema)

  /**
   * Runs an unsaved online evaluation on the latest traces its query matched over a window, and
   * compares each verdict with the one the saved evaluation stored for that trace. Reports
   * nothing; each call's cost is an EVALUATION_TEST cost row.
   */
  .mutation("backtestOnlineEvaluationOnTraces")
  .withInput(onlineEvaluationTraceBacktestInputSchema)
  .withOutput(onlineEvaluationTraceBacktestResultSchema)

  /**
   * Starts a backtest the worker judges in the background, on up to 200 past traces or 1,000
   * dataset rows. Answers with its id before any row is judged (ADR-284).
   */
  .mutation("startOnlineEvaluationBacktestRun")
  .withInput(onlineEvaluationBacktestRunStartInputSchema)
  .withOutput(onlineEvaluationBacktestRunStartedSchema)

  /** Ends a background backtest before its next page; one that already ended stays as it is. */
  .mutation("stopOnlineEvaluationBacktestRun")
  .withInput(onlineEvaluationBacktestRunStopInputSchema)
  .withOutput(onlineEvaluationBacktestRunStopRequestedSchema)

  /** The latest background backtest of an evaluation from the last day, with its progress. */
  .query("getOnlineEvaluationBacktestRun")
  .withInput(onlineEvaluationBacktestRunFindInputSchema)
  .withOutput(onlineEvaluationBacktestRunFoundSchema)

  /** A background backtest's judged rows, a page at a time, all or those that disagree. */
  .query("listOnlineEvaluationBacktestRunRows")
  .withInput(onlineEvaluationBacktestRunRowsInputSchema)
  .withOutput(onlineEvaluationBacktestRunRowsSchema)

  /**
   * The traces a test of the draft's query would run on, with their variables, before any judge
   * runs: the test's reads alone, calling no evaluator and writing no cost (ADR-244).
   */
  .query("previewOnlineEvaluationTest")
  .withInput(onlineEvaluationTestPreviewInputSchema)
  .withOutput(onlineEvaluationTestPreviewSchema)

  /** Keeps the evaluator runtime warm ahead of a run. */
  .mutation("warmupLambda")
  .withInput(warmupEvaluatorsInputSchema)
  .withOutput(evaluationWarmupSchema)

  /**
   * The last seven days of score and pass rate for each of the project's
   * monitors, against the same previous window the analytics page compares to.
   */
  .query("getMonitorPerformanceForProject")
  .withInput(monitorPerformanceForProjectInputSchema)
  .withOutput(onlineEvaluationPerformanceSchema.array())

  /**
   * What one evaluation was run over, for the trace drawer's evaluation card. Keyed by
   * evaluationId, which is only tenant-scoped, so it stays project-gated, never share-public.
   * Moved from `traces.getEvaluationInputs` with its owner (CD-2; T1 D2, 2026-10-08).
   */
  .query("getEvaluationInputs")
  .withInput(evaluationInputsInputSchema)
  .withOutput(evaluationInputsSchema)

  /**
   * The cost strip of a draft online evaluation: matched traces, judge calls and cost a day.
   * Ask after ONLINE_EVALUATION_ESTIMATE_DEBOUNCE_MS without an edit (ADR-243).
   */
  .query("estimateOnlineEvaluationCost")
  .withInput(onlineEvaluationEstimateInputSchema)
  .withOutput(onlineEvaluationEstimateSchema)

  /** The online evaluations list: each one's runs, result and cost a day over 7 days (ADR-245). */
  .query("listOnlineEvaluationSummaries")
  .withInput(onlineEvaluationSummariesInputSchema)
  .withOutput(onlineEvaluationSummariesSchema)

  /** One online evaluation's Results tab over any window, split by version (ADR-245). */
  .query("getOnlineEvaluationResults")
  .withInput(onlineEvaluationResultsInputSchema)
  .withOutput(onlineEvaluationResultsSchema)

  /** The Results tab's latest results: one evaluation's newest, details redacted (ADR-245). */
  .query("listOnlineEvaluationLatestResults")
  .withInput(onlineEvaluationLatestResultsInputSchema)
  .withOutput(onlineEvaluationLatestResultsSchema)

  /** A batch-level online evaluation's windows, newest first, with N of M judged (ADR-261). */
  .query("listOnlineEvaluationBatches")
  .withInput(onlineEvaluationBatchesInputSchema)
  .withOutput(onlineEvaluationBatchesSchema)

  /** The evaluation's newest backfill and whether it can be backfilled (ADR-277). */
  .query("getOnlineEvaluationBackfill")
  .withInput(onlineEvaluationBackfillStateInputSchema)
  .withOutput(onlineEvaluationBackfillStateSchema)

  /** What a backfill from a date would judge and cost; it judges nothing. */
  .query("previewOnlineEvaluationBackfill")
  .withInput(onlineEvaluationBackfillPreviewInputSchema)
  .withOutput(onlineEvaluationBackfillPreviewSchema)

  .mutation("startOnlineEvaluationBackfill")
  .withInput(onlineEvaluationBackfillStartInputSchema)
  .withOutput(onlineEvaluationBackfillSchema)

  /** Stops it for good; traces already judged keep their results. */
  .mutation("stopOnlineEvaluationBackfill")
  .withInput(onlineEvaluationBackfillStopInputSchema)
  .withOutput(onlineEvaluationBackfillSchema)

  /** A topic clustering evaluation's topics, with the share another evaluation passed (ADR-262). */
  .query("listOnlineEvaluationTopics")
  .withInput(onlineEvaluationTopicsInputSchema)
  .withOutput(onlineEvaluationTopicsSchema)
  .build();
