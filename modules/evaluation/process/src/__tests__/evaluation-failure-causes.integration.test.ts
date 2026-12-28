/**
 * @vitest-environment node
 * @see modules/evaluation/specs/evaluator-error-taxonomy.feature
 * Why a run failed, from the real execution path to its ClickHouse row, the Redis error rate and
 * the staff counts. Only the evaluator engines, the trace read and the flags are doubles.
 */
import type { ClickHouseClient } from "@clickhouse/client";
import { ClickHouseQueryClient, type QueryDriver, TenantGuard } from "@langwatch/clickhouse-client";
import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import {
  evaluatorFailureHintOf,
  type EvaluationReportedEvent,
  type EvaluationRunData,
} from "@langwatch/evaluation-contract";
import type { EvaluatorApi, SingleEvaluationResult } from "@langwatch/evaluator-contract";
import type { FoldProjectionStore } from "@langwatch/eventing";
import { INSTANT_EVAL_JUDGE_MODEL_ID } from "@langwatch/instant-eval-judge-contract";
import { generate } from "@langwatch/ksuid";
import type { MonitorWithEvaluator } from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { Trace } from "@langwatch/trace-contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { EvaluationRunFoldProjection } from "../eventing/evaluation-run.projection.ts";
import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import { EvaluationExecutionReceiptService } from "../features/execution/services/evaluation-execution-receipt.service.ts";
import { EvaluationExecutionService } from "../features/execution/services/evaluation-execution.service.ts";
import type { EvaluationLlmJudgeService } from "../features/execution/services/evaluation-llm-judge.service.ts";
import { EvaluatorOutcomeService } from "../features/monitors/services/evaluator-outcome.service.ts";
import { MonitorErrorRateService } from "../features/monitors/services/monitor-error-rate.service.ts";
import { ClickHouseEvaluationSession } from "../repositories/clickhouse/clickhouse.evaluation-session.store.ts";
import { EvaluationRunClickHouseWriteRepository } from "../repositories/clickhouse/evaluation-run-write.repository.ts";
import { ClickHouseMonitorPerformanceRepository } from "../repositories/clickhouse/monitor-performance.repository.ts";
import { RedisMonitorErrorRateRepository } from "../repositories/redis/redis.monitor-error-rate.repository.ts";
import type { EvaluationLifecycleService } from "../services/evaluation-lifecycle.service.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
  buildMonitor,
  TestCostRecorder,
} from "./support/evaluation-execution.fixtures.ts";
import { notKeptMonitorJudgments, reportedOf } from "./support/instant-eval-monitor.fixtures.ts";
import { judgeFiles } from "./support/judge-files.fixtures.ts";
import {
  deleteSeededTenantRows,
  startMigratedClickHouse,
} from "./support/monitor-performance.fixtures.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;
const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;

const tenantId = `test-causes-${generate("test").toString()}`;
const CODE_ERROR = "ValueError: order 401 has no items";
const PROVIDER_401 = "Error code: 401 - Incorrect API key provided: sk-bogus******7890";
const REVISION = new Date("2026-12-23T10:00:00.000Z");

type RateExceeded = Parameters<EvaluationLifecycleService["monitorErrorRateExceeded"]>[0];

const monitorOf = (overrides: Record<string, unknown>) =>
  buildMonitor({
    projectId: tenantId,
    executionMode: "ON_MESSAGE",
    updatedAt: REVISION,
    ...overrides,
  });

const CODE_MONITOR = monitorOf({
  id: "monitor-code",
  checkType: "code/evaluator-1",
  evaluator: {
    id: "evaluator-1",
    projectId: tenantId,
    type: "code",
    version: 1,
    engine: { kind: "code", source: "inline" },
  },
});
const PROVIDER_MONITOR = monitorOf({
  id: "monitor-provider",
  checkType: "langevals/llm_boolean",
  parameters: { model: "openai/gpt-6-luna", prompt: "is the reply polite?" },
});
const INSTANT_MONITOR = monitorOf({
  id: "monitor-instant",
  checkType: "langevals/llm_boolean",
  parameters: { model: INSTANT_EVAL_JUDGE_MODEL_ID, prompt: "is the reply polite?" },
});

const errored = (error_type: string, details: string): SingleEvaluationResult => ({
  status: "error",
  error_type,
  details,
  traceback: [],
});

const TRACE: Trace = {
  trace_id: "trace-1",
  project_id: tenantId,
  metadata: {},
  input: { value: "where is my order?" },
  output: { value: "it ships tomorrow" },
  timestamps: { started_at: 0, inserted_at: 0, updated_at: 0 },
  spans: [],
};

