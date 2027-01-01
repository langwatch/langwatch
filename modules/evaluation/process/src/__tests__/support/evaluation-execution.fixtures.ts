import {
  type EvaluationExecutionResult,
  type EvaluationRunData,
  type ExecuteEvaluationCommandData,
  type MonitorPerformanceQuery,
  type OnlineEvaluationPerformance,
  executeEvaluationCommandDataSchema,
  EXECUTE_EVALUATION_COMMAND_TYPE,
  type ExecuteEvaluationCommand as ExecuteEvaluationInput,
} from "@langwatch/evaluation-contract";
import {
  EvaluatorVersionNotFoundError,
  type Evaluator,
  type EvaluatorApi,
} from "@langwatch/evaluator-contract";
import type { Command } from "@langwatch/eventing";
import { createTenantId } from "@langwatch/eventing";
import type { MonitorApi, MonitorIdInput, MonitorWithEvaluator } from "@langwatch/monitor-contract";
import { MonitorNotFoundError, monitorWithEvaluatorSchema } from "@langwatch/monitor-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type {
  EvaluationTraceEvent,
  EvaluationTraceSpan,
  TraceApi,
} from "@langwatch/trace-contract";
import { vi } from "vitest";

import type { EvaluationAzureSafetyCredentialsResolution } from "../../features/evaluators/services/azure-safety-credentials.service.ts";
import type { EvaluationCostService } from "../../features/execution/services/evaluation-cost.service.ts";
import type { ExecuteEvaluationCommandDeps } from "../../features/execution/services/evaluation-execution-intent.service.ts";
import type { EvaluationExecutionReceiptService } from "../../features/execution/services/evaluation-execution-receipt.service.ts";
import { EvaluationRetiredEvaluatorService } from "../../features/execution/services/evaluation-retired-evaluator.service.ts";
import { EvaluationSettingsRecoverySwitchService } from "../../features/execution/services/evaluation-settings-recovery-switch.service.ts";
import { ErasedTraces } from "./erased-traces.fixture.ts";

export function buildExecuteCommand(
  overrides: Partial<ExecuteEvaluationCommandData> = {},
): Command<ExecuteEvaluationCommandData> {
  const data = executeEvaluationCommandDataSchema.parse({
    tenantId: "project-evaluation-test",
    traceId: "trace-evaluation-test",
    evaluationId: "evaluation-test",
    evaluatorId: "monitor-test",
    evaluatorType: "custom/test",
    occurredAt: 1_700_000_000_000,
    ...overrides,
  });

  return {
    tenantId: createTenantId(data.tenantId),
    aggregateId: data.evaluationId,
    type: EXECUTE_EVALUATION_COMMAND_TYPE,
    data,
  };
}

export function buildMonitor(overrides: Record<string, unknown> = {}): MonitorWithEvaluator {
  const { evaluator: evaluatorOverride, ...monitorOverrides } = overrides;
  const evaluator =
    evaluatorOverride !== null && typeof evaluatorOverride === "object"
      ? {
          id: "evaluator-test",
          projectId: "project-evaluation-test",
          name: "Test evaluator",
          slug: "test-evaluator",
          type: "evaluator",
          config: {},
          workflowId: null,
          copiedFromEvaluatorId: null,
          archivedAt: null,
          createdAt: new Date(0),
          updatedAt: new Date(0),
          ...evaluatorOverride,
        }
      : (evaluatorOverride ?? null);

  return monitorWithEvaluatorSchema.parse({
    id: "monitor-test",
    projectId: "project-evaluation-test",
    experimentId: null,
    evaluatorId: null,
    checkType: "custom/test",
    name: "Test monitor",
    slug: "test-monitor",
    executionMode: "MANUALLY",
    enabled: true,
    preconditions: [],
    parameters: {},
    mappings: null,
    sample: 1,
    level: "trace",
    threadIdleTimeout: null,
    createdAt: new Date(0),
    updatedAt: new Date(0),
    ...monitorOverrides,
    evaluator,
  });
}

/**
 * The one monitor read an execution makes. Narrowed to
 * `MonitorApi.getById`: everything else a monitor can answer
 * belongs to the monitor feature's own tests.
 */
export class TestMonitorLookup implements Pick<MonitorApi, "getById"> {
  readonly getById = vi.fn(async (input: MonitorIdInput): Promise<MonitorWithEvaluator> => {
    if (!this.monitor) throw new MonitorNotFoundError(input.id);
    return this.monitor;
  });

  constructor(private readonly monitor: MonitorWithEvaluator | null) {}
}

