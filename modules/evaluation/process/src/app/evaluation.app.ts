import { AnalyticsApi } from "@langwatch/analytics-contract";
import { AnnotationApi } from "@langwatch/annotation-contract";
import { internalActor } from "@langwatch/authorization";
import { AuthzApi } from "@langwatch/authz-contract";
import { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import { DataRetentionApi } from "@langwatch/data-retention-contract";
import { DatasetApi } from "@langwatch/dataset-contract";
import { EntitlementApi } from "@langwatch/entitlement-contract";
import {
  AZURE_SAFETY_ENV_VARS,
  deriveEvaluatorId,
  EvaluationApi,
  evaluationBrowserConfig,
  evaluationConfig,
  isAzureEvaluatorType,
  type CustomEvaluator,
  type EvaluationServerConfig,
  type DatasetEvaluationRow,
  type EvaluationApi as EvaluationApiContract,
  type EvaluationCostRecord,
  type EvaluationModelLookup,
  type EvaluationMonitorSummary,
  type EvaluationProjectScope,
  type EvaluationRunOutcome,
  type EvaluationGuardrailsLookup,
  type EvaluationSlugLookup,
  type EvaluationSlugMatch,
  type ExecuteEvaluationCommandData,
  type ReportEvaluationCommandData,
  type RunEvaluatorInput,
  type SavedEvaluatorLookup,
  type SavedEvaluatorResolution,
  type EvaluationWarmup,
  type EvaluatorCatalogue,
  type EvaluatorRestTestInput,
  type EvaluatorRestTestResult,
  type EvaluatorTestInput,
  type EvaluatorTestResult,
  type OnlineEvaluationBacktestInput,
  type OnlineEvaluationBacktestResult,
  type OnlineEvaluationTraceBacktestInput,
  type OnlineEvaluationTraceBacktestResult,
  type OnlineEvaluationTestInput,
  type OnlineEvaluationTestPreview,
  type OnlineEvaluationTestPreviewInput,
  type OnlineEvaluationTestResult,
  type OnlineEvaluationKeyRequest,
  type OnlineEvaluationRestBacktestInput,
  type OnlineEvaluationRestBacktestResult,
  type OnlineEvaluationRestDatasetBacktestInput,
  type OnlineEvaluationRestDatasetBacktestResult,
  type OnlineEvaluationRestPreview,
  type OnlineEvaluationRestPreviewInput,
  type OnlineEvaluationRestTestInput,
  type OnlineEvaluationRestTestResult,
  type OnlineEvaluationTestSpendingRequest,
  type OnlineEvaluationTestStart,
  type RunTraceEvaluationInput,
  type WarmupEvaluatorsInput,
} from "@langwatch/evaluation-contract";
import {
  AVAILABLE_EVALUATORS,
  EvaluatorApi,
  PII_DETECTION_EVALUATOR,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { EventingCommands } from "@langwatch/eventing";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import { generate } from "@langwatch/ksuid";
import { ModelProviderApi } from "@langwatch/model-provider-contract";
import { MonitorApi } from "@langwatch/monitor-contract";
import { NotificationService } from "@langwatch/notification-contract";
import { createLogger } from "@langwatch/observability";
import { OrganizationApi } from "@langwatch/organization-contract";
import type { FeatureSetup } from "@langwatch/process";
import { ProjectApi } from "@langwatch/project-contract";
import { openAiApiKey, Secret } from "@langwatch/secrets";
import { StoredObjectApi } from "@langwatch/stored-object-contract";
import { nowInstant } from "@langwatch/time";
import { TraceApi } from "@langwatch/trace-contract";
import { UserApi } from "@langwatch/user-contract";
import { WorkflowApi } from "@langwatch/workflow-contract";

import type { EvaluationChannels } from "../channels/evaluation.channels.ts";
import type { EvaluationBatchPipeline } from "../eventing/evaluation-batch.pipeline.ts";
import {
  buildEvaluationCorrectionPipeline,
  type EvaluationCorrectionPipeline,
} from "../eventing/evaluation-correction.pipeline.ts";
import { ExecuteEvaluationCommand } from "../eventing/evaluation-execution.intent.ts";
import type { EvaluationLifecyclePipeline } from "../eventing/evaluation-lifecycle.pipeline.ts";
import type { EvaluationMicrobatchPipeline } from "../eventing/evaluation-microbatch.pipeline.ts";
import {
  EvaluationProcessingPipelineAdapter,
  type EvaluationProcessingPipeline,
  type EvaluationPeerReactions,
} from "../eventing/evaluation-processing-definition.pipeline.ts";
import { EvaluationProcessingStoresAdapter } from "../eventing/evaluation-processing-stores.pipeline.ts";
import {
  buildEvaluationProviderSpendPipeline,
  type EvaluationProviderSpendPipeline,
} from "../eventing/evaluation-provider-spend.pipeline.ts";
import { createLogEvaluationResultReport } from "../eventing/log-evaluation-result.subscriber.ts";
import { createTraceCollectorEvaluationReport } from "../eventing/trace-collector-evaluation.subscriber.ts";
import { createTraceCustomEvaluationSync } from "../eventing/trace-custom-evaluation-sync.subscriber.ts";
import { createTraceEvaluationTrigger } from "../eventing/trace-evaluation-trigger.subscriber.ts";
import { EvaluationBackfillPageService } from "../features/backfill/services/evaluation-backfill-page.service.ts";
import { EvaluationBackfillProgressService } from "../features/backfill/services/evaluation-backfill-progress.service.ts";
import { EvaluationBackfillRunService } from "../features/backfill/services/evaluation-backfill-run.service.ts";
import { EvaluationBackfillService } from "../features/backfill/services/evaluation-backfill.service.ts";
import { EvaluationBatchClockService } from "../features/batch/services/evaluation-batch-clock.service.ts";
import {
  EvaluationBatchItemInputsService,
  type StoredInputsResolution,
} from "../features/batch/services/evaluation-batch-item-inputs.service.ts";
import { EvaluationBatchLateTracesService } from "../features/batch/services/evaluation-batch-late-traces.service.ts";
import { EvaluationBatchResultsService } from "../features/batch/services/evaluation-batch-results.service.ts";
import { EvaluationBatchRunService } from "../features/batch/services/evaluation-batch-run.service.ts";
import { EvaluationBatchSettleService } from "../features/batch/services/evaluation-batch-settle.service.ts";
import { EvaluationDependentDispatchService } from "../features/dependent/services/evaluation-dependent-dispatch.service.ts";
import { EvaluationDependentPresenceService } from "../features/dependent/services/evaluation-dependent-presence.service.ts";
import { OnlineEvaluationEstimateRatesService } from "../features/estimate/services/online-evaluation-estimate-rates.service.ts";
import { OnlineEvaluationEstimateService } from "../features/estimate/services/online-evaluation-estimate.service.ts";
import { AzureSafetyCredentialsService } from "../features/evaluators/services/azure-safety-credentials.service.ts";
import { EvaluationSavedEvaluatorService } from "../features/evaluators/services/evaluation-saved-evaluator.service.ts";
import { EvaluatorEnvironmentService } from "../features/evaluators/services/evaluator-environment.service.ts";
import { EvaluatorModelEnvService } from "../features/evaluators/services/evaluator-model-env.service.ts";
import { LangevalsClusteringService } from "../features/evaluators/services/langevals-clustering.service.ts";
import { LangevalsEvaluatorService } from "../features/evaluators/services/langevals-evaluator.service.ts";
import { LangevalsProviderSpendHandOffService } from "../features/evaluators/services/langevals-provider-spend-hand-off.service.ts";
import { LangevalsProviderSpendService } from "../features/evaluators/services/langevals-provider-spend.service.ts";
import { LangevalsRequestCountService } from "../features/evaluators/services/langevals-request-count.service.ts";
import { WorkflowEvaluationService } from "../features/evaluators/services/workflow-evaluation.service.ts";
import { EvaluationConfirmedOrganizationService } from "../features/execution/services/evaluation-confirmed-organization.service.ts";
import { EvaluationConversationMarkService } from "../features/execution/services/evaluation-conversation-mark.service.ts";
import { EvaluationCostService } from "../features/execution/services/evaluation-cost.service.ts";
import { EvaluationDraftBacktestService } from "../features/execution/services/evaluation-draft-backtest.service.ts";
import { EvaluationDraftExamplesService } from "../features/execution/services/evaluation-draft-examples.service.ts";
import { EvaluationDraftPreconditionService } from "../features/execution/services/evaluation-draft-precondition.service.ts";
import { EvaluationDraftTestService } from "../features/execution/services/evaluation-draft-test.service.ts";
import { EvaluationEditorFlagService } from "../features/execution/services/evaluation-editor-flag.service.ts";
import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import { EvaluationExecutionMetricsService } from "../features/execution/services/evaluation-execution-metrics.service.ts";
import { EvaluationExecutionPreparationService } from "../features/execution/services/evaluation-execution-preparation.service.ts";
import { EvaluationExecutionReceiptService } from "../features/execution/services/evaluation-execution-receipt.service.ts";
import { EvaluationExecutionService } from "../features/execution/services/evaluation-execution.service.ts";
import { EvaluationFilterMatchingService } from "../features/execution/services/evaluation-filter-matching.service.ts";
import { EvaluationGuardrailCallService } from "../features/execution/services/evaluation-guardrail-call.service.ts";
import { EvaluationGuardrailCheckService } from "../features/execution/services/evaluation-guardrail-check.service.ts";
import { FlaggedEvaluationInputsOffloadService } from "../features/execution/services/evaluation-inputs-offload-switch.service.ts";
import {
  EVAL_INPUTS_PREVIEW_BYTES,
  EvaluationInputsOffloadService,
} from "../features/execution/services/evaluation-inputs-offload.service.ts";
import { EvaluationJudgeMediaService } from "../features/execution/services/evaluation-judge-media.service.ts";
import { EvaluationLlmJudgeService } from "../features/execution/services/evaluation-llm-judge.service.ts";
import { EvaluationLoopMetricsService } from "../features/execution/services/evaluation-loop-metrics.service.ts";
import { EvaluationModelCascadeService } from "../features/execution/services/evaluation-model-cascade.service.ts";
import { EvaluationMonitorJudgmentsService } from "../features/execution/services/evaluation-monitor-judgments.service.ts";
import { EvaluationQueryMatchService } from "../features/execution/services/evaluation-query-match.service.ts";
import { EvaluationResultColumnsService } from "../features/execution/services/evaluation-result-columns.service.ts";
import { EvaluationRetiredEvaluatorService } from "../features/execution/services/evaluation-retired-evaluator.service.ts";
import { EvaluationSettingsRecoverySwitchService } from "../features/execution/services/evaluation-settings-recovery-switch.service.ts";
import { EvaluationSpanDigestService } from "../features/execution/services/evaluation-span-digest.service.ts";
import { EvaluationStuckRunSweepService } from "../features/execution/services/evaluation-stuck-run-sweep.service.ts";
import { EvaluationTraceBacktestService } from "../features/execution/services/evaluation-trace-backtest.service.ts";
import { EvaluationVerdictRunService } from "../features/execution/services/evaluation-verdict-run.service.ts";
import { OnlineEvaluationBudgetService } from "../features/execution/services/online-evaluation-budget.service.ts";
import { OnlineEvaluationKeyRunnerService } from "../features/execution/services/online-evaluation-key-runner.service.ts";
import { OnlineEvaluationKeyTestService } from "../features/execution/services/online-evaluation-key-test.service.ts";
import { OnlineEvaluationTestSpendingService } from "../features/execution/services/online-evaluation-test-spending.service.ts";
import { OnlineEvaluationTestSubjectService } from "../features/execution/services/online-evaluation-test-subject.service.ts";
import { EvaluationMicrobatchClockService } from "../features/microbatch/services/evaluation-microbatch-clock.service.ts";
import { EvaluationMicrobatchFlagService } from "../features/microbatch/services/evaluation-microbatch-flag.service.ts";
import { EvaluationMicrobatchQueueService } from "../features/microbatch/services/evaluation-microbatch-queue.service.ts";
import { EvaluationMicrobatchRunService } from "../features/microbatch/services/evaluation-microbatch-run.service.ts";
import { EvaluationMonitorLookupService } from "../features/monitors/services/evaluation-monitor-lookup.service.ts";
import { MonitorErrorRateService } from "../features/monitors/services/monitor-error-rate.service.ts";
import { MonitorTrendService } from "../features/monitors/services/monitor-trend.service.ts";
import { OnlineEvaluationUsageService } from "../features/monitors/services/online-evaluation-usage.service.ts";
import { OnlineEvaluationResultsService } from "../features/results/services/online-evaluation-results.service.ts";
import { EvaluationChecksService } from "../features/review/services/evaluation-checks.service.ts";
import { EvaluationCorrectionService } from "../features/review/services/evaluation-correction.service.ts";
import { EvaluationDailyCheckService } from "../features/review/services/evaluation-daily-check.service.ts";
import { EvaluationExampleFollowService } from "../features/review/services/evaluation-example-follow.service.ts";
import { EvaluationRejudgePlanService } from "../features/review/services/evaluation-rejudge-plan.service.ts";
import { EvaluationRejudgeService } from "../features/review/services/evaluation-rejudge.service.ts";
import { EvaluationReviewBatchService } from "../features/review/services/evaluation-review-batch.service.ts";
import { EvaluatorCorrectionListService } from "../features/review/services/evaluator-correction-list.service.ts";
import type { EvaluationRepositories } from "../repositories/evaluation.repositories.ts";
import type { EvaluationRetentionLookup } from "../repositories/evaluation.repository.ts";
import { CONVERSATION_MARK_LOOKBACK_DAYS } from "../rules/evaluation-conversation.rules.ts";
import { resultReasonFieldOf } from "../rules/evaluation-failure-cause.rules.ts";
import { piiEvaluatorAvailabilityOf } from "../rules/pii-evaluation-on-model.rules.ts";
import { EvaluationCommandDispatcherService } from "../services/evaluation-command-dispatcher.service.ts";
import { EvaluationConfiguredJudgeService } from "../services/evaluation-configured-judge.service.ts";
import { EvaluationDatasetLookupService } from "../services/evaluation-dataset-lookup.service.ts";
import { EvaluationErasedTraceService } from "../services/evaluation-erased-trace.service.ts";
import { EvaluationJudgeRouteService } from "../services/evaluation-judge-route.service.ts";
import { EvaluationJudgeRoutingService } from "../services/evaluation-judge-routing.service.ts";
import { EvaluationLateCallService } from "../services/evaluation-late-call.service.ts";
import { EvaluationLifecycleService } from "../services/evaluation-lifecycle.service.ts";
import { EvaluationRetentionDaysService } from "../services/evaluation-retention-days.service.ts";
import { EvaluationRunProjectionService } from "../services/evaluation-run-projection.service.ts";
import { EvaluationStoredErrorRedactionService } from "../services/evaluation-stored-error-redaction.service.ts";
import { EvaluationTraceErasureService } from "../services/evaluation-trace-erasure.service.ts";
import { EvaluationService } from "../services/evaluation.service.ts";
import { OnlineEvaluationReaderService } from "../services/online-evaluation-reader.service.ts";

export type EvaluationInfrastructure = Readonly<{
  retention: EvaluationRetentionLookup;
  execution: Pick<EvaluationExecutionService, "execute">;
  inputResolution: StoredInputsResolution;
  environment: Pick<EvaluatorEnvironmentService, "read">;
  customEvaluators: EvaluationCustomEvaluators;
  rescore: EvaluationRescore;
  warmup: EvaluationWarmupProbe;
  analytics: EvaluationRunAnalytics;
  report: Pick<EvaluationCommandDispatcherService, "reportEvaluation">;
  // What the public evaluation doors reach beyond the module: the rows a slug
  // names, the saved-evaluator directory, the model cascade, the cost ledger
  // and the evaluator runtime.
  slugs: EvaluationSlugDirectory;
  savedEvaluators: EvaluationSavedEvaluatorDirectory;
  models: EvaluationModelCascade;
  ledger: EvaluationLedger;
  runner: EvaluationRunner;
  draftTests: EvaluationDraftTests;
  /** The same runs for an API key, under its spending limit. */
  keyTests: EvaluationKeyTests;
}>;

/** A test, a preview and a backtest of an unsaved online evaluation, as one capability. */
function draftTestsOf({
  tests,
  backtests,
  traceBacktests,
}: {
  tests: Pick<EvaluationDraftTests, "test" | "preview">;
  backtests: Pick<EvaluationDraftTests, "backtest" | "testRows">;
  traceBacktests: Pick<EvaluationTraceBacktestService, "backtest">;
}): EvaluationDraftTests {
  return {
    test: (input) => tests.test(input),
    preview: (input) => tests.preview(input),
    backtest: (input) => backtests.backtest(input),
    testRows: (input) => backtests.testRows(input),
    backtestOnTraces: (input) => traceBacktests.backtest(input),
  };
}

/** Closed evaluation capabilities for a process that installs reads but no evaluator runtime. */
function createUnavailableEvaluationInfrastructure(processName: string): EvaluationInfrastructure {
  const unavailable = (capability: string): never => {
    throw new Error(`${processName} composes no ${capability}`);
  };

  return {
    retention: {
      getPlatformDefaultRetentionDays: () => unavailable("data retention"),
      findRetentionDays: async () => [],
    },
    execution: { execute: async () => unavailable("evaluation executor") },
    inputResolution: {
      resolveInputs: async (input) => input.inputs,
      resolveInputsForBackgroundJob: async (input) => input.inputs,
    },
    environment: { read: () => ({}) },
    customEvaluators: { findAll: async () => [] },
    rescore: { runForTrace: async () => unavailable("trace evaluation runtime") },
    warmup: { probe: async () => unavailable("evaluator warmup runtime") },
    analytics: { evaluationRan: () => void 0 },
    report: { reportEvaluation: async () => unavailable("evaluation report pipeline") },
    slugs: {
      findMonitorBySlug: async () => unavailable("monitor directory"),
      isPiiGuardrailSwitchedOff: async () => unavailable("monitor directory"),
      findDatasetBySlug: async () => unavailable("dataset directory"),
    },
    savedEvaluators: {
      resolveForExecution: async () => unavailable("saved evaluator directory"),
    },
    models: { findModelForFeature: async () => null },
    ledger: {
      recordCost: async () => unavailable("evaluation cost ledger"),
      recordDatasetRow: async () => unavailable("evaluation cost ledger"),
    },
    runner: { runEvaluation: async () => unavailable("evaluator runtime") },
    draftTests: {
      test: async () => unavailable("online evaluation test runtime"),
      preview: async () => unavailable("online evaluation test runtime"),
      backtest: async () => unavailable("online evaluation test runtime"),
      testRows: async () => unavailable("online evaluation test runtime"),
      backtestOnTraces: async () => unavailable("online evaluation test runtime"),
    },
    keyTests: {
      preview: async () => unavailable("online evaluation test runtime"),
      test: async () => unavailable("online evaluation test runtime"),
      backtest: async () => unavailable("online evaluation test runtime"),
      backtestOnDataset: async () => unavailable("online evaluation test runtime"),
      testEvaluator: async () => unavailable("online evaluation test runtime"),
      startOf: async () => unavailable("online evaluation test runtime"),
    },
  };
}

/** The project's own workflow-backed evaluators, each with its published version. */
export interface EvaluationCustomEvaluators {
  findAll(input: Readonly<{ projectId: string }>): Promise<CustomEvaluator[]>;
}

/** Scores one stored trace with one evaluator, read through the caller's protections. */
export interface EvaluationRescore {
  runForTrace(
    input: RunTraceEvaluationInput,
    by: Readonly<{ id: string }>,
  ): Promise<EvaluationRunOutcome>;
}

/**
 * One liveness probe at the evaluator backend. A failed probe is not an error,
 * only a probe that did not warm anything.
 */
export interface EvaluationWarmupProbe {
  probe(input: Readonly<{ projectId: string }>): Promise<void>;
}

/** Product analytics for a completed run. */
export interface EvaluationRunAnalytics {
  evaluationRan(input: Readonly<{ userId: string; projectId: string }>): void;
}

/** The monitors and datasets an evaluate call addresses by slug. */
interface EvaluationSlugDirectory {
  findMonitorBySlug(input: EvaluationSlugLookup): Promise<EvaluationMonitorSummary | null>;
  isPiiGuardrailSwitchedOff(input: EvaluationGuardrailsLookup): Promise<boolean>;
  findDatasetBySlug(input: EvaluationSlugLookup): Promise<EvaluationSlugMatch | null>;
}

/** The saved-evaluator directory the `evaluators/{slug|id}` form resolves on. */
interface EvaluationSavedEvaluatorDirectory {
  resolveForExecution(input: SavedEvaluatorLookup): Promise<SavedEvaluatorResolution>;
}

/**
 * The project's model cascade. Null rather than a thrown "not configured": the
 * caller's only answer to an unconfigured cascade is the evaluator's own
 * default, so the exception the cascade raises has no consumer on this path.
 */
interface EvaluationModelCascade {
  findModelForFeature(input: EvaluationModelLookup): Promise<string | null>;
}

/** Where a run's cost and a dataset evaluation's rows are written. */
interface EvaluationLedger {
  recordCost(input: EvaluationCostRecord): Promise<EvaluationSlugMatch>;
  recordDatasetRow(input: DatasetEvaluationRow): Promise<void>;
}

/** The one evaluator runtime this process composed. */
interface EvaluationRunner {
  runEvaluation(input: RunEvaluatorInput): Promise<SingleEvaluationResult>;
}

/** Runs an unsaved online evaluation on a few recent traces, reporting nothing (ADR-244). */
interface EvaluationDraftTests {
  test(input: {
    input: OnlineEvaluationTestInput;
    by: Readonly<{ id: string }>;
  }): Promise<OnlineEvaluationTestResult>;
  preview(input: {
    input: OnlineEvaluationTestPreviewInput;
    by: Readonly<{ id: string }>;
  }): Promise<OnlineEvaluationTestPreview>;
  backtest(input: {
    input: OnlineEvaluationBacktestInput;
    by: Readonly<{ id: string }>;
  }): Promise<OnlineEvaluationBacktestResult>;
  testRows(input: {
    input: EvaluatorTestInput;
    by: Readonly<{ id: string }>;
  }): Promise<EvaluatorTestResult>;
  backtestOnTraces(input: {
    input: OnlineEvaluationTraceBacktestInput;
    by: Readonly<{ id: string }>;
  }): Promise<OnlineEvaluationTraceBacktestResult>;
}

/** Previews, tests and backtests an online evaluation for an API key. */
type EvaluationKeyTests = Pick<
  OnlineEvaluationKeyTestService,
  "preview" | "test" | "backtest" | "backtestOnDataset" | "testEvaluator" | "startOf"
>;

type EvaluationSetup = FeatureSetup<
  typeof EvaluationModule.dependencies,
  EvaluationServerConfig,
  EvaluationRepositories,
  EvaluationChannels
>;

/**
 * This process composes no evaluator runtime of its own: the module answers
 * every capability by name rather than reading a bespoke member.
 */
const EVALUATION_PROCESS_NAME = "the evaluation module";

const logger = createLogger("langwatch:evaluation:app");

const LANGEVALS_MAX_RETRIES = 1;
const LANGEVALS_TIMEOUT_MS = 5 * 60 * 1000;

/**
 * The KSUID resource prefix a re-evaluation's id carries — the app's
 * `KSUID_RESOURCES.EVALUATION`.
 */
const EVALUATION_KSUID_RESOURCE = "eval";

/** The verdict fields, gated on the run actually completing. */
function verdictOf(
  result: EvaluationRunOutcome,
): Readonly<{ score?: number; passed?: boolean; label?: string }> {
  if (result.status !== "processed") return {};

  return {
    score: typeof result.score === "number" ? result.score : undefined,
    passed: result.passed ?? undefined,
    label: result.label ?? undefined,
  };
}

/** The batch level: its clock and pipeline, and the windows the Results tab reads (ADR-261). */
type EvaluationBatchLevel = Readonly<{
  clock: EvaluationBatchClockService;
  results: EvaluationBatchResultsService;
  /** What a member does with a backfill, which runs on the same clock (ADR-277). */
  backfills: EvaluationBackfillService;
  /** What the daily checks of a judge found, and the switch for judging again (ADR-283). */
  dailyChecks: EvaluationChecksService;
}>;

/** The provider spend pipeline and the hand-off its sender binds. */
type EvaluationProviderSpendLane = {
  pipeline: EvaluationProviderSpendPipeline;
  handOff: Pick<LangevalsProviderSpendHandOffService, "connect">;
};

/** The one process-owned Evaluation capability. */
export class EvaluationModule implements EvaluationApiContract {
  static readonly contract = EvaluationApi;
  /** `langevalsEndpoint`: where this deployment's evaluator and clustering service answers. */
  static readonly config = evaluationConfig;
  static readonly publicConfig = evaluationBrowserConfig.project;
  static readonly dependencies = {
    workflows: WorkflowApi,
    traces: TraceApi,
    modelProviders: ModelProviderApi,
    /** Owns the platform default retention the run reads are floored at, read per lookup. */
    retention: DataRetentionApi,
    featureFlags: FeatureFlagApi,
    evaluators: EvaluatorApi,
    /** Read per request: queued runs, slug lookups and the monitors page's trend. */
    monitors: MonitorApi,
    /** Where the analytics folds and rollup are written. */
    analytics: AnalyticsApi,
    /** The dataset a dataset evaluation names by slug, and the batch-evaluation rows it writes. */
    datasets: DatasetApi,
    /** Answers a judge whose model is Instant Evals; a leaf, so no peer cycle (ADR-174 d. 13). */
    judges: InstantEvalJudgeApi,
    /** Mints the own-only proof each evaluation_runs read is fenced by; a leaf (AGG-EVAL-PROOF). */
    authz: AuthzApi,
    /** A project's organization, so the judge router and kept-results flags read its rules. */
    projects: ProjectApi,
    /** The plan of an organization refused at its $1 limit, so a payer never reads upgrade. */
    plans: EntitlementApi,
    /** Whether an organization holds a confirmed member, before an unattended run spends. */
    organizations: OrganizationApi,
    /** Whether this installation sends email at all: without it nobody can confirm (ADR-220). */
    notifications: NotificationService,
    /** Runs the PII evaluator on the PII redaction model where routed; a leaf here (ADR-213). */
    privacy: DataPrivacyApi,
    /** Where a person's correction of a result is kept (ADR-283). */
    annotations: AnnotationApi,
    /** The names of the people who reviewed a batch. */
    users: UserApi,
    /** The images and audio a trace refers to, which its judge is sent (ADR-238 decision 9). */
    storedObjects: StoredObjectApi,
  };
  static readonly secrets = {
    openAi: openAiApiKey,
    azureContentSafety: Secret.load("AZURE_CONTENT_SAFETY_KEY", { optional: true }),
  } as const;

  readonly #service: EvaluationService;
  readonly #azureSafety: AzureSafetyCredentialsService;
  /** Whether the PII evaluator runs for a project's organization (ADR-213). */
  readonly #privacy: Pick<DataPrivacyApi, "getPiiEvaluationAccess">;
  readonly #environment: Pick<EvaluatorEnvironmentService, "read">;
  readonly #customEvaluators: EvaluationCustomEvaluators;
  readonly #rescore: EvaluationRescore;
  readonly #warmup: EvaluationWarmupProbe;
  readonly #analytics: EvaluationRunAnalytics;
  readonly #report: Pick<EvaluationCommandDispatcherService, "reportEvaluation">;
  readonly #filterMatching: EvaluationFilterMatchingService;
  readonly #slugs: EvaluationSlugDirectory;
  readonly #savedEvaluators: EvaluationSavedEvaluatorDirectory;
  readonly #models: EvaluationModelCascade;
  readonly #ledger: EvaluationLedger;
  readonly #runner: EvaluationRunner;
  readonly #draftTests: EvaluationDraftTests;
  readonly #keyTests: EvaluationKeyTests;
  readonly #guardrails: EvaluationGuardrailCheckService;
  readonly #guardrailCalls: EvaluationGuardrailCallService;
  readonly #lateCalls: EvaluationLateCallService;
  readonly #commands: EvaluationCommandDispatcherService | undefined;
  readonly #clustering: LangevalsClusteringService;
  readonly #monitorTrend: MonitorTrendService;
  readonly #usage: OnlineEvaluationUsageService;
  readonly #estimates: OnlineEvaluationEstimateService;
  readonly #onlineResults: OnlineEvaluationResultsService;
  readonly #reviewBatches: EvaluationReviewBatchService;
  readonly #corrections: EvaluationCorrectionService;
  readonly #correctionLists: EvaluatorCorrectionListService;
  readonly #exampleFollow: EvaluationExampleFollowService;
  readonly #executionIntent: Pick<EvaluationExecutionIntentService, "execute">;
  readonly #eventing: EvaluationProcessingStoresAdapter;
  readonly #erasedTraces: EvaluationErasedTraceService;
  readonly #lifecycle: EvaluationLifecycleService | undefined;
  readonly #microbatch: EvaluationMicrobatchClockService | undefined;
  readonly #batch: EvaluationBatchLevel | undefined;
  readonly #providerSpend: EvaluationProviderSpendLane | undefined;
  readonly #dependents: EvaluationDependentDispatchService | undefined;
  readonly #peerReactions: EvaluationPeerReactions;

  readonly #storedErrors: EvaluationStoredErrorRedactionService;

  private constructor({
    service,
    storedErrors,
    monitorPerformance,
    dependencies,
    estimateCache,
    lateCalls,
    onlineResults,
    reviewBatches,
    batchWindows,
    members,
    commands,
    clustering,
    executionIntent,
    eventing,
    lifecycle,
    microbatch,
    batch,
    dependents,
    providerSpend,
  }: {
    service: EvaluationService;
    storedErrors: EvaluationRepositories["storedErrors"];
    monitorPerformance: EvaluationRepositories["monitorPerformance"];
    dependencies: EvaluationSetup["dependencies"];
    estimateCache: EvaluationRepositories["estimateCache"];
    lateCalls: EvaluationRepositories["lateCalls"];
    onlineResults: EvaluationRepositories["onlineResults"];
    reviewBatches: EvaluationRepositories["reviewBatches"];
    batchWindows: EvaluationRepositories["batchWindows"];
    members: EvaluationInfrastructure;
    commands: EvaluationCommandDispatcherService | undefined;
    clustering: LangevalsClusteringService;
    executionIntent: Pick<EvaluationExecutionIntentService, "execute">;
    eventing: EvaluationProcessingStoresAdapter;
    lifecycle: EvaluationLifecycleService | undefined;
    microbatch: EvaluationMicrobatchClockService | undefined;
    batch: EvaluationBatchLevel | undefined;
    dependents: EvaluationDependentDispatchService | undefined;
    providerSpend: EvaluationProviderSpendLane | undefined;
  }) {
    this.#service = service;
    this.#storedErrors = EvaluationStoredErrorRedactionService.create({
      storedErrors,
      traces: dependencies.traces,
    });
    this.#microbatch = microbatch;
    this.#batch = batch;
    this.#dependents = dependents;
    this.#providerSpend = providerSpend;
    this.#monitorTrend = MonitorTrendService.create({
      monitors: dependencies.monitors,
      performance: service,
    });
    const readers = OnlineEvaluationReaderService.create(dependencies);
    this.#usage = OnlineEvaluationUsageService.create({
      monitors: dependencies.monitors,
      repository: monitorPerformance,
    });
    this.#estimates = OnlineEvaluationEstimateService.create({
      analytics: dependencies.analytics,
      readers,
      monitors: dependencies.monitors,
      modelProviders: dependencies.modelProviders,
      projects: dependencies.projects,
      editorFlag: EvaluationEditorFlagService.create({
        flags: dependencies.featureFlags,
        projects: dependencies.projects,
      }),
      routes: EvaluationJudgeRouteService.create({
        judges: dependencies.judges,
        judgeRouting: EvaluationJudgeRoutingService.create({ flags: dependencies.featureFlags }),
      }),
      judgeRouting: EvaluationJudgeRoutingService.create({ flags: dependencies.featureFlags }),
      judges: dependencies.judges,
      preconditions: EvaluationDraftPreconditionService.create({ traces: dependencies.traces }),
      cache: estimateCache,
    });
    this.#onlineResults = OnlineEvaluationResultsService.create({
      repository: onlineResults,
      windows: batchWindows,
      monitors: dependencies.monitors,
      readers,
      traces: dependencies.traces,
      editorFlag: EvaluationEditorFlagService.create({
        flags: dependencies.featureFlags,
        projects: dependencies.projects,
      }),
    });
    const editorFlag = EvaluationEditorFlagService.create({
      flags: dependencies.featureFlags,
      projects: dependencies.projects,
    });
    this.#exampleFollow = EvaluationExampleFollowService.create({
      annotations: dependencies.annotations,
      evaluators: dependencies.evaluators,
    });
    this.#reviewBatches = EvaluationReviewBatchService.create({
      examples: this.#exampleFollow,
      batches: reviewBatches,
      results: onlineResults,
      runs: service,
      windows: batchWindows,
      monitors: dependencies.monitors,
      evaluators: dependencies.evaluators,
      users: dependencies.users,
      traces: dependencies.traces,
      annotations: dependencies.annotations,
      editorFlag,
    });
    this.#corrections = EvaluationCorrectionService.create({
      runs: service,
      annotations: dependencies.annotations,
      monitors: dependencies.monitors,
      evaluators: dependencies.evaluators,
      traces: dependencies.traces,
      users: dependencies.users,
      batches: this.#reviewBatches,
      examples: this.#exampleFollow,
      editorFlag,
    });
    this.#correctionLists = EvaluatorCorrectionListService.create({
      runs: service,
      annotations: dependencies.annotations,
      monitors: dependencies.monitors,
      traces: dependencies.traces,
      editorFlag,
    });
    this.#lifecycle = lifecycle;
    this.#clustering = clustering;
    this.#executionIntent = executionIntent;
    this.#eventing = eventing;
    this.#erasedTraces = EvaluationErasedTraceService.create({ traces: dependencies.traces });
    this.#azureSafety = AzureSafetyCredentialsService.create(dependencies.modelProviders);
    this.#privacy = dependencies.privacy;
    this.#environment = members.environment;
    this.#customEvaluators = members.customEvaluators;
    this.#rescore = members.rescore;
    this.#warmup = members.warmup;
    this.#analytics = members.analytics;
    this.#report = members.report;
    this.#slugs = members.slugs;
    this.#savedEvaluators = members.savedEvaluators;
    this.#models = members.models;
    this.#ledger = members.ledger;
    this.#runner = members.runner;
    this.#draftTests = members.draftTests;
    this.#keyTests = members.keyTests;
    this.#guardrails = EvaluationGuardrailCheckService.create({
      runner: members.runner,
      ledger: members.ledger,
    });
    this.#lateCalls = EvaluationLateCallService.create({ calls: lateCalls });
    this.#guardrailCalls = EvaluationGuardrailCallService.create({
      flag: EvaluationEditorFlagService.create({
        flags: dependencies.featureFlags,
        projects: dependencies.projects,
      }),
      traces: dependencies.traces,
    });
    this.#commands = commands;
    this.#filterMatching = EvaluationFilterMatchingService.create();
    this.#peerReactions = {
      evaluationTrigger: createTraceEvaluationTrigger({
        findSummary: (input) => dependencies.traces.findSummary(input),
        featureFlags: dependencies.featureFlags,
        monitors: dependencies.monitors,
        queueTraceEvaluation: (data) => this.queueTraceEvaluation(data),
        metrics: EvaluationLoopMetricsService.create(),
      }),
      customEvaluationSync: createTraceCustomEvaluationSync({
        reportEvaluation: (data) => this.reportEvaluation(data),
        deriveEvaluatorId: (name) => deriveEvaluatorId({ name }),
      }),
      collectorEvaluation: createTraceCollectorEvaluationReport({
        reportEvaluation: (data) => this.reportEvaluation(data),
      }),
      logEvaluationResult: createLogEvaluationResultReport({
        reportEvaluation: (data) => this.reportEvaluation(data),
        deriveEvaluatorId: (name) => deriveEvaluatorId({ name }),
      }),
    };
  }

  /** The closed stub answers what has no port yet (see the port-evaluation-runtime handoff). */
  static async create(setup: EvaluationSetup): Promise<EvaluationModule> {
    const { secrets } = setup;
    const environment = await secrets.into(EvaluationModule.secrets.openAi, (openAi) =>
      secrets.into(EvaluationModule.secrets.azureContentSafety, (azureContentSafety) =>
        EvaluatorEnvironmentService.create({
          config: setup.config,
          openAiApiKey: openAi,
          azureContentSafetyKey: azureContentSafety,
        }),
      ),
    );

    return EvaluationModule.withEnvironment(setup, environment);
  }

  private static withEnvironment(
    { dependencies, repositories, config, channels }: EvaluationSetup,
    environment: EvaluatorEnvironmentService,
  ): EvaluationModule {
    const commands = EvaluationCommandDispatcherService.create();
    const erasedTraces = EvaluationErasedTraceService.create({ traces: dependencies.traces });
    const traceErasure = EvaluationTraceErasureService.create({
      runs: repositories.runs,
      inputs: repositories.inputs,
      audits: repositories.dailyChecks,
      record: (fact) => lifecycle.traceRowsErased(fact),
      recordFailed: (fact) => lifecycle.traceRowsEraseFailed(fact),
    });
    const lifecycle = EvaluationLifecycleService.create({
      retention: {
        resolve: (tenantId) =>
          dependencies.retention.getResolvedForProject({ projectId: tenantId }),
      },
      eraseMarkedTraces: (delivery) => traceErasure.eraseMarkedTraces(delivery),
    });
    const { langevals } = channels;
    const providerSpendHandOff = LangevalsProviderSpendHandOffService.create();
    const providerSpend = LangevalsProviderSpendService.create({
      spend: channels.spend,
      handOff: providerSpendHandOff,
    });
    const staging = repositories.langevalsStaging;
    const telemetry = EvaluationExecutionMetricsService.create();
    const langevalsRequests = LangevalsRequestCountService.create();
    const unavailable = createUnavailableEvaluationInfrastructure(EVALUATION_PROCESS_NAME);
    const monitorLookup = EvaluationMonitorLookupService.create({
      monitors: dependencies.monitors,
      settingsRecovery: EvaluationSettingsRecoverySwitchService.create(dependencies.featureFlags),
    });
    const datasets = EvaluationDatasetLookupService.create(dependencies.datasets);
    const costs = EvaluationCostService.create({ repository: repositories.costs });
    const azureSafety = AzureSafetyCredentialsService.create(dependencies.modelProviders);
    const inputs = EvaluationInputsOffloadService.create({
      storage: repositories.inputs,
      retention: EvaluationRetentionDaysService.create(dependencies.retention),
      config: {
        inlineMaxBytes: config.inputsInlineMaxBytes,
        hardCeilingBytes: config.inputsHardCeilingBytes,
        previewBytes: EVAL_INPUTS_PREVIEW_BYTES,
      },
    });
    const editorFlag = EvaluationEditorFlagService.create({
      flags: dependencies.featureFlags,
      projects: dependencies.projects,
    });
    const budgets = OnlineEvaluationBudgetService.create({
      budgets: channels.spend,
      lifecycle,
      editorFlag,
    });
    const readers = OnlineEvaluationReaderService.create(dependencies);
    const batchResults = EvaluationBatchResultsService.create({
      windows: repositories.batchWindows,
      results: repositories.onlineResults,
      monitors: dependencies.monitors,
      readers,
      editorFlag,
    });
    const confirmedOrganization = EvaluationConfirmedOrganizationService.create({
      projects: dependencies.projects,
      organizations: dependencies.organizations,
      mail: dependencies.notifications,
    });
    const backfillPages = EvaluationBackfillPageService.create({
      analytics: dependencies.analytics,
      results: repositories.onlineResults,
    });
    const models = EvaluationModelCascadeService.create(dependencies.modelProviders);
    const preconditions = EvaluationDraftPreconditionService.create({
      traces: dependencies.traces,
    });
    const settingsRecovery = EvaluationSettingsRecoverySwitchService.create(
      dependencies.featureFlags,
    );
    const estimates = OnlineEvaluationEstimateService.create({
      analytics: dependencies.analytics,
      readers,
      monitors: dependencies.monitors,
      modelProviders: dependencies.modelProviders,
      projects: dependencies.projects,
      editorFlag,
      routes: EvaluationJudgeRouteService.create({
        judges: dependencies.judges,
        judgeRouting: EvaluationJudgeRoutingService.create({ flags: dependencies.featureFlags }),
      }),
      judgeRouting: EvaluationJudgeRoutingService.create({ flags: dependencies.featureFlags }),
      judges: dependencies.judges,
      preconditions,
      cache: repositories.estimateCache,
    });
    const monitorErrorRates = MonitorErrorRateService.create({
      counts: repositories.monitorErrorRates,
      lifecycle,
    });
    const media = EvaluationJudgeMediaService.create({
      storedObjects: dependencies.storedObjects,
      links: channels.mediaLinks,
    });
    const execution = EvaluationExecutionService.create({
      media,
      traces: dependencies.traces,
      runs: repositories.runs,
      authz: dependencies.authz,
      spanDigest: EvaluationSpanDigestService.create(dependencies.traces),
      modelEnvResolver: EvaluatorModelEnvService.create({
        modelProviders: dependencies.modelProviders,
        azureSafety,
        environment,
      }),
      langevalsClient: LangevalsEvaluatorService.create({
        langevals,
        staging,
        config: {
          endpoint: config.langevalsEndpoint,
          maxRetries: LANGEVALS_MAX_RETRIES,
          timeoutMs: LANGEVALS_TIMEOUT_MS,
        },
        telemetry,
        spend: providerSpend,
        requests: langevalsRequests,
      }),
      evaluators: dependencies.evaluators,
      workflowExecutor: WorkflowEvaluationService.create(dependencies.workflows),
      judges: dependencies.judges,
      privacy: dependencies.privacy,
      decisionModels: dependencies.modelProviders,
      projectModels: models,
      isSaas: config.isSaas,
      judgeRouting: EvaluationJudgeRoutingService.create({ flags: dependencies.featureFlags }),
      monitorJudgments: EvaluationMonitorJudgmentsService.create({
        results: channels.instantEvalResults,
        flags: dependencies.featureFlags,
      }),
      projects: dependencies.projects,
      plans: dependencies.plans,
      telemetry,
      llmJudge: EvaluationLlmJudgeService.create({
        models: dependencies.modelProviders,
        flags: dependencies.featureFlags,
        projects: dependencies.projects,
        evaluators: dependencies.evaluators,
        media,
        stableBlocks: monitorErrorRates,
      }),
      editorFlag,
    });
    const runner = EvaluationVerdictRunService.create({ execution });
    const draftExamples = EvaluationDraftExamplesService.create({
      evaluators: dependencies.evaluators,
    });
    const draftTests = EvaluationDraftTestService.create({
      flag: editorFlag,
      examples: draftExamples,
      preconditions: EvaluationDraftPreconditionService.create({ traces: dependencies.traces }),
      monitors: dependencies.monitors,
      analytics: dependencies.analytics,
      runner,
      execution,
      costs,
      topics: channels.topics,
      traces: dependencies.traces,
      retention: dependencies.retention,
    });
    const keyTests = OnlineEvaluationKeyTestService.create({
      flag: editorFlag,
      readers,
      subjects: OnlineEvaluationTestSubjectService.create({
        monitors: dependencies.monitors,
        evaluators: dependencies.evaluators,
        judges: EvaluationConfiguredJudgeService.create({ settingsRecovery }),
      }),
      spending: OnlineEvaluationTestSpendingService.create({
        budgets: channels.spend,
        estimates,
      }),
      runner: OnlineEvaluationKeyRunnerService.create({
        flag: editorFlag,
        preconditions,
        monitors: dependencies.monitors,
        analytics: dependencies.analytics,
        runner,
        execution,
        costs,
        topics: channels.topics,
        readers,
        retention: dependencies.retention,
        runs: repositories.runs,
        datasets: dependencies.datasets,
        authz: dependencies.authz,
      }),
    });
    const microbatchFlag = EvaluationMicrobatchFlagService.create({
      flags: dependencies.featureFlags,
      projects: dependencies.projects,
    });
    const microbatch = EvaluationMicrobatchClockService.create({
      runner: EvaluationMicrobatchRunService.create({
        queue: repositories.microbatchQueue,
        flag: microbatchFlag,
        monitors: dependencies.monitors,
        projects: dependencies.projects,
        authz: dependencies.authz,
        analytics: dependencies.analytics,
        traces: dependencies.traces,
        lifecycle,
        dispatch: (data) => commands.sendMicrobatchMatch(data),
      }),
    });
    const microbatchQueue = EvaluationMicrobatchQueueService.create({
      queue: repositories.microbatchQueue,
    });
    const dependents = EvaluationDependentDispatchService.create({
      monitors: dependencies.monitors,
      traces: dependencies.traces,
      flag: microbatchFlag,
      queue: microbatchQueue,
    });
    const preparation = {
      monitors: dependencies.monitors,
      evaluators: dependencies.evaluators,
      traces: dependencies.traces,
      azureSafetyCredentials: azureSafety,
      settingsRecovery,
      confirmedOrganization,
      retiredJudges: EvaluationRetiredEvaluatorService.create({
        decisionModels: dependencies.modelProviders,
        projectModels: models,
        isSaas: config.isSaas,
      }),
      queryMatch: EvaluationQueryMatchService.create({
        flags: dependencies.featureFlags,
        projects: dependencies.projects,
        traces: dependencies.traces,
        microbatch: {
          flag: microbatchFlag,
          queue: microbatchQueue,
        },
        conversationMarks: EvaluationConversationMarkService.create({
          marks: repositories.conversationMarks,
          runsOnTrace: async ({ projectId, traceId }) =>
            repositories.runs.findByTraceId({
              authorization: await dependencies.authz.authorizeInternal({
                actor: internalActor("evaluation.conversation-mark"),
                projectId,
                permission: "traces:view",
                purpose: { kind: "operator", entry: "EvaluationConversationMarkService.claim" },
              }),
              traceId,
              lookbackDays: CONVERSATION_MARK_LOOKBACK_DAYS,
            }),
        }),
      }),
    };
    const rejudgePlan = EvaluationRejudgePlanService.create({
      models,
      modelProviders: dependencies.modelProviders,
      rates: OnlineEvaluationEstimateRatesService.create({
        modelProviders: dependencies.modelProviders,
        projects: dependencies.projects,
      }),
      results: repositories.onlineResults,
      settingsRecovery: preparation.settingsRecovery,
    });
    const batch: EvaluationBatchLevel = {
      results: batchResults,
      dailyChecks: EvaluationChecksService.create({
        checks: repositories.dailyChecks,
        plan: rejudgePlan,
        monitors: dependencies.monitors,
        traces: dependencies.traces,
        editorFlag,
      }),
      backfills: EvaluationBackfillService.create({
        backfills: repositories.backfills,
        flag: editorFlag,
        monitors: dependencies.monitors,
        traces: dependencies.traces,
        retention: EvaluationRetentionDaysService.create(dependencies.retention),
        results: repositories.onlineResults,
        estimates,
        settingsRecovery,
        pages: backfillPages,
        preconditions,
      }),
      clock: EvaluationBatchClockService.create({
        backfills: repositories.backfills,
        backfillRunner: EvaluationBackfillRunService.create({
          backfills: repositories.backfills,
          flag: editorFlag,
          monitors: dependencies.monitors,
          traces: dependencies.traces,
          pages: backfillPages,
          dispatch: (data) => commands.sendBackfillItem(data),
        }),
        runner: EvaluationBatchRunService.create({
          windows: repositories.batchWindows,
          flag: editorFlag,
          monitors: dependencies.monitors,
          projects: dependencies.projects,
          authz: dependencies.authz,
          analytics: dependencies.analytics,
          budgets,
          costs,
          confirmedOrganization,
          topics: channels.topics,
          lateTraces: EvaluationBatchLateTracesService.create({
            windows: repositories.batchWindows,
            traces: dependencies.traces,
            results: repositories.onlineResults,
            analytics: dependencies.analytics,
          }),
          models,
          dispatch: (data, retry) => commands.sendBatchItem(data, retry),
        }),
        monitors: dependencies.monitors,
        windows: repositories.batchWindows,
        flag: editorFlag,
        settle: EvaluationBatchSettleService.create({
          windows: repositories.batchWindows,
          results: repositories.onlineResults,
          lifecycle,
        }),
        dailyChecks: EvaluationDailyCheckService.create({
          checks: repositories.dailyChecks,
          monitors: dependencies.monitors,
          flag: editorFlag,
          rejudge: EvaluationRejudgeService.create({
            checks: repositories.dailyChecks,
            plan: rejudgePlan,
            results: repositories.onlineResults,
            traces: dependencies.traces,
            pages: backfillPages,
            preparation: EvaluationExecutionPreparationService.create(preparation),
            execution,
            budgets: channels.spend,
            erasedTraces,
          }),
          traces: dependencies.traces,
          runs: repositories.runs,
          authz: dependencies.authz,
        }),
        stuckRuns: EvaluationStuckRunSweepService.create({
          stuckRuns: repositories.stuckRuns,
          commands,
          erasedTraces,
        }),
      }),
    };

    return EvaluationModule.fromInfrastructure({
      infrastructure: {
        ...unavailable,
        customEvaluators: {
          findAll: (input) => dependencies.workflows.findEvaluatorWorkflows(input),
        },
        slugs: {
          findMonitorBySlug: (input) => monitorLookup.findMonitorBySlug(input),
          isPiiGuardrailSwitchedOff: (input) => monitorLookup.isPiiGuardrailSwitchedOff(input),
          findDatasetBySlug: (input) => datasets.findDatasetBySlug(input),
        },
        savedEvaluators: EvaluationSavedEvaluatorService.create(dependencies.evaluators),
        models,
        ledger: {
          recordCost: (input) => costs.recordEntry(input),
          recordDatasetRow: (input) => datasets.recordDatasetRow(input),
        },
        retention: EvaluationRetentionDaysService.create(dependencies.retention),
        execution,
        inputResolution: EvaluationBatchItemInputsService.create({
          stored: inputs,
          monitors: dependencies.monitors,
          analytics: dependencies.analytics,
        }),
        environment,
        analytics: { evaluationRan: (input) => void lifecycle.ran(input) },
        report: commands,
        rescore: {
          runForTrace: async (input, by) =>
            execution.rescoreTrace({
              input,
              protections: await dependencies.traces.resolveViewerProtections({
                projectId: input.projectId,
                userId: by.id,
              }),
            }),
        },
        runner,
        draftTests: draftTestsOf({
          backtests: EvaluationDraftBacktestService.create({
            flag: editorFlag,
            datasets: dependencies.datasets,
            runner,
            costs,
            traces: dependencies.traces,
            execution,
          }),
          tests: draftTests,
          traceBacktests: EvaluationTraceBacktestService.create({
            tests: draftTests,
            runs: repositories.runs,
            monitors: dependencies.monitors,
            authz: dependencies.authz,
            traces: dependencies.traces,
          }),
        }),
        keyTests,
        warmup: {
          probe: ({ projectId }) =>
            dependencies.workflows.postStudioEvent({
              projectId,
              event: { type: "is_alive", payload: {} },
              onEvent: () => void 0,
            }),
        },
      },
      dependencies,
      repositories,
      commands,
      lifecycle,
      microbatch,
      batch,
      dependents,
      providerSpend: {
        pipeline: buildEvaluationProviderSpendPipeline({ ledger: providerSpend }),
        handOff: providerSpendHandOff,
      },
      clustering: LangevalsClusteringService.create({
        endpoint: config.langevalsEndpoint,
        langevals,
        staging,
        spend: providerSpend,
        requests: langevalsRequests,
      }),
      executionIntent: EvaluationExecutionIntentService.create({
        ...preparation,
        inputsOffload: FlaggedEvaluationInputsOffloadService.create({
          inputs,
          flags: dependencies.featureFlags,
        }),
        executionReceipt: EvaluationExecutionReceiptService.create({
          execution,
          costs,
        }),
        retryWindowMs: config.evaluatorRetryWindowMinutes * 60_000,
        retries: commands,
        monitorErrorRates,
        resultColumns: EvaluationResultColumnsService.create({
          flags: dependencies.featureFlags,
          projects: dependencies.projects,
        }),
        dependents: EvaluationDependentPresenceService.create({
          monitors: dependencies.monitors,
          flag: microbatchFlag,
        }),
        budgets,
        backfills: EvaluationBackfillProgressService.create({
          backfills: repositories.backfills,
          budgets: channels.spend,
        }),
      }),
      eventing: EvaluationProcessingStoresAdapter.create({
        runs: EvaluationRunProjectionService.create({
          repository: repositories.runs,
          retention: EvaluationRetentionDaysService.create(dependencies.retention),
        }),
        analytics: dependencies.analytics,
        analyticsFoldCache: repositories.analyticsFoldCache,
        erasedTraces,
        eraseTraces: (input) => traceErasure.eraseTraces(input),
        defaultRetentionDays: () => dependencies.retention.getPlatformDefaultRetentionDays(),
        tenantRetention: {
          resolve: (tenantId) =>
            dependencies.retention.getResolvedForProject({ projectId: tenantId }),
        },
        authorizeFoldRead: ({ projectId, purpose }) =>
          dependencies.authz.authorizeInternal({
            actor: internalActor("evaluation.fold-read"),
            projectId,
            permission: "traces:view",
            purpose,
          }),
      }),
    });
  }

  static fromInfrastructure(setup: {
    infrastructure: EvaluationInfrastructure;
    dependencies: EvaluationSetup["dependencies"];
    repositories: Pick<
      EvaluationRepositories,
      | "runs"
      | "monitorPerformance"
      | "estimateCache"
      | "onlineResults"
      | "reviewBatches"
      | "batchWindows"
      | "lateCalls"
      | "storedErrors"
    >;
    commands?: EvaluationCommandDispatcherService;
    /** Absent where a suite composes none; the app then holds no lifecycle pipeline. */
    lifecycle?: EvaluationLifecycleService;
    /** Absent where a suite composes none; the app then holds no micro-batch pipeline. */
    microbatch?: EvaluationMicrobatchClockService;
    /** Absent where a suite composes none; the app then holds no batch pipeline (ADR-261). */
    batch?: EvaluationBatchLevel;
    /** Absent where a suite composes none; no evaluation then runs after another's result. */
    dependents?: EvaluationDependentDispatchService;
    /** Absent where a suite composes none; a failed langevals usage write is then only logged. */
    providerSpend?: EvaluationProviderSpendLane;
    clustering: LangevalsClusteringService;
    executionIntent: Pick<EvaluationExecutionIntentService, "execute">;
    eventing: EvaluationProcessingStoresAdapter;
  }): EvaluationModule {
    const {
      infrastructure: members,
      dependencies,
      repositories,
      commands,
      lifecycle,
      microbatch,
      batch,
      dependents,
      providerSpend,
      clustering,
      executionIntent,
      eventing,
    } = setup;

    return new EvaluationModule({
      service: EvaluationService.create({
        repository: repositories.runs,
        monitorPerformance: repositories.monitorPerformance,
        retention: members.retention,
        execution: members.execution,
        inputResolution: members.inputResolution,
        workflows: dependencies.workflows,
        traces: dependencies.traces,
        authz: dependencies.authz,
      }),
      storedErrors: repositories.storedErrors,
      monitorPerformance: repositories.monitorPerformance,
      dependencies,
      estimateCache: repositories.estimateCache,
      lateCalls: repositories.lateCalls,
      onlineResults: repositories.onlineResults,
      reviewBatches: repositories.reviewBatches,
      batchWindows: repositories.batchWindows,
      members,
      commands,
      lifecycle,
      microbatch,
      batch,
      dependents,
      providerSpend,
      clustering,
      executionIntent,
      eventing,
    });
  }

  /** evaluation_processing: run and analytics folds, execute intent, automation reactions. */
  eventingPipeline(): EvaluationProcessingPipeline {
    return EvaluationProcessingPipelineAdapter.createPipeline({
      ...this.#eventing.buildStores(),
      executeEvaluationCommand: ExecuteEvaluationCommand.create(this.#executionIntent),
      erasedTraces: this.#erasedTraces,
      ...(this.#lifecycle ? { lifecycle: this.#lifecycle } : {}),
      peerReactions: this.#peerReactions,
      ...(this.#dependents ? { dependents: this.#dependents } : {}),
    });
  }

  /** The pipeline `evaluation_lifecycle` registers, built once by {@link create}. */
  lifecyclePipeline(): EvaluationLifecyclePipeline {
    if (!this.#lifecycle) {
      throw new Error("This evaluation app was composed without a lifecycle pipeline");
    }

    return this.#lifecycle.pipeline;
  }

  /** Binds the lifecycle pipeline's own senders. */
  connectLifecycleCommands(commands: EventingCommands<EvaluationLifecyclePipeline>): void {
    if (!this.#lifecycle) {
      throw new Error("This evaluation app was composed without a lifecycle pipeline");
    }
    this.#lifecycle.connect(commands);
  }

  /** The pipeline `evaluation_microbatch` registers: the one-minute clock and its runs. */
  microbatchPipeline(input: {
    deleteDispatchedBefore: (params: { processName: string; before: number }) => Promise<number>;
  }): EvaluationMicrobatchPipeline {
    if (!this.#microbatch) {
      throw new Error("This evaluation app was composed without a micro-batch pipeline");
    }
    return this.#microbatch.pipeline(input);
  }

  /** Binds the micro-batch pipeline's own sender. */
  connectMicrobatchCommands(commands: EventingCommands<EvaluationMicrobatchPipeline>): void {
    if (!this.#microbatch) {
      throw new Error("This evaluation app was composed without a micro-batch pipeline");
    }
    this.#microbatch.connect(commands);
  }

  /** The pipeline `evaluation_batch` registers: the one-minute clock and its runs (ADR-261). */
  batchPipeline(input: {
    deleteDispatchedBefore: (params: { processName: string; before: number }) => Promise<number>;
  }): EvaluationBatchPipeline {
    if (!this.#batch) throw new Error("This evaluation app was composed without a batch pipeline");
    return this.#batch.clock.pipeline(input);
  }

  private backfills(): EvaluationBackfillService {
    if (!this.#batch) throw new Error("This evaluation app was composed without the batch level");
    return this.#batch.backfills;
  }

  /** Binds the batch pipeline's own sender. */
  connectBatchCommands(commands: EventingCommands<EvaluationBatchPipeline>): void {
    if (!this.#batch) throw new Error("This evaluation app was composed without a batch pipeline");
    this.#batch.clock.connect(commands);
  }

  /** The pipeline `evaluation_provider_spend` registers: langevals usage the ledger threw on. */
  providerSpendPipeline(): EvaluationProviderSpendPipeline {
    if (!this.#providerSpend) {
      throw new Error("This evaluation app was composed without a provider spend pipeline");
    }
    return this.#providerSpend.pipeline;
  }

  /** Binds the provider spend pipeline's own sender to the calls' hand-off. */
  connectProviderSpendCommands(commands: EventingCommands<EvaluationProviderSpendPipeline>): void {
    if (!this.#providerSpend) {
      throw new Error("This evaluation app was composed without a provider spend pipeline");
    }
    this.#providerSpend.handOff.connect(commands);
  }

  /** Binds evaluation_processing's own senders; `reportEvaluation` goes through them. */
  connectCommands(commands: EventingCommands<EvaluationProcessingPipeline>): void {
    if (!this.#commands) throw new Error("this evaluation app was composed with its own report");
    this.#commands.connect(commands);
  }

  executeForTrace: EvaluationApiContract["executeForTrace"] = (input) =>
    this.#service.executeForTrace(input);
  upsertRun: EvaluationApiContract["upsertRun"] = (input) => this.#service.upsertRun(input);
  upsertRuns: EvaluationApiContract["upsertRuns"] = (input) => this.#service.upsertRuns(input);
  getRunByEvaluationId: EvaluationApiContract["getRunByEvaluationId"] = (input) =>
    this.#service.getRunByEvaluationId(input);
  findRunByEvaluationId: EvaluationApiContract["findRunByEvaluationId"] = (input) =>
    this.#service.findRunByEvaluationId(input);
  findRunsByTraceId: EvaluationApiContract["findRunsByTraceId"] = (input) =>
    this.#service.findRunsByTraceId(input);
  findInputs: EvaluationApiContract["findInputs"] = (input) => this.#service.findInputs(input);
  resolveRunInputs: EvaluationApiContract["resolveRunInputs"] = (input) =>
    this.#service.resolveRunInputs(input);
  listEvaluationOutcomes: EvaluationApiContract["listEvaluationOutcomes"] = (input) =>
    this.#service.listEvaluationOutcomes(input);
  getMonitorPerformance: EvaluationApiContract["getMonitorPerformance"] = (input) =>
    this.#service.getMonitorPerformance(input);
  findMonitorPerformance: EvaluationApiContract["findMonitorPerformance"] = (input) =>
    this.#monitorTrend.findForProject(input);
  estimateOnlineEvaluationCost: EvaluationApiContract["estimateOnlineEvaluationCost"] = (
    input,
    by,
  ) => this.#estimates.estimate(input, by);
  findCachedOnlineEvaluationCosts: EvaluationApiContract["findCachedOnlineEvaluationCosts"] = (
    input,
    by,
  ) => this.#estimates.findLastPrices(input, by);
  listOnlineEvaluationSummaries: EvaluationApiContract["listOnlineEvaluationSummaries"] = (
    input,
    by,
  ) => this.#onlineResults.listSummaries(input, by);
  /** evaluation_correction: a judge's example follows the correction it was made from (ADR-283). */
  correctionPipeline(): EvaluationCorrectionPipeline {
    return buildEvaluationCorrectionPipeline({ examples: this.#exampleFollow });
  }

  /** The review door's two halves (ADR-283); no peer calls them, so neither is on the contract. */
  reviewBatches = (): EvaluationReviewBatchService => this.#reviewBatches;
  corrections = (): EvaluationCorrectionService => this.#corrections;
  dailyChecks = (): EvaluationChecksService => {
    if (!this.#batch) throw new Error("This evaluation app was composed without the batch level");
    return this.#batch.dailyChecks;
  };
  correctionLists = (): EvaluatorCorrectionListService => this.#correctionLists;
  getOnlineEvaluationResults: EvaluationApiContract["getOnlineEvaluationResults"] = (input, by) =>
    this.#onlineResults.getResults(input, by);
  listOnlineEvaluationLatestResults: EvaluationApiContract["listOnlineEvaluationLatestResults"] = (
    input,
    by,
  ) => this.#onlineResults.listLatestResults(input, by);
  listOnlineEvaluationBatches: EvaluationApiContract["listOnlineEvaluationBatches"] = (
    input,
    by,
  ) => {
    if (!this.#batch) throw new Error("This evaluation app was composed without the batch level");
    return this.#batch.results.listBatches(input, by);
  };
  getOnlineEvaluationBackfill: EvaluationApiContract["getOnlineEvaluationBackfill"] = (input, by) =>
    this.backfills().getState(input, by);
  previewOnlineEvaluationBackfill: EvaluationApiContract["previewOnlineEvaluationBackfill"] = (
    input,
    by,
  ) => this.backfills().preview(input, by);
  startOnlineEvaluationBackfill: EvaluationApiContract["startOnlineEvaluationBackfill"] = (
    input,
    by,
  ) => this.backfills().start(input, by);
  stopOnlineEvaluationBackfill: EvaluationApiContract["stopOnlineEvaluationBackfill"] = (
    input,
    by,
  ) => this.backfills().stop(input, by);
  listOnlineEvaluationTopics: EvaluationApiContract["listOnlineEvaluationTopics"] = (input) =>
    this.#onlineResults.listTopics(input);
  countEvaluatorOutcomes: EvaluationApiContract["countEvaluatorOutcomes"] = (input) =>
    this.#service.countEvaluatorOutcomes(input);
  findLastEvaluations: EvaluationApiContract["findLastEvaluations"] = (input) =>
    this.#service.findLastEvaluations(input);
  countEvaluatorUsageByType: EvaluationApiContract["countEvaluatorUsageByType"] = (input) =>
    this.#service.countEvaluatorUsageByType(input);
  countEvaluatorVersionCoverage: EvaluationApiContract["countEvaluatorVersionCoverage"] = (input) =>
    this.#service.countEvaluatorVersionCoverage(input);
  countEvaluatorRunsByProject: EvaluationApiContract["countEvaluatorRunsByProject"] = (input) =>
    this.#service.countEvaluatorRunsByProject(input);
  listStoredErrorLeftovers: EvaluationApiContract["listStoredErrorLeftovers"] = (input) =>
    this.#storedErrors.listLeftovers(input);
  countUsage: EvaluationApiContract["countUsage"] = (input) => this.#usage.countUsage(input);

  runEvaluator: EvaluationApiContract["runEvaluator"] = (input) =>
    this.#runner.runEvaluation(input);
  checkGuardrail: EvaluationApiContract["checkGuardrail"] = (input) =>
    this.#guardrails.check(input);
  guardrailCallsFailClosed: EvaluationApiContract["guardrailCallsFailClosed"] = (input) =>
    this.#guardrailCalls.failsClosed(input);
  readGuardrailConversation: EvaluationApiContract["readGuardrailConversation"] = (input) =>
    this.#guardrailCalls.readConversation(input);
  answerPlainJsonCall: EvaluationApiContract["answerPlainJsonCall"] = (input) =>
    this.#lateCalls.answer(input);
  resolveSavedEvaluator: EvaluationApiContract["resolveSavedEvaluator"] = (input) =>
    this.#savedEvaluators.resolveForExecution(input);
  findMonitorBySlug: EvaluationApiContract["findMonitorBySlug"] = (input) =>
    this.#slugs.findMonitorBySlug(input);
  isPiiGuardrailSwitchedOff: EvaluationApiContract["isPiiGuardrailSwitchedOff"] = (input) =>
    this.#slugs.isPiiGuardrailSwitchedOff(input);
  findDatasetBySlug: EvaluationApiContract["findDatasetBySlug"] = (input) =>
    this.#slugs.findDatasetBySlug(input);
  findModelForFeature: EvaluationApiContract["findModelForFeature"] = (input) =>
    this.#models.findModelForFeature(input);
  recordEvaluationCost: EvaluationApiContract["recordEvaluationCost"] = (input) =>
    this.#ledger.recordCost(input);
  recordDatasetEvaluationRow: EvaluationApiContract["recordDatasetEvaluationRow"] = (input) =>
    this.#ledger.recordDatasetRow(input);
  matchesEvaluationFilters: EvaluationApiContract["matchesEvaluationFilters"] = (input) =>
    this.#filterMatching.matchesEvaluationFilters(input);
  requestTopicClustering: EvaluationApiContract["requestTopicClustering"] = (input) =>
    this.#clustering.request(input);

  async reportEvaluation(data: ReportEvaluationCommandData): Promise<void> {
    await this.#report.reportEvaluation(data);
  }

  async queueTraceEvaluation(data: ExecuteEvaluationCommandData): Promise<void> {
    if (!this.#commands) throw new Error("this evaluation app was composed with its own report");
    await this.#commands.queueTraceEvaluation(data);
  }

  async listEvaluators(input: EvaluationProjectScope): Promise<EvaluatorCatalogue> {
    // Azure Safety evaluators resolve their credentials solely from the
    // project's azure_safety model provider. There is no environment fallback,
    // so an unconfigured provider reports them as missing. Resolved once and
    // reused for all three Azure evaluator types.
    const azure = await this.#azureSafety.resolveForTenant({ tenantId: input.projectId });
    const azureMissing = azure.kind === "configured" ? [] : [...AZURE_SAFETY_ENV_VARS];
    const environment = this.#environment.read();
    const piiAccess = await this.#privacy.getPiiEvaluationAccess({ projectId: input.projectId });
    const catalogue: EvaluatorCatalogue = {};

    for (const [key, evaluator] of Object.entries(AVAILABLE_EVALUATORS)) {
      const unavailable =
        key === PII_DETECTION_EVALUATOR
          ? piiEvaluatorAvailabilityOf(piiAccess).unavailable
          : undefined;

      catalogue[key] = {
        ...evaluator,
        missingEnvVars: isAzureEvaluatorType(key)
          ? azureMissing
          : [...evaluator.envVars].filter((name) => !environment[name]),
        ...(unavailable ? { unavailable } : {}),
      };
    }

    return catalogue;
  }

  listCustomEvaluators(input: EvaluationProjectScope): Promise<CustomEvaluator[]> {
    return this.#customEvaluators.findAll({ projectId: input.projectId });
  }

  async runTraceEvaluation(
    input: RunTraceEvaluationInput,
    by: Readonly<{ id: string }>,
  ): Promise<EvaluationRunOutcome> {
    const result = await this.#rescore.runForTrace(input, by);

    this.#analytics.evaluationRan({ userId: by.id, projectId: input.projectId });
    await this.#reportRescore({ input, result });

    return result;
  }

  testOnlineEvaluation(
    input: OnlineEvaluationTestInput,
    by: Readonly<{ id: string }>,
  ): Promise<OnlineEvaluationTestResult> {
    return this.#draftTests.test({ input, by });
  }

  backtestOnlineEvaluation({
    input,
    by,
  }: {
    input: OnlineEvaluationBacktestInput;
    by: Readonly<{ id: string }>;
  }): Promise<OnlineEvaluationBacktestResult> {
    return this.#draftTests.backtest({ input, by });
  }

  testEvaluator(options: {
    input: EvaluatorTestInput;
    by: Readonly<{ id: string }>;
  }): Promise<EvaluatorTestResult> {
    return this.#draftTests.testRows(options);
  }

  backtestOnlineEvaluationOnTraces(options: {
    input: OnlineEvaluationTraceBacktestInput;
    by: Readonly<{ id: string }>;
  }): Promise<OnlineEvaluationTraceBacktestResult> {
    return this.#draftTests.backtestOnTraces(options);
  }

  previewOnlineEvaluationTest({
    input,
    by,
  }: {
    input: OnlineEvaluationTestPreviewInput;
    by: Readonly<{ id: string }>;
  }): Promise<OnlineEvaluationTestPreview> {
    return this.#draftTests.preview({ input, by });
  }

  previewOnlineEvaluationForKey(
    request: OnlineEvaluationKeyRequest<OnlineEvaluationRestPreviewInput>,
  ): Promise<OnlineEvaluationRestPreview> {
    return this.#keyTests.preview(request);
  }

  previewKeyTestSpending(
    request: OnlineEvaluationTestSpendingRequest,
  ): Promise<OnlineEvaluationTestStart> {
    return this.#keyTests.startOf(request);
  }

  testOnlineEvaluationForKey(
    request: OnlineEvaluationKeyRequest<OnlineEvaluationRestTestInput>,
  ): Promise<OnlineEvaluationRestTestResult> {
    return this.#keyTests.test(request);
  }

  backtestOnlineEvaluationForKey(
    request: OnlineEvaluationKeyRequest<OnlineEvaluationRestBacktestInput>,
  ): Promise<OnlineEvaluationRestBacktestResult> {
    return this.#keyTests.backtest(request);
  }

  backtestOnlineEvaluationOnDatasetForKey(
    request: OnlineEvaluationKeyRequest<OnlineEvaluationRestDatasetBacktestInput>,
  ): Promise<OnlineEvaluationRestDatasetBacktestResult> {
    return this.#keyTests.backtestOnDataset(request);
  }

  testEvaluatorForKey(
    request: OnlineEvaluationKeyRequest<EvaluatorRestTestInput>,
  ): Promise<EvaluatorRestTestResult> {
    return this.#keyTests.testEvaluator(request);
  }

  async warmupEvaluators(input: WarmupEvaluatorsInput): Promise<EvaluationWarmup> {
    logger.debug(
      { projectId: input.projectId, count: input.count },
      "Warming up evaluator runtime instances",
    );

    await Promise.allSettled(
      Array.from({ length: input.count }, () => this.#probe(input.projectId)),
    );

    return { success: true, count: input.count };
  }

  /** One warmup probe, its failure swallowed: a cold runtime is a nudge, not a request. */
  #probe(projectId: string): Promise<void> {
    return this.#warmup.probe({ projectId }).catch((error: unknown) => {
      logger.debug({ error, projectId }, "Evaluator runtime warmup request failed");
    });
  }

  /** Puts the on-demand run on the pipeline every other verdict travels on. */
  async #reportRescore(params: {
    input: RunTraceEvaluationInput;
    result: EvaluationRunOutcome;
  }): Promise<void> {
    const { input, result } = params;
    const evaluationId = generate(EVALUATION_KSUID_RESOURCE).toString();

    try {
      await this.#report.reportEvaluation({
        tenantId: input.projectId,
        evaluationId,
        evaluatorId: input.evaluatorType,
        evaluatorType: input.evaluatorType,
        traceId: input.traceId,
        status: result.status,
        ...verdictOf(result),
        details: "details" in result ? result.details : undefined,
        error: result.status === "error" ? result.details : undefined,
        ...(result.status === "processed" ? {} : resultReasonFieldOf(result)),
        occurredAt: nowInstant().epochMilliseconds,
      });
    } catch (error) {
      logger.warn(
        { error, evaluationId, evaluatorType: input.evaluatorType },
        "Failed to dispatch single re-evaluation to the evaluation processing pipeline",
      );
    }
  }
}
