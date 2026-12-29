import type { Authorization, RestProjectCredentialPrincipal } from "@langwatch/authorization";
import type { SingleEvaluationResult } from "@langwatch/evaluator-contract";
import { moduleApi } from "@langwatch/module";

import type {
  ExecuteEvaluationCommandData,
  ReportEvaluationCommandData,
} from "./evaluation-event.commands.ts";
import type {
  GuardrailConversationInput,
  GuardrailConversationReading,
} from "./evaluation-guardrail-call.ts";
import type { EvaluateAnswer, PlainJsonEvaluateCall } from "./evaluation-repeated-call.ts";
import type {
  DatasetEvaluationRow,
  EvaluationCostRecord,
  EvaluationModelLookup,
  EvaluationMonitorSummary,
  EvaluationGuardrailsLookup,
  EvaluationSlugLookup,
  EvaluationSlugMatch,
  GuardrailCheckInput,
  GuardrailCheckOutcome,
  RunEvaluatorInput,
  SavedEvaluatorLookup,
  SavedEvaluatorResolution,
} from "./evaluation-rest.schemas.ts";
import type {
  CustomEvaluator,
  EvaluationInputs,
  EvaluationProjectScope,
  EvaluatorTestInput,
  EvaluatorTestResult,
  OnlineEvaluationBacktestInput,
  OnlineEvaluationBacktestResult,
  OnlineEvaluationTestInput,
  OnlineEvaluationTestPreview,
  OnlineEvaluationTestPreviewInput,
  OnlineEvaluationTestResult,
  OnlineEvaluationTraceBacktestInput,
  OnlineEvaluationTraceBacktestResult,
  OnlineEvaluationEstimate,
  OnlineEvaluationEstimateInput,
  RunTraceEvaluationInput,
  WarmupEvaluatorsInput,
} from "./evaluation-trpc.schemas.ts";
import type {
  ExecuteEvaluationCommand,
  UpsertEvaluationRunCommand,
} from "./evaluation.commands.ts";
import type {
  EvaluationUsageCount,
  EvaluatorOutcomeCount,
  EvaluatorOutcomeCountQuery,
  EvaluatorProjectUsageList,
  EvaluatorProjectUsageQuery,
  EvaluatorTypeUsage,
  EvaluatorVersionCoverageCount,
  EvaluatorTypeUsageQuery,
  ProjectLastEvaluation,
} from "./evaluation.ops.ts";
import type {
  MonitorPerformanceForProjectInput,
  MonitorPerformanceQuery,
  OnlineEvaluationPerformance,
  OnlineEvaluationResults,
  OnlineEvaluationBatches,
  OnlineEvaluationBatchesInput,
  OnlineEvaluationLatestResults,
  OnlineEvaluationLatestResultsInput,
  OnlineEvaluationResultsInput,
  OnlineEvaluationSummaries,
  OnlineEvaluationSummariesInput,
  OnlineEvaluationTopics,
  OnlineEvaluationTopicsInput,
} from "./evaluation.performance.ts";
import type {
  EvaluationInputsQuery,
  EvaluationOutcomesQuery,
  EvaluationRunLookup,
  EvaluationRunsByTraceQuery,
} from "./evaluation.queries.ts";
import type {
  EvaluationOutcomePage,
  EvaluationRunOutcome,
  EvaluationWarmup,
  EvaluatorCatalogue,
} from "./evaluation.responses.ts";
import type { EvaluationExecutionResult, EvaluationRunData } from "./evaluation.ts";
import type { EvaluatorRestTestInput, EvaluatorRestTestResult } from "./evaluator-test-rest.ts";
import type { TopicClusteringOutcome, TopicClusteringRequest } from "./langevals-clustering.ts";
import type {
  OnlineEvaluationBackfill,
  OnlineEvaluationBackfillPreview,
  OnlineEvaluationBackfillPreviewInput,
  OnlineEvaluationBackfillStartInput,
  OnlineEvaluationBackfillState,
  OnlineEvaluationBackfillStateInput,
  OnlineEvaluationBackfillStopInput,
} from "./online-evaluation-backfill.ts";
import type {
  OnlineEvaluationRestBacktestInput,
  OnlineEvaluationRestBacktestResult,
  OnlineEvaluationRestDatasetBacktestInput,
  OnlineEvaluationRestDatasetBacktestResult,
  OnlineEvaluationRestPreview,
  OnlineEvaluationRestPreviewInput,
  OnlineEvaluationRestTestInput,
  OnlineEvaluationRestTestResult,
} from "./online-evaluation-test-rest.ts";
import type {
  StoredErrorLeftoversPage,
  StoredErrorLeftoversQuery,
} from "./stored-error-leftovers.ts";