/** The two trace reads an execution makes, each a spy that answers empty. */
export class TestTraceApi implements Pick<
  TraceApi,
  "getEvaluationSpans" | "getEvaluationEvents" | "findErasedTraceIds"
> {
  readonly erased = new ErasedTraces();
  readonly findErasedTraceIds = this.erased.findErasedTraceIds;

  readonly getEvaluationSpans = vi.fn(
    async (_input: {
      tenantId: string;
      traceId: string;
      occurredAtMs?: number;
    }): Promise<EvaluationTraceSpan[]> => [],
  );

  readonly getEvaluationEvents = vi.fn(
    async (_input: {
      tenantId: string;
      traceId: string;
      occurredAtMs?: number;
    }): Promise<EvaluationTraceEvent[]> => [],
  );
}

export class TestEvaluationService {
  readonly executeForTrace = vi.fn(
    async (_input: ExecuteEvaluationInput): Promise<EvaluationExecutionResult> => ({
      status: "processed",
      score: 1,
      passed: true,
    }),
  );

  async upsertRun(_input: never): Promise<void> {}

  async upsertRuns(_input: never): Promise<void> {}

  async getRunByEvaluationId(_input: never): Promise<EvaluationRunData> {
    throw new Error("unused evaluation capability");
  }

  async findRunByEvaluationId(_input: never): Promise<EvaluationRunData | null> {
    return null;
  }

  async findRunsByTraceId(_input: never): Promise<EvaluationRunData[]> {
    return [];
  }

  async findInputs(_input: never): Promise<Record<string, unknown> | null> {
    return null;
  }

  async getMonitorPerformance(
    _input: MonitorPerformanceQuery,
  ): Promise<OnlineEvaluationPerformance[]> {
    return [];
  }
}

export class TestCostRecorder implements Pick<EvaluationCostService, "recordCost"> {
  readonly created = vi.fn();
  private readonly costs = new Map<string, string>();

  readonly recordCost = vi.fn(
    async (_input: {
      projectId: string;
      isGuardrail: boolean;
      evaluatorName: string;
      evaluatorId: string;
      traceId: string;
      idempotencyKey: string;
      amount: number;
      currency: string;
      capDay?: string;
    }): Promise<string> => {
      const existing = this.costs.get(_input.idempotencyKey);
      if (existing) return existing;

      const costId = `evaluation-cost:${_input.idempotencyKey}`;
      this.costs.set(_input.idempotencyKey, costId);
      this.created(_input);
      return costId;
    },
  );
}

/** In-memory receipt boundary used to make redelivery observable in unit tests. */
export class TestEvaluationExecutionReceipt implements Pick<
  EvaluationExecutionReceiptService,
  "execute"
> {
  readonly calls = vi.fn();

  async execute(input: {
    tenantId: string;
    evaluationId: string;
    operationKey: string;
    command: ExecuteEvaluationInput;
    cost: {
      isGuardrail: boolean;
      evaluatorName: string;
      evaluatorId: string;
      traceId: string;
      capDay?: string;
    };
  }): Promise<{ result: EvaluationExecutionResult; costId: string | null }> {
    this.calls(input);
    const cached = this.outcomes.get(input.evaluationId);
    if (cached) return cached;

    const result = await this.evaluations.executeForTrace(input.command);
    const costId =
      result.status === "processed" && result.cost
        ? await this.costRecorder.recordCost({
            projectId: input.tenantId,
            isGuardrail: input.cost.isGuardrail,
            evaluatorName: input.cost.evaluatorName,
            evaluatorId: input.cost.evaluatorId,
            traceId: input.cost.traceId,
            idempotencyKey: `${input.operationKey}:cost`,
            amount: result.cost.amount,
            currency: result.cost.currency,
            capDay: input.cost.capDay,
          })
        : null;
    const outcome = { result, costId };
    this.outcomes.set(input.evaluationId, outcome);
    return outcome;
  }

  constructor(
    private readonly evaluations: TestEvaluationService,
    private readonly costRecorder: TestCostRecorder,
    private readonly outcomes = new Map<
      string,
      { result: EvaluationExecutionResult; costId: string | null }
    >(),
  ) {}
}

/** Records each next attempt the outcome sends instead of queueing it. */
export class TestEvaluationRetries {
  readonly retryEvaluation = vi.fn(
    async (_input: { data: ExecuteEvaluationCommandData; delayMs: number }): Promise<void> =>
      undefined,
  );
}

