import type { AnalyticsApi } from "@langwatch/analytics-contract";
import type { AnnotationApi } from "@langwatch/annotation-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { DatasetApi } from "@langwatch/dataset-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type {
  CustomEvaluator,
  EvaluationRunOutcome,
  EvaluationServerConfig,
  ReportEvaluationCommandData,
  RunTraceEvaluationInput,
} from "@langwatch/evaluation-contract";
import {
  EVAL_INPUTS_HARD_CEILING_BYTES,
  EVAL_INPUTS_INLINE_MAX_BYTES,
} from "@langwatch/evaluation-contract";
import type { EvaluatorApi } from "@langwatch/evaluator-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { InstantEvalJudgeApi } from "@langwatch/instant-eval-judge-contract";
import type { ModelProviderApi } from "@langwatch/model-provider-contract";
import type { MonitorApi } from "@langwatch/monitor-contract";
import type { NotificationService } from "@langwatch/notification-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import type { StoredObjectApi } from "@langwatch/stored-object-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import type { UserApi } from "@langwatch/user-contract";
import type { WorkflowApi } from "@langwatch/workflow-contract";

import {
  ownProof,
  ownProofAuthorizer,
} from "../../__tests__/support/authorization-proofs.fixture.ts";
import { ErasedTraces } from "../../__tests__/support/erased-traces.fixture.ts";
import { MemoryLangevalsChannel } from "../../channels/memory/memory.langevals.channel.ts";
import { evaluationProcessModule } from "../../evaluation.module.ts";
import { EvaluationProcessingStoresAdapter } from "../../eventing/evaluation-processing-stores.pipeline.ts";
import type { StoredInputsResolution } from "../../features/batch/services/evaluation-batch-item-inputs.service.ts";
import type { EvaluatorEnvironmentService } from "../../features/evaluators/services/evaluator-environment.service.ts";
import { LangevalsClusteringService } from "../../features/evaluators/services/langevals-clustering.service.ts";
import type { EvaluationExecutionService } from "../../features/execution/services/evaluation-execution.service.ts";
import type { EvaluationRepositories } from "../../repositories/evaluation.repositories.ts";
import type { EvaluationRetentionLookup } from "../../repositories/evaluation.repository.ts";
import { MemoryEvaluationRepositories } from "../../repositories/memory/memory.evaluation.repositories.ts";
import type { EvaluationCommandDispatcherService } from "../../services/evaluation-command-dispatcher.service.ts";
import { EvaluationErasedTraceService } from "../../services/evaluation-erased-trace.service.ts";
import { EvaluationRunProjectionService } from "../../services/evaluation-run-projection.service.ts";
import {
  EvaluationModule,
  type EvaluationCustomEvaluators,
  type EvaluationInfrastructure,
  type EvaluationRescore,
  type EvaluationRunAnalytics,
  type EvaluationWarmupProbe,
} from "../evaluation.app.ts";

/** The environment a test names, with nothing inherited from the process. */
export class TestEvaluationInstallEnvironment implements Pick<EvaluatorEnvironmentService, "read"> {
  constructor(private readonly environment: Readonly<Record<string, string | undefined>> = {}) {}

  read(): Readonly<Record<string, string | undefined>> {
    return this.environment;
  }
}

export class TestEvaluationCustomEvaluators implements EvaluationCustomEvaluators {
  readonly calls: { projectId: string }[] = [];

  constructor(private readonly evaluators: CustomEvaluator[] = []) {}

  async findAll(input: Readonly<{ projectId: string }>): Promise<CustomEvaluator[]> {
    this.calls.push({ projectId: input.projectId });

    return this.evaluators;
  }
}

export class TestEvaluationRescore implements EvaluationRescore {
  readonly calls: RunTraceEvaluationInput[] = [];

  constructor(private readonly outcome: EvaluationRunOutcome) {}

  async runForTrace(input: RunTraceEvaluationInput): Promise<EvaluationRunOutcome> {
    this.calls.push(input);

    return this.outcome;
  }
}

export class TestEvaluationWarmup implements EvaluationWarmupProbe {
  readonly probes: string[] = [];

  constructor(private readonly failing = false) {}

  async probe(input: Readonly<{ projectId: string }>): Promise<void> {
    this.probes.push(input.projectId);
    if (this.failing) throw new Error("evaluator runtime cold");
  }
}

export class TestEvaluationRunAnalytics implements EvaluationRunAnalytics {
  readonly runs: { userId: string; projectId: string }[] = [];

  evaluationRan(input: Readonly<{ userId: string; projectId: string }>): void {
    this.runs.push({ ...input });
  }
}