/** Who reads an online evaluation: a signed-in member, or the credential of a REST request. */
export type OnlineEvaluationReader =
  | Readonly<{ id: string }>
  | Readonly<{ credential: RestProjectCredentialPrincipal }>;

/** A paid run asked for over a key, before anything of it runs. */
export type OnlineEvaluationTestSpendingRequest = Readonly<{
  projectId: string;
  action: "test" | "backtest";
  input:
    | OnlineEvaluationRestTestInput
    | OnlineEvaluationRestBacktestInput
    | OnlineEvaluationRestDatasetBacktestInput
    | EvaluatorRestTestInput;
}>;

/** What a paid run judges with, how much of it, and the most it may spend. */
export type OnlineEvaluationPaidTest = Readonly<{
  isPaid: true;
  subject: "online evaluation" | "evaluator";
  name: string;
  /** The most it judges, in words: `10 traces`. */
  most: string;
  limitUsd: number;
  /**
   * False where LangWatch cannot read what a call costs, so the limit cannot stop the run: a
   * workflow, custom code, the organization's own decision model, a model with no known price.
   */
  isCostReadable: boolean;
  /** What it judges with and the traces it reads, for a yes to cover; no card shows it. */
  runsOn: Readonly<Record<string, unknown>>;
}>;

export type OnlineEvaluationTestStart = OnlineEvaluationPaidTest | Readonly<{ isPaid: false }>;

/** One request of an API key that tests an online evaluation; the signal ends when it hangs up. */
export type OnlineEvaluationKeyRequest<Input> = Readonly<{
  projectId: string;
  input: Input;
  by: Extract<OnlineEvaluationReader, { credential: unknown }>;
  signal?: AbortSignal | undefined;
  /** Told what a paid run starts before anything is read or judged; a throw stops it. */
  onStart?: ((start: OnlineEvaluationTestStart) => void) | undefined;
}>;