export interface EvaluationExecutionFixtureOptions {
  monitor?: MonitorWithEvaluator | null;
  executionResult?: EvaluationExecutionResult;
  executionError?: Error;
  azureCredentials?: Record<string, string> | null;
  settingsRecoveryDisabled?: () => Promise<boolean>;
  /** The deployment's evaluator retry window; two hours, the default, unless a test names one. */
  retryWindowMs?: number;
  /** The evaluator versions a micro-batch match may read back; none by default. */
  evaluatorVersions?: readonly Evaluator[];
  /** The decision model the project's Instant Evals run on; LangWatch's unless a test names one. */
  ownDecisionModel?: string;
  /** A self-hosted project's normal evaluator model; the hosted product unless a test names one. */
  selfHostedModel?: string;
}

/** Reads one of the given evaluator versions, refusing any other as the evaluator module does. */
function evaluatorVersionsOf(versions: readonly Evaluator[]): Pick<EvaluatorApi, "getById"> {
  return createApiFixture<EvaluatorApi>({
    getById: vi.fn(async ({ id, version }: Parameters<EvaluatorApi["getById"]>[0]) => {
      const found = versions.find((row) => row.id === id && row.version === version);
      if (!found) throw new EvaluatorVersionNotFoundError({ evaluatorId: id, version });
      return found;
    }),
  });
}

/** evaluatorRetryWindowMinutes' default, in milliseconds. */
export const DEFAULT_RETRY_WINDOW_MS = 120 * 60_000;

export function buildExecutionDeps(
  options: EvaluationExecutionFixtureOptions = {},
): ExecuteEvaluationCommandDeps & {
  monitors: TestMonitorLookup;
  traces: TestTraceApi;
  evaluations: TestEvaluationService;
  costRecorder: TestCostRecorder;
  executionReceipt: TestEvaluationExecutionReceipt;
  retries: TestEvaluationRetries;
} {
  const monitors = new TestMonitorLookup(
    options.monitor === undefined ? buildMonitor() : options.monitor,
  );
  const traces = new TestTraceApi();
  const evaluations = new TestEvaluationService();
  if (options.executionResult)
    evaluations.executeForTrace.mockResolvedValue(options.executionResult);
  if (options.executionError) evaluations.executeForTrace.mockRejectedValue(options.executionError);
  const costRecorder = new TestCostRecorder();
  const executionReceipt = new TestEvaluationExecutionReceipt(evaluations, costRecorder);
  const azureSafetyCredentials = vi.fn(
    async (_input: { tenantId: string }): Promise<EvaluationAzureSafetyCredentialsResolution> =>
      options.azureCredentials
        ? { kind: "configured", credentials: options.azureCredentials }
        : { kind: "unconfigured" },
  );

  return {
    monitors,
    evaluators: evaluatorVersionsOf(options.evaluatorVersions ?? []),
    traces,
    executionReceipt,
    azureSafetyCredentials: {
      resolveForTenant: azureSafetyCredentials,
    },
    settingsRecovery: EvaluationSettingsRecoverySwitchService.create({
      isEnabled: async () => (options.settingsRecoveryDisabled ?? (async () => false))(),
    }),
    retiredJudges: EvaluationRetiredEvaluatorService.create({
      evaluators: { findRetiredTypes: async () => [] },
      projectModels: { findModelToCall: async () => options.selfHostedModel ?? null },
      decisionModels: {
        resolveDecisionModel: async () => {
          const model = options.ownDecisionModel;
          if (model === undefined) return { kind: "langwatch" };
          const providerModel = "gpt-6-luna";
          const at = {
            endpoint: "https://api.openai.com/v1/decisions",
            authHeader: "bearer",
          } as const;
          return {
            kind: "own",
            model,
            wire: "openai_decisions",
            providerModel,
            ...at,
            apiKey: "k",
          };
        },
        listDecisionModelsForProject: async () => [],
      },
      llmJudge: {
        isLangevalsAzure: async () => false,
        chatModelsOf: () => ({ canCall: async () => true, findOwn: async () => [] }),
      },
      modelEnvResolver: { resolveForEvaluator: async () => ({ env: {} }) as never },
      isSaas: options.selfHostedModel === undefined,
    }),
    confirmedOrganization: { allowsUnattendedSpend: async () => true },
    inputsOffload: {
      offload: async ({ inputs }) => inputs,
    },
    retryWindowMs: options.retryWindowMs ?? DEFAULT_RETRY_WINDOW_MS,
    retries: new TestEvaluationRetries(),
    evaluations,
    costRecorder,
  };
}