export class TestEvaluationReport implements Pick<
  EvaluationCommandDispatcherService,
  "reportEvaluation"
> {
  readonly reported: ReportEvaluationCommandData[] = [];

  constructor(private readonly failing = false) {}

  async reportEvaluation(data: ReportEvaluationCommandData): Promise<void> {
    if (this.failing) throw new Error("queue unavailable");
    this.reported.push(data);
  }
}

class UnreachableExecution implements Pick<EvaluationExecutionService, "execute"> {
  execute(): never {
    throw new Error("This test composed no evaluator engine.");
  }
}

class PlatformDefaultRetention implements EvaluationRetentionLookup {
  getPlatformDefaultRetentionDays(): number {
    return 30;
  }

  async findRetentionDays(): Promise<number[]> {
    return [];
  }
}

class PassThroughInputsResolution implements StoredInputsResolution {
  async resolveInputs(input: {
    tenantId: string;
    inputs: Record<string, unknown>;
  }): Promise<Record<string, unknown>> {
    return input.inputs;
  }

  async resolveInputsForBackgroundJob(input: {
    tenantId: string;
    inputs: Record<string, unknown>;
  }): Promise<Record<string, unknown>> {
    return input.inputs;
  }
}

/**
 * The collaborators the public evaluation doors reach. A test that exercises a
 * door names the one it needs; every other one refuses by name rather than
 * answering a fake row.
 */
function unreachable(what: string): () => never {
  return () => {
    throw new Error(`This test composed no ${what}.`);
  };
}

export function createEvaluationTestDoorInfrastructure(): Pick<
  EvaluationInfrastructure,
  "slugs" | "savedEvaluators" | "models" | "ledger" | "runner" | "draftTests" | "keyTests"
> {
  return {
    slugs: {
      findMonitorBySlug: unreachable("monitor directory"),
      findDatasetBySlug: unreachable("dataset directory"),
      isPiiGuardrailSwitchedOff: unreachable("monitor directory"),
    },
    savedEvaluators: { resolveForExecution: unreachable("saved evaluator directory") },
    models: { findModelForFeature: async () => null },
    ledger: {
      recordCost: unreachable("cost ledger"),
      recordDatasetRow: unreachable("cost ledger"),
    },
    runner: { runEvaluation: unreachable("evaluator runtime") },
    draftTests: {
      test: unreachable("online evaluation test runtime"),
      testRows: unreachable("online evaluation test runtime"),
      preview: unreachable("online evaluation test runtime"),
      backtest: unreachable("online evaluation test runtime"),
      backtestOnTraces: unreachable("online evaluation test runtime"),
    },
    keyTests: {
      preview: unreachable("online evaluation test runtime"),
      test: unreachable("online evaluation test runtime"),
      backtest: unreachable("online evaluation test runtime"),
      backtestOnDataset: unreachable("online evaluation test runtime"),
      testEvaluator: unreachable("online evaluation test runtime"),
      startOf: unreachable("online evaluation test runtime"),
    },
  };
}

export function createEvaluationTestInfrastructure(
  overrides: Partial<EvaluationInfrastructure> = {},
): EvaluationInfrastructure {
  return {
    retention: new PlatformDefaultRetention(),
    execution: new UnreachableExecution(),
    inputResolution: new PassThroughInputsResolution(),
    environment: new TestEvaluationInstallEnvironment(),
    customEvaluators: new TestEvaluationCustomEvaluators(),
    rescore: new TestEvaluationRescore({ status: "skipped", details: "" } as EvaluationRunOutcome),
    warmup: new TestEvaluationWarmup(),
    analytics: new TestEvaluationRunAnalytics(),
    report: new TestEvaluationReport(),
    ...createEvaluationTestDoorInfrastructure(),
    ...overrides,
  };
}

