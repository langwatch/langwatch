/**
 * Evaluations reported by OpenTelemetry's `gen_ai.evaluation.result`, as a log record and as a
 * span event, on a trace deleted forever (ADR-217): evaluation's own pipeline over the migrated
 * ClickHouse, its runs, their by-trace index and their events.
 * @vitest-environment node
 * @see modules/trace/specs/trace-removal.feature
 */
import { randomUUID } from "node:crypto";

import type { ClickHouseClient } from "@clickhouse/client";
import { vendorQueryClient } from "@langwatch/clickhouse-client/testing";
import type { ReportEvaluationCommandData } from "@langwatch/evaluation-contract";
import { createTenantId, EventSourcing } from "@langwatch/eventing";
import {
  createEventingRetentionConfiguration,
  EventingClickHouseEventRepository,
  EventingClickHouseEventStore,
} from "@langwatch/eventing/server";
import { memoryObjectStorage } from "@langwatch/process-stores";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";
import { beforeAll, describe, expect, it, vi } from "vitest";

import { monitorReportedEvent } from "../../__tests__/fixtures/stuck-reported-events.fixture.ts";
import { ownProofAuthorizer } from "../../__tests__/support/authorization-proofs.fixture.ts";
import { ErasedTraces } from "../../__tests__/support/erased-traces.fixture.ts";
import { startMigratedClickHouse } from "../../__tests__/support/monitor-performance.fixtures.ts";
import {
  EVALUATION_ID_INDEXES,
  EVALUATION_SECOND_ID_INDEXES,
} from "../../repositories/clickhouse/clickhouse.evaluation-id-indexes.database.ts";
import { ClickHouseEvaluationSession } from "../../repositories/clickhouse/clickhouse.evaluation-session.store.ts";
import { ClickHouseEvaluationRepository } from "../../repositories/clickhouse/evaluation.repository.ts";
import { MemoryEvaluationBacktestRowRepository } from "../../repositories/memory/memory.evaluation-backtest-run.repository.ts";
import { MemoryEvaluationAnalyticsFoldCacheRepository } from "../../repositories/memory/memory.evaluation.repositories.ts";
import { ObjectStorageEvaluationInputRepository } from "../../repositories/object-storage/object-storage.evaluation-input.repository.ts";
import { EvaluationErasedTraceService } from "../../services/evaluation-erased-trace.service.ts";
import { EvaluationRunProjectionService } from "../../services/evaluation-run-projection.service.ts";
import { EvaluationTraceErasureService } from "../../services/evaluation-trace-erasure.service.ts";
import { ExecuteEvaluationCommand } from "../evaluation-execution.intent.ts";
import { createEvaluationProcessingPipeline } from "../evaluation-processing-definition.pipeline.ts";
import {
  type EvaluationAnalyticsWrites,
  EvaluationProcessingStoresAdapter,
} from "../evaluation-processing-stores.pipeline.ts";
import { createLogEvaluationResultReport } from "../log-evaluation-result.subscriber.ts";
import { createTraceCustomEvaluationSync } from "../trace-custom-evaluation-sync.subscriber.ts";
import { resultLogRecord } from "./otel-evaluation-result.fixtures.ts";

const enabled = Boolean(
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL,
);

const ERASED = "e".repeat(32);
const KEPT = "c".repeat(32);
const RESULT = {
  "gen_ai.evaluation.name": "helpfulness",
  "gen_ai.evaluation.score.value": "0.5",
  "gen_ai.evaluation.explanation": "The caller asked about their invoice",
};

/** What evaluation holds when these traces have two evaluations each. */
const twoOf = (...traceIds: string[]) => ({
  runs: traceIds.flatMap((traceId) => [traceId, traceId]),
  index: traceIds,
  events: traceIds.flatMap((traceId) => [traceId, traceId]),
});