/** The real execution service, whose engines fail the way each monitor's does in production. */
function executionService(): EvaluationExecutionService {
  return EvaluationExecutionService.create({
    comparisons: createApiFixture(),
    isSaas: true,
    media: judgeFiles(),
    runs: { findTraceEvaluations: async () => [] },
    authz: {
      authorizeInternal: async () => {
        throw new Error("these cases read no earlier evaluations");
      },
    },
    traces: { readTracesWithSpans: async () => [TRACE], readThreadsTraces: async () => [TRACE] },
    spanDigest: { format: async () => "", formatThread: async () => "" },
    azureSafety: { resolveForTenant: async () => ({ kind: "unconfigured" }) },
    environment: { read: () => ({}) },
    llmJudge: createApiFixture<EvaluationLlmJudgeService>(
      {
        judgeHere: async ({ settings }) =>
          settings?.model === INSTANT_EVAL_JUDGE_MODEL_ID
            ? { kind: "elsewhere" }
            : { kind: "judged", result: errored("AuthenticationError", PROVIDER_401) },
      },
      "llmJudge",
    ),
    evaluators: createApiFixture<EvaluatorApi>({
      augmentResult: ({ result }) => result,
      executeCode: async () => errored("CODE_EVALUATOR_ERROR", CODE_ERROR),
    }),
    workflowExecutor: {
      run: () => {
        throw new Error("no case runs a workflow");
      },
    },
    judges: {
      judge: async () => ({
        outcome: "judged",
        judgement: {
          verdicts: [],
          skippedReason: "classifier_input_too_large",
          inputTokens: 0,
          isTextTruncated: false,
        },
        priceUsd: 0,
      }),
      routedSearchCall: async () => ({ outcome: "unrouted" }),
    },
    projectModels: { findModelToCall: async () => null },
    decisionModels: {
      resolveDecisionModel: async () => ({ kind: "langwatch" }),
      listDecisionModelsForProject: async () => [],
    },
    judgeRouting: {
      isRouted: async () => false,
      isInstantRouted: async () => false,
      isHostedOff: async () => false,
    },
    monitorJudgments: notKeptMonitorJudgments(),
    projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
    privacy: createApiFixture<DataPrivacyApi>(),
  });
}

function rowOf(event: EvaluationReportedEvent): EvaluationRunData {
  const store: FoldProjectionStore<EvaluationRunData> = {
    get: async () => ({ kind: "empty" as const }),
    store: async () => {},
  };
  const projection = EvaluationRunFoldProjection.create({ store });
  const now = Date.now();
  return {
    ...projection.handleEvaluationReported(event, projection.init()),
    scheduledAt: now,
    createdAt: now,
    updatedAt: now,
    LastEventOccurredAt: now,
  };
}