export function createEvaluationTestApp(
  input: Readonly<{
    members?: Partial<EvaluationInfrastructure>;
    repositories?: EvaluationRepositories;
    dependencies?: Partial<{
      workflows: WorkflowApi;
      traces: TraceApi;
      modelProviders: ModelProviderApi;
      retention: DataRetentionApi;
      featureFlags: FeatureFlagApi;
      evaluators: EvaluatorApi;
      monitors: MonitorApi;
      analytics: AnalyticsApi;
      datasets: DatasetApi;
      judges: InstantEvalJudgeApi;
      authz: AuthzApi;
      projects: ProjectApi;
      organizations: OrganizationApi;
      notifications: NotificationService;
      privacy: DataPrivacyApi;
      plans: EntitlementApi;
      annotations: AnnotationApi;
      users: UserApi;
    }>;
    clustering?: LangevalsClusteringService;
  }> = {},
): EvaluationModule {
  const repositories = input.repositories ?? MemoryEvaluationRepositories.create();

  return EvaluationModule.fromInfrastructure({
    infrastructure: createEvaluationTestInfrastructure(input.members ?? {}),
    repositories,
    dependencies: {
      workflows: input.dependencies?.workflows ?? createApiFixture<WorkflowApi>(),
      traces: input.dependencies?.traces ?? createApiFixture<TraceApi>(),
      modelProviders:
        input.dependencies?.modelProviders ??
        createApiFixture<ModelProviderApi>({ getExecutionProviders: async () => ({}) }),
      retention: input.dependencies?.retention ?? createApiFixture<DataRetentionApi>(),
      featureFlags: input.dependencies?.featureFlags ?? createApiFixture<FeatureFlagApi>(),
      evaluators: input.dependencies?.evaluators ?? createApiFixture<EvaluatorApi>(),
      monitors: input.dependencies?.monitors ?? createApiFixture<MonitorApi>(),
      analytics: input.dependencies?.analytics ?? createApiFixture<AnalyticsApi>(),
      datasets: input.dependencies?.datasets ?? createApiFixture<DatasetApi>(),
      judges: input.dependencies?.judges ?? createApiFixture<InstantEvalJudgeApi>(),
      storedObjects: createApiFixture<StoredObjectApi>(),
      authz:
        input.dependencies?.authz ??
        createApiFixture<AuthzApi>({
          authorizeInternal: async ({ projectId }) => ownProof({ projectId }),
        }),
      projects: input.dependencies?.projects ?? createApiFixture<ProjectApi>(),
      organizations: input.dependencies?.organizations ?? createApiFixture<OrganizationApi>(),
      notifications: input.dependencies?.notifications ?? createApiFixture<NotificationService>(),
      plans: input.dependencies?.plans ?? createApiFixture<EntitlementApi>(),
      annotations: input.dependencies?.annotations ?? createApiFixture<AnnotationApi>(),
      users: input.dependencies?.users ?? createApiFixture<UserApi>(),
      privacy:
        input.dependencies?.privacy ??
        createApiFixture<DataPrivacyApi>({
          getPiiEvaluationAccess: async () => ({ kind: "available" }),
        }),
    },
    clustering:
      input.clustering ??
      LangevalsClusteringService.create({
        endpoint: undefined,
        langevals: MemoryLangevalsChannel.create(),
        staging: repositories.langevalsStaging,
      }),
    executionIntent: {
      execute: () => Promise.reject(new Error("this test composed no evaluation execution intent")),
    },
    eventing: EvaluationProcessingStoresAdapter.create({
      runs: EvaluationRunProjectionService.create({
        repository: repositories.runs,
        retention: new PlatformDefaultRetention(),
      }),
      analytics: createApiFixture<AnalyticsApi>(),
      analyticsFoldCache: repositories.analyticsFoldCache,
      defaultRetentionDays: () => 30,
      tenantRetention: { resolve: async () => null },
      authorizeFoldRead: ownProofAuthorizer,
      erasedTraces: EvaluationErasedTraceService.create({ traces: new ErasedTraces().api }),
      eraseTraces: async () => {},
    }),
  });
}

/** `createApp` composes no secrets chain: the install gets a scope answering every handle unset. */
export const installableEvaluation: typeof evaluationProcessModule = {
  ...evaluationProcessModule,
  install: (args) =>
    evaluationProcessModule.install({
      ...args,
      secrets: new ScopedSecrets(async (_handle, build) => build(undefined)),
    }),
};

/** The parsed config an installation test hands the module: main's defaults, no endpoint. */
export const EVALUATION_TEST_CONFIG: EvaluationServerConfig = {
  foldCacheTtlSeconds: 300,
  langevalsEndpoint: undefined,
  stagingThresholdBytes: undefined,
  stagingTtlSeconds: 600,
  evaluationMaxPayloadBytes: 16_000_000,
  topicClusteringMaxPayloadBytes: 180_000_000,
  inputsInlineMaxBytes: EVAL_INPUTS_INLINE_MAX_BYTES,
  inputsHardCeilingBytes: EVAL_INPUTS_HARD_CEILING_BYTES,
  azureContentSafetyEndpoint: undefined,
  enablePresidio: undefined,
  evaluatorRetryWindowMinutes: 120,
  blockLocalHttpCalls: true,
  allowedProxyHosts: [],
  isSaas: true,
};