/** The complete callable Evaluation capability shared by process peers. */
export interface EvaluationApi {
  /** Every evaluator, with what this install and this project are missing for it. */
  listEvaluators(input: EvaluationProjectScope): Promise<EvaluatorCatalogue>;
  /** The project's own workflow-backed evaluators. */
  listCustomEvaluators(input: EvaluationProjectScope): Promise<CustomEvaluator[]>;
  /** Scores one stored trace now, and reports the verdict onto the pipeline. */
  runTraceEvaluation(
    input: RunTraceEvaluationInput,
    by: Readonly<{ id: string }>,
  ): Promise<EvaluationRunOutcome>;
  /**
   * Runs an unsaved online evaluation on a few recent traces its query matches, as the member;
   * reports nothing and writes each priced call as an EVALUATION_TEST cost row (ADR-244).
   */
  testOnlineEvaluation(
    input: OnlineEvaluationTestInput,
    by: Readonly<{ id: string }>,
  ): Promise<OnlineEvaluationTestResult>;
  /** Runs an unsaved online evaluation on a dataset's first rows as the member; reports nothing. */
  backtestOnlineEvaluation(options: {
    input: OnlineEvaluationBacktestInput;
    by: Readonly<{ id: string }>;
  }): Promise<OnlineEvaluationBacktestResult>;
  /** Runs an unsaved evaluator on the rows given, as the member; reports nothing. */
  testEvaluator(options: {
    input: EvaluatorTestInput;
    by: Readonly<{ id: string }>;
  }): Promise<EvaluatorTestResult>;
  /**
   * Runs an unsaved online evaluation on the latest past traces its query matched, as the member,
   * each verdict set beside the saved evaluation's stored one; reports nothing.
   */
  backtestOnlineEvaluationOnTraces(options: {
    input: OnlineEvaluationTraceBacktestInput;
    by: Readonly<{ id: string }>;
  }): Promise<OnlineEvaluationTraceBacktestResult>;
  /** The traces a test of the draft's query would run on, as the member; no judge runs. */
  previewOnlineEvaluationTest(options: {
    input: OnlineEvaluationTestPreviewInput;
    by: Readonly<{ id: string }>;
  }): Promise<OnlineEvaluationTestPreview>;
  /** The traces a saved evaluation or a query picks, as the API key; no judge runs. */
  previewOnlineEvaluationForKey(
    request: OnlineEvaluationKeyRequest<OnlineEvaluationRestPreviewInput>,
  ): Promise<OnlineEvaluationRestPreview>;
  /**
   * What a paid run over a key would start, for the yes Langy asks first, or that it costs
   * nothing. Refuses what the run itself would refuse, and judges nothing.
   */
  previewKeyTestSpending(
    request: OnlineEvaluationTestSpendingRequest,
  ): Promise<OnlineEvaluationTestStart>;
  /**
   * Test it as an API key: the page's run under a spending limit, with what it cost. Refused
   * without a limit when the evaluator can cost money, and while a budget blocks.
   */
  testOnlineEvaluationForKey(
    request: OnlineEvaluationKeyRequest<OnlineEvaluationRestTestInput>,
  ): Promise<OnlineEvaluationRestTestResult>;
  /** The same on past traces, beside the verdicts the saved evaluation stored for them. */
  backtestOnlineEvaluationForKey(
    request: OnlineEvaluationKeyRequest<OnlineEvaluationRestBacktestInput>,
  ): Promise<OnlineEvaluationRestBacktestResult>;
  /** The same on a dataset's first rows, beside the expected answers. */
  backtestOnlineEvaluationOnDatasetForKey(
    request: OnlineEvaluationKeyRequest<OnlineEvaluationRestDatasetBacktestInput>,
  ): Promise<OnlineEvaluationRestDatasetBacktestResult>;
  /** An evaluator, saved or not, judging rows the caller typed: the same limit and answer. */
  testEvaluatorForKey(
    request: OnlineEvaluationKeyRequest<EvaluatorRestTestInput>,
  ): Promise<EvaluatorRestTestResult>;
  /** Nudges the evaluator runtime ahead of a run. */
  warmupEvaluators(input: WarmupEvaluatorsInput): Promise<EvaluationWarmup>;
  executeForTrace(input: ExecuteEvaluationCommand): Promise<EvaluationExecutionResult>;
  upsertRun(input: UpsertEvaluationRunCommand): Promise<void>;
  upsertRuns(input: UpsertEvaluationRunCommand[]): Promise<void>;
  getRunByEvaluationId(input: EvaluationRunLookup): Promise<EvaluationRunData>;
  findRunByEvaluationId(input: EvaluationRunLookup): Promise<EvaluationRunData | null>;
  findRunsByTraceId(input: EvaluationRunsByTraceQuery): Promise<EvaluationRunData[]>;
  /**
   * One run's inputs, offloaded ones read back, for a job acting as the project (an automation
   * writing a dataset row); empty when the run or its inputs are gone. Members read `findInputs`.
   */
  resolveRunInputs(input: EvaluationRunLookup): Promise<Record<string, unknown>>;
  /** A page of one project's finished evaluations on a trace, oldest first; for backfills. */
  listEvaluationOutcomes(input: EvaluationOutcomesQuery): Promise<EvaluationOutcomePage>;
  /**
   * Read through the proof; the preview when only the preview was kept; null when none are stored
   * or the viewer may not read content.
   */
  findInputs(
    input: EvaluationInputsQuery & { authorization: Authorization; userId: string | null },
  ): Promise<EvaluationInputs>;
  getMonitorPerformance(input: MonitorPerformanceQuery): Promise<OnlineEvaluationPerformance[]>;
  /** The seven-day trend of every monitor the project has; none when it has no monitors. */
  findMonitorPerformance(
    input: MonitorPerformanceForProjectInput,
  ): Promise<OnlineEvaluationPerformance[]>;
  /**
   * Matched traces, judge calls and cost a day of a draft online evaluation (ADR-243), counted
   * with what the member or the API key asking may read.
   */
  estimateOnlineEvaluationCost(
    input: OnlineEvaluationEstimateInput,
    by: OnlineEvaluationReader,
  ): Promise<OnlineEvaluationEstimate>;
  /**
   * What {@link estimateOnlineEvaluationCost} answered this person or key for exactly this draft
   * in the last 5 minutes, empty when it did not (ADR-243). Reads the cache and counts nothing.
   */
  findCachedOnlineEvaluationCosts(
    input: OnlineEvaluationEstimateInput,
    by: Readonly<{ askerId: string }>,
  ): Promise<{ costPerDayUsd: number; isAtLeast: boolean }[]>;
  /** Runs, result and cost a day of every online evaluation over the last seven days (ADR-245). */
  listOnlineEvaluationSummaries(
    input: OnlineEvaluationSummariesInput,
    by: OnlineEvaluationReader,
  ): Promise<OnlineEvaluationSummaries>;
  /** One online evaluation's results over a window, split by evaluator version (ADR-245). */
  getOnlineEvaluationResults(
    input: OnlineEvaluationResultsInput,
    by: OnlineEvaluationReader,
  ): Promise<OnlineEvaluationResults>;
  /** One online evaluation's newest results in a window, newest first (ADR-245). */
  listOnlineEvaluationLatestResults(
    input: OnlineEvaluationLatestResultsInput,
    by: OnlineEvaluationReader,
  ): Promise<OnlineEvaluationLatestResults>;
  /** A batch-level online evaluation's windows, newest first, with N of M judged (ADR-261). */
  listOnlineEvaluationBatches(
    input: OnlineEvaluationBatchesInput,
    by: OnlineEvaluationReader,
  ): Promise<OnlineEvaluationBatches>;
  /** The evaluation's newest backfill, its amounts only for a member who sees costs (ADR-277). */
  getOnlineEvaluationBackfill(
    input: OnlineEvaluationBackfillStateInput,
    by: Readonly<{ id: string }>,
  ): Promise<OnlineEvaluationBackfillState>;
  /** What a backfill from a date would judge and cost; it judges nothing. */
  previewOnlineEvaluationBackfill(
    input: OnlineEvaluationBackfillPreviewInput,
    by: Readonly<{ id: string }>,
  ): Promise<OnlineEvaluationBackfillPreview>;
  startOnlineEvaluationBackfill(
    input: OnlineEvaluationBackfillStartInput,
    by: Readonly<{ id: string }>,
  ): Promise<OnlineEvaluationBackfill>;
  stopOnlineEvaluationBackfill(
    input: OnlineEvaluationBackfillStopInput,
    by: Readonly<{ id: string }>,
  ): Promise<OnlineEvaluationBackfill>;
  /** A topic clustering evaluation's topics over a window, with the share resolved (ADR-262). */
  listOnlineEvaluationTopics(input: OnlineEvaluationTopicsInput): Promise<OnlineEvaluationTopics>;
  /** Online evaluator runs scheduled in `[since, until)` per project: counts and codes only. */
  countEvaluatorOutcomes(input: EvaluatorOutcomeCountQuery): Promise<EvaluatorOutcomeCount[]>;
  /** Each project's newest run scheduled in `[since, until)`; one that ran none is left out. */
  findLastEvaluations(input: EvaluatorOutcomeCountQuery): Promise<ProjectLastEvaluation[]>;
  /** Every tenant's runs in `[since, until)` per evaluator type, busiest first (ADR-202). */
  countEvaluatorUsageByType(input: EvaluatorTypeUsageQuery): Promise<EvaluatorTypeUsage[]>;
  /** Every tenant's runs in `[since, until)` per evaluator type, with and without a version. */
  countEvaluatorVersionCoverage(
    input: EvaluatorTypeUsageQuery,
  ): Promise<EvaluatorVersionCoverageCount>;
  /** Every tenant's runs of one evaluator type in `[since, until)` per project, busiest first,
   * up to a cap; `truncated` when more projects ran it. */
  countEvaluatorRunsByProject(
    input: EvaluatorProjectUsageQuery,
  ): Promise<EvaluatorProjectUsageList>;
  /** Projects whose stored error texts still hold a key, with counts and why each row is kept. */
  listStoredErrorLeftovers(input: StoredErrorLeftoversQuery): Promise<StoredErrorLeftoversPage>;
  /** The usage report's figures: online runs scheduled from `since`, failed and skipped apart. */
  countUsage(input: {
    projectIds: readonly string[];
    since: number;
  }): Promise<EvaluationUsageCount>;