describe.skipIf(!enabled)("OpenTelemetry evaluations of an erased trace (real ClickHouse)", () => {
  let clickHouse: ClickHouseClient;

  beforeAll(async () => {
    clickHouse = await startMigratedClickHouse();
  }, 600_000);

  function evaluation() {
    const tenantId = `test-otel-evaluation-erasure-${randomUUID()}`;
    const routed = vendorQueryClient({
      vendor: clickHouse,
      indexes: [...EVALUATION_ID_INDEXES, ...EVALUATION_SECOND_ID_INDEXES],
    });
    const repository = ClickHouseEvaluationRepository.create({
      resolveClient: async (tenant) => new ClickHouseEvaluationSession(routed, tenant),
      resolveQueryClient: async () => routed,
    });
    const traces = new ErasedTraces();
    const erasedTraces = EvaluationErasedTraceService.create({ traces: traces.api });
    const erasure = EvaluationTraceErasureService.create({
      runs: repository,
      backtestRows: MemoryEvaluationBacktestRowRepository.create(),
      inputs: ObjectStorageEvaluationInputRepository.create({
        objectStorage: memoryObjectStorage(),
      }),
      record: async () => {},
      recordFailed: async () => {},
    });
    const stores = EvaluationProcessingStoresAdapter.create({
      runs: EvaluationRunProjectionService.create({
        repository,
        retention: { getPlatformDefaultRetentionDays: () => 49, findRetentionDays: async () => [] },
      }),
      analytics: createApiFixture<EvaluationAnalyticsWrites>({
        findEvaluationAnalytics: async () => null,
        upsertEvaluationAnalytics: async () => {},
        upsertEvaluationAnalyticsBatch: async () => {},
        appendEvaluationAnalyticsRollup: async () => {},
        appendEvaluationAnalyticsRollupBatch: async () => {},
      }),
      analyticsFoldCache: MemoryEvaluationAnalyticsFoldCacheRepository.create(),
      defaultRetentionDays: () => 49,
      tenantRetention: { resolve: async () => null },
      authorizeFoldRead: ownProofAuthorizer,
      erasedTraces,
      eraseTraces: (input) => erasure.eraseTraces(input),
    }).buildStores();

    const retention = createEventingRetentionConfiguration({ defaultRetentionDays: 49 });
    const runtime = new EventSourcing({
      eventStore: EventingClickHouseEventStore.create({
        repository: EventingClickHouseEventRepository.create({
          resolveClient: async () => ({
            query: ({ query, query_params, format }) =>
              clickHouse.query({ query, query_params, format }),
            insert: ({ table, values, format }) =>
              clickHouse.insert({ table, values: [...values], format }),
          }),
          retention,
          erasureClient: routed,
        }),
        retention,
      }),
    });
    const pipeline = runtime.register(
      createEvaluationProcessingPipeline({
        ...stores,
        executeEvaluationCommand: ExecuteEvaluationCommand.create({ execute: async () => [] }),
        erasedTraces,
      }),
    );

    const deps = {
      reportEvaluation: async (data: ReportEvaluationCommandData) => {
        await pipeline.commands.reportEvaluation.send(data);
      },
      deriveEvaluatorId: (name: string) => `customeval_${name}`,
    };
    const hearLog = createLogEvaluationResultReport(deps);
    const hearSpan = createTraceCustomEvaluationSync(deps);

    const tracesIn = async (query: string) => {
      const result = await clickHouse.query({
        query,
        query_params: { tenantId },
        format: "JSONEachRow",
      });
      return (await result.json<{ traceId: string }>()).map((row) => row.traceId);
    };

    return {
      deleteForever: () => traces.deleteForever({ projectId: tenantId, traceId: ERASED }),
      erase: () => erasure.eraseTraces({ tenantId, traceIds: [ERASED] }),
      /** One result of the trace as a log record, and one as an event of its span. */
      hear: async (traceId: string) => {
        const now = nowInstant().epochMilliseconds;
        await hearLog({
          tenantId,
          record: resultLogRecord({
            tenantId,
            recordId: randomUUID().replaceAll("-", "").repeat(2),
            wireTraceId: traceId,
            attributes: RESULT,
            acceptedAt: now,
          }),
        });
        await hearSpan({
          tenantId,
          traceId,
          occurredAt: now,
          span: {
            spanId: "b".repeat(16),
            events: [
              {
                name: "gen_ai.evaluation.result",
                timeUnixNano: `${now}000000`,
                attributes: Object.entries(RESULT).map(([key, stringValue]) => ({
                  key,
                  value: { stringValue },
                })),
              },
            ],
          },
        });
      },
      /** Stores the event of a result that passed the command's check before the deletion. */
      foldRecorded: async () => {
        const now = nowInstant().epochMilliseconds;
        const evaluationId = `eval_${randomUUID()}`;
        await pipeline.service.storeEvents(
          [
            {
              ...monitorReportedEvent,
              id: `event_${randomUUID()}`,
              tenantId: createTenantId(tenantId),
              aggregateId: evaluationId,
              idempotencyKey: `${tenantId}:${evaluationId}:reported`,
              createdAt: now,
              occurredAt: now,
              data: { ...monitorReportedEvent.data, evaluationId, traceId: ERASED },
            },
          ],
          { tenantId: createTenantId(tenantId) },
        );
      },
      /** The trace of every run, by-trace index entry and event evaluation holds. */
      held: async () => ({
        runs: await tracesIn(
          "SELECT TraceId AS traceId FROM evaluation_runs FINAL WHERE TenantId = {tenantId:String} ORDER BY traceId",
        ),
        index: await tracesIn(
          "SELECT DISTINCT TraceId AS traceId FROM evaluation_runs_by_trace_id_index WHERE TenantId = {tenantId:String} ORDER BY traceId",
        ),
        events: await tracesIn(
          "SELECT JSONExtractString(EventPayload, 'traceId') AS traceId FROM event_log FINAL WHERE TenantId = {tenantId:String} AND AggregateType = 'evaluation' ORDER BY traceId",
        ),
      }),
      close: () => runtime.close(),
    };
  }

  describe("given a trace with one result from a log record and one from a span event", () => {
    /** @scenario Erasing a trace removes the evaluations OpenTelemetry reported on it */
    it("removes both runs and both events, and keeps another trace's", async () => {
      const { hear, held, erase, close } = evaluation();
      await hear(ERASED);
      await hear(KEPT);
      await vi.waitFor(async () => expect(await held()).toEqual(twoOf(KEPT, ERASED)), 20_000);

      await erase();

      expect(await held()).toEqual(twoOf(KEPT));
      await close();
    }, 120_000);
  });

  describe("given a trace already deleted forever", () => {
    /** @scenario An evaluation that finishes after its trace was deleted stores nothing */
    it("stores neither result that arrives afterwards", async () => {
      const { hear, held, deleteForever, close } = evaluation();
      deleteForever();

      await hear(ERASED);
      await hear(KEPT);

      await vi.waitFor(async () => expect(await held()).toEqual(twoOf(KEPT)), 20_000);
      await close();
    }, 120_000);

    /** @scenario An evaluation still queued when its trace was deleted is erased as it is stored */
    it("erases a result recorded before the deletion and stored after it", async () => {
      const { hear, held, foldRecorded, deleteForever, close } = evaluation();
      await hear(KEPT);
      deleteForever();

      await foldRecorded();

      await vi.waitFor(async () => expect(await held()).toEqual(twoOf(KEPT)), 20_000);
      await close();
    }, 120_000);
  });
});