describe.skipIf(!clickHouseUrl || !redisUrl)("why a run failed, stored where it failed", () => {
  let clickHouse: ClickHouseClient;
  let redis: RedisConnection;
  let writes: EvaluationRunClickHouseWriteRepository;
  let outcomes: EvaluatorOutcomeService;
  const exceeded: RateExceeded[] = [];

  beforeAll(async () => {
    clickHouse = await startMigratedClickHouse();
    redis = new RedisConnectionService().connect({
      url: redisUrl,
      clusterEndpoints: undefined,
      dbIndex: undefined,
    })!;
    writes = EvaluationRunClickHouseWriteRepository.create({
      resolveClient: async () => clickHouse as never,
    });
    const refuse = async () => {
      throw new Error("this suite writes through its repository");
    };
    const driver: QueryDriver = {
      async execute({ sql, params, settings }) {
        const result = await clickHouse.query({
          query: sql,
          format: "JSONEachRow",
          ...(params === undefined ? {} : { query_params: params }),
          ...(settings === undefined ? {} : { clickhouse_settings: settings }),
        });
        return { rows: await result.json() };
      },
      insert: refuse,
      command: refuse,
    };
    const routed = new ClickHouseQueryClient({ tenantGuard: new TenantGuard(), driver });
    outcomes = EvaluatorOutcomeService.create({
      repository: ClickHouseMonitorPerformanceRepository.create({
        resolveClient: async (tenant) => new ClickHouseEvaluationSession(routed, tenant),
      }),
    });
  }, 120_000);

  afterAll(async () => {
    if (clickHouse) await deleteSeededTenantRows({ client: clickHouse, tenantId });
    const keys = (await redis?.keys(`evaluation:monitor_error_rate:{${tenantId}:*`)) ?? [];
    if (keys.length > 0) await redis.del(...keys);
    await redis?.quit();
  });

  /** Runs the monitor on `count` traces, through the receipt, the outcome and the Redis counts. */
  async function settle(monitor: MonitorWithEvaluator, count: number) {
    const intent = EvaluationExecutionIntentService.create({
      ...buildExecutionDeps({ monitor }),
      executionReceipt: EvaluationExecutionReceiptService.create({
        execution: executionService(),
        costs: new TestCostRecorder(),
      }),
      monitorErrorRates: MonitorErrorRateService.create({
        counts: RedisMonitorErrorRateRepository.create({ redis }),
        lifecycle: createApiFixture<EvaluationLifecycleService>({
          monitorErrorRateExceeded: async (fact) => void exceeded.push(fact),
        }),
      }),
    });
    const events = [];
    for (let index = 0; index < count; index++) {
      events.push(
        ...(await intent.handle(
          buildExecuteCommand({
            tenantId,
            evaluatorId: monitor.id,
            evaluatorType: monitor.checkType,
            evaluationId: `${monitor.id}-${generate("test").toString()}`,
          }),
        )),
      );
    }
    return events;
  }

  async function stored(evaluatorId: string) {
    const result = await clickHouse.query({
      query: `
        SELECT Status, Error, Details, Reason FROM evaluation_runs
        WHERE TenantId = {tenantId:String} AND EvaluatorId = {evaluatorId:String}
      `,
      query_params: { tenantId, evaluatorId },
      format: "JSONEachRow",
    });
    return result.json();
  }

  async function settleAndStore(monitor: MonitorWithEvaluator) {
    for (const event of await settle(monitor, 1)) {
      if (event.type !== "lw.evaluation.reported") throw new Error(`unexpected ${event.type}`);
      await writes.upsert({ data: rowOf(event), tenantId });
    }
  }

  /** @scenario "A run stores the cause of its error or skip" */
  it("stores a code error's own message and each run's cause in its Reason", async () => {
    for (const monitor of [CODE_MONITOR, PROVIDER_MONITOR, INSTANT_MONITOR]) {
      await settleAndStore(monitor);
    }

    expect(await stored("monitor-code")).toEqual([
      expect.objectContaining({ Status: "error", Error: CODE_ERROR, Reason: "evaluator_error" }),
    ]);
    expect(await stored("monitor-provider")).toEqual([
      expect.objectContaining({
        Status: "error",
        Error: evaluatorFailureHintOf("evaluator_credential_invalid"),
        Reason: "evaluator_credential_invalid",
      }),
    ]);
    expect(await stored("monitor-instant")).toEqual([
      expect.objectContaining({
        Status: "skipped",
        Details: "Instant Evals skipped this evaluation: classifier_input_too_large",
        Reason: "classifier_input_too_large",
      }),
    ]);
  });

  /** @scenario "An error stored before its cause was reads as it did" */
  it("counts an old row by its text and a code error as other", async () => {
    const old = monitorOf({ ...PROVIDER_MONITOR, id: "monitor-old" });
    const code = monitorOf({ ...CODE_MONITOR, id: "monitor-code-counted" });
    const [event] = await settle(old, 1);
    if (event?.type !== "lw.evaluation.reported") throw new Error("no reported event");
    const { reason: _reason, ...data } = reportedOf([event]);
    await writes.upsert({ data: rowOf({ ...event, data }), tenantId });
    await settleAndStore(code);
    const now = Date.now();

    const counts = await outcomes.countEvaluatorOutcomes({
      projectIds: [tenantId],
      since: now - 60 * 60_000,
      until: now + 60_000,
    });

    expect(await stored("monitor-old")).toEqual([expect.objectContaining({ Reason: null })]);
    const codesOf = (id: string) =>
      counts.find(({ evaluatorId }) => evaluatorId === id)?.errorsByCode;
    expect(codesOf("monitor-old")).toEqual([{ code: "evaluator_credential_invalid", count: 1 }]);
    expect(codesOf("monitor-code-counted")).toEqual([{ code: "other", count: 1 }]);
  });

  /** @scenario "The most common error is reported with its cause" */
  it("reports a refused key at ten runs and leaves the code's own 401 running", async () => {
    const provider = monitorOf({ ...PROVIDER_MONITOR, id: "monitor-provider-rate" });
    const code = monitorOf({ ...CODE_MONITOR, id: "monitor-code-rate" });

    await settle(code, 49);
    await settle(provider, 9);
    expect(exceeded).toEqual([]);

    await settle(provider, 1);
    expect(exceeded).toEqual([
      expect.objectContaining({
        monitorId: provider.id,
        runs: 10,
        topCause: "evaluator_credential_invalid",
      }),
    ]);

    await settle(code, 1);
    expect(exceeded[1]).toMatchObject({
      monitorId: code.id,
      runs: 50,
      topError: CODE_ERROR,
      topCause: "evaluator_error",
    });
  });
});