  // The public evaluation doors: the evaluate paths reach the same capability
  // every other caller does.

  /** Runs one evaluator over one input, and never rejects for a domain reason. */
  runEvaluator(input: RunEvaluatorInput): Promise<SingleEvaluationResult>;
  /** Runs one guardrail's evaluator until its deadline or the caller's abort; records its cost. */
  checkGuardrail(input: GuardrailCheckInput): Promise<GuardrailCheckOutcome>;
  /**
   * Whether the project's REST and SDK guardrails pass only what their evaluator judged
   * (ADR-282, `release_online_evaluations_editor`). Two exceptions: a disabled monitor passes, and
   * the Python SDK passes a call that got no answer, except for PII detection.
   */
  guardrailCallsFailClosed(input: Readonly<{ projectId: string }>): Promise<boolean>;
  /** The stored conversation a guardrail call names by `thread_id`, as its key may read it. */
  readGuardrailConversation(
    input: GuardrailConversationInput,
  ): Promise<GuardrailConversationReading>;
  /**
   * A plain JSON call's answer within 95 s, else `EvaluationResponseTimeoutError`; marking the
   * judge adds at most 1 s, inside the edge's 100 s cut. Best effort: a plain JSON resend while it
   * runs, or within 2 minutes of a verdict it reached, gets that verdict instead of a second judge.
   */
  answerPlainJsonCall<A extends EvaluateAnswer>(input: PlainJsonEvaluateCall<A>): Promise<A>;
  /** One saved evaluator, ready to run; throws when no evaluator answers to it. */
  resolveSavedEvaluator(input: SavedEvaluatorLookup): Promise<SavedEvaluatorResolution>;
  /** One monitor by slug, or null. */
  findMonitorBySlug(input: EvaluationSlugLookup): Promise<EvaluationMonitorSummary | null>;
  /** Whether a saved PII evaluator has guardrails and every one of them is switched off. */
  isPiiGuardrailSwitchedOff(input: EvaluationGuardrailsLookup): Promise<boolean>;
  /** One dataset by slug, or null. */
  findDatasetBySlug(input: EvaluationSlugLookup): Promise<EvaluationSlugMatch | null>;
  /** The model the project's cascade resolves for one feature key, or null. */
  findModelForFeature(input: EvaluationModelLookup): Promise<string | null>;
  /** Records what a run of an evaluator cost. */
  recordEvaluationCost(input: EvaluationCostRecord): Promise<EvaluationSlugMatch>;
  /** Records one row of a dataset evaluation. */
  recordDatasetEvaluationRow(input: DatasetEvaluationRow): Promise<void>;
  /** Reports one verdict onto the evaluation processing pipeline. */
  reportEvaluation(data: ReportEvaluationCommandData): Promise<void>;
  /** Queues a trace's online evaluation with the trigger's delay and dedup. */
  queueTraceEvaluation(data: ExecuteEvaluationCommandData): Promise<void>;
  /** The evaluation half of a trigger's legacy filters against a trace's runs. */
  matchesEvaluationFilters(input: {
    filters: Readonly<Record<string, unknown>>;
    evaluations: EvaluationRunData[];
  }): boolean;
  /** One topic-clustering call to langevals, staging an oversized body; aborts with the signal. */
  requestTopicClustering(input: TopicClusteringRequest): Promise<TopicClusteringOutcome>;
}

export const EvaluationApi = moduleApi<EvaluationApi>()("evaluation");
