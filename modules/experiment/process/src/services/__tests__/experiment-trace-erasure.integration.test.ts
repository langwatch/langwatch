/**
 * @vitest-environment node
 * @see modules/trace/specs/trace-removal.feature
 * A GDPR erasure of a run recorded without an experiment (ADR-217 §12) over the migrated
 * ClickHouse: it stores no result rows, so the erasure finds the run in the event log itself.
 */
import { randomUUID } from "node:crypto";

import type { ClickHouseClient } from "@clickhouse/client";
import { vendorQueryClient } from "@langwatch/clickhouse-client/testing";
import {
  createTenantId,
  defineAggregate,
  definePipeline,
  EventSourcing,
  PipelineEventStore,
} from "@langwatch/eventing";
import {
  createEventingRetentionConfiguration,
  type EventingClickHouseClient,
  EventingClickHouseEventRepository,
  EventingClickHouseEventStore,
} from "@langwatch/eventing/server";
import { nowInstant } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import { startOwnClickHouse } from "../../__tests__/migrated-clickhouse.harness.ts";
import {
  evaluatorResultEventSchema,
  targetResultEventSchema,
  workflowEvaluationRequestedEventSchema,
} from "../../eventing/experiment-run-events.process.ts";
import { ExperimentRunProgressFoldProjection } from "../../eventing/experiment-run-progress.projection.ts";
import { ExperimentRunProgressStore } from "../../eventing/experiment-run-progress.store.ts";
import { ExperimentRunStateFoldProjection } from "../../eventing/experiment-run-state.projection.ts";
import { ExperimentRunStateStore } from "../../eventing/experiment-run-state.store.ts";
import { ClickhouseExperimentClickHouseRepository } from "../../repositories/clickhouse/clickhouse.experiment-clickhouse.repository.ts";
import {
  EXPERIMENT_ID_INDEXES,
  EXPERIMENT_SECOND_ID_INDEXES,
} from "../../repositories/clickhouse/clickhouse.experiment-id-indexes.database.ts";
import { ClickHouseExperimentRunStateRepository } from "../../repositories/clickhouse/clickhouse.experiment-run-state.repository.ts";
import { ClickHouseExperimentRunRepository } from "../../repositories/clickhouse/clickhouse.experiment-run.repository.ts";
import { ClickHouseExperimentSession } from "../../repositories/clickhouse/clickhouse.experiment-session.store.ts";
import { MemoryExperimentResultFeedbackRepository } from "../../repositories/memory/memory.experiment-result-feedback.repository.ts";
import { MemoryExperimentRunFoldRepository } from "../../repositories/memory/memory.experiment-run-fold.repository.ts";
import { MemoryExperimentWorkflowVersionRepository } from "../../repositories/memory/memory.experiment.repositories.ts";
import { EXPERIMENT_RUN_EVENT_TYPES } from "../../rules/experiment-run-event-types.rules.ts";
import { ExperimentTraceErasureService } from "../experiment-trace-erasure.service.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

const runEventSchema = z.union([
  workflowEvaluationRequestedEventSchema,
  targetResultEventSchema,
  evaluatorResultEventSchema,
]);
const startedAt = nowInstant().epochMilliseconds - 60_000;
const SECRET = "the erased answer";
const KEPT = "the kept answer";

function runEvent({
  tenantId,
  id,
  type,
  at,
  data,
}: {
  tenantId: string;
  id: string;
  type: string;
  at: number;
  data: object;
}) {
  return runEventSchema.parse({
    id: `${tenantId}:${id}`,
    // A run without an experiment is keyed by its run id alone.
    aggregateId: "run",
    aggregateType: "experiment_run",
    tenantId: createTenantId(tenantId),
    type,
    version: "2026-12-02",
    createdAt: startedAt + at,
    occurredAt: startedAt + at,
    data: { runId: "run", experimentId: "", ...data },
  });
}

/** One dataset row's result, naming its trace, and the verdict on it, naming only the cell. */
const rowEvents = ({
  tenantId,
  index,
  output,
}: {
  tenantId: string;
  index: number;
  output: string;
}) => [
  runEvent({
    tenantId,
    id: `result-${index}`,
    type: EXPERIMENT_RUN_EVENT_TYPES.TARGET_RESULT,
    at: 10 + index,
    data: {
      index,
      targetId: "target",
      entry: {},
      predicted: { output },
      traceId: `trace-${index}`,
    },
  }),
  runEvent({
    tenantId,
    id: `verdict-${index}`,
    type: EXPERIMENT_RUN_EVENT_TYPES.EVALUATOR_RESULT,
    at: 20 + index,
    data: {
      index,
      targetId: "target",
      evaluatorId: "judge",
      status: "processed",
      score: 1,
      inputs: { output },
    },
  }),
];

const history = (tenantId: string) => [
  runEvent({
    tenantId,
    id: "requested",
    type: EXPERIMENT_RUN_EVENT_TYPES.WORKFLOW_EVALUATION_REQUESTED,
    at: 0,
    data: {
      experimentSlug: "",
      projectSlug: "project",
      workflowId: "workflow",
      workflowVersionId: "version",
      total: 2,
    },
  }),
  ...rowEvents({ tenantId, index: 0, output: KEPT }),
  ...rowEvents({ tenantId, index: 1, output: SECRET }),
];

describe.skipIf(!clickHouseUrl)("erasing an experiment run's results (real ClickHouse)", () => {
  let clickHouse: ClickHouseClient;

  beforeAll(async () => {
    clickHouse = await startOwnClickHouse({ suite: "experiment-trace-erasure" });
  }, 600_000);

  afterAll(async () => {
    await clickHouse?.close();
  });

  /** The run pipeline, its folds and the erasure over ClickHouse; `refold` may fail first. */
  async function seeded({
    failingRefolds = 0,
    backdatedMs = 0,
    mutationWaitMs = 10_000,
    experimentId = "",
  }: {
    failingRefolds?: number;
    backdatedMs?: number;
    mutationWaitMs?: number;
    /** A run of an experiment is keyed by both ids and stores a row in experiment_runs. */
    experimentId?: string;
  } = {}) {
    const tenantId = `test-experiment-run-erasure-${randomUUID()}`;
    const routed = vendorQueryClient({
      vendor: clickHouse,
      indexes: [...EXPERIMENT_ID_INDEXES, ...EXPERIMENT_SECOND_ID_INDEXES],
      mutationWaitMs,
    });
    const client: EventingClickHouseClient = {
      query: ({ query, query_params, format }) => clickHouse.query({ query, query_params, format }),
      insert: ({ table, values, format }) =>
        clickHouse.insert({ table, values: [...values], format }),
    };
    const retention = createEventingRetentionConfiguration({ defaultRetentionDays: 49 });
    const eventStore = EventingClickHouseEventStore.create({
      repository: EventingClickHouseEventRepository.create({
        resolveClient: async () => client,
        retention,
        erasureClient: routed,
      }),
      retention,
    });
    const runtime = new EventSourcing({ eventStore });
    const progress = MemoryExperimentRunFoldRepository.create();
    const definition = definePipeline({
      name: "experiment_run_processing",
      aggregate: defineAggregate({ type: "experiment_run" }),
    })
      .withEvents([
        workflowEvaluationRequestedEventSchema,
        targetResultEventSchema,
        evaluatorResultEventSchema,
      ])
      .withClickHouseFoldProjection(
        ExperimentRunProgressFoldProjection.create({
          store: ExperimentRunProgressStore.create({ repository: progress }),
        }),
      )
      .withClickHouseFoldProjection(
        ExperimentRunStateFoldProjection.create({
          store: ExperimentRunStateStore.create({
            repository: ClickHouseExperimentRunStateRepository.create({
              clickhouse: ClickhouseExperimentClickHouseRepository.create(
                ClickHouseExperimentSession.resolverOver(routed),
              ),
              defaultRetentionDays: () => 49,
              erasureClient: routed,
            }),
          }),
        }),
      )
      .build();
    let refolds = 0;
    const runEvents = PipelineEventStore.create({
      pipeline: "experiment_run_processing",
      log: () => eventStore,
      refold: () => async (input) => {
        refolds += 1;
        if (refolds <= failingRefolds) throw new Error("the worker stopped before the refold");
        await runtime.refoldAggregates(input).catch((error: unknown) => {
          // The refold is a queued job of its own: its caller only learns it did not end in time.
          throw new Error("the refold stopped draining", { cause: String(error) });
        });
      },
    });
    runEvents.bindTo(definition);
    const pipeline = runtime.register(definition);
    // One at a time: the in-memory queue does not order one aggregate's jobs.
    for (const event of history(tenantId)) {
      const stored = {
        ...event,
        occurredAt: event.occurredAt - backdatedMs,
        ...(experimentId !== "" && {
          aggregateId: `${experimentId}:run`,
          data: { ...event.data, experimentId },
        }),
      };
      await pipeline.service.storeEvents([stored as typeof event], {
        tenantId: createTenantId(tenantId),
      });
    }

    const service = ExperimentTraceErasureService.create({
      rows: ClickHouseExperimentRunRepository.create({
        workflowVersions: MemoryExperimentWorkflowVersionRepository.create(),
        resolveClient: async () => null,
        tupleParam: (values) => ClickHouseExperimentRunRepository.tupleParam(values),
        telemetry: ClickHouseExperimentRunRepository.loggedTelemetry(),
        erasureClient: routed,
      }),
      feedback: MemoryExperimentResultFeedbackRepository.create(),
      retention: { resolve: () => Promise.resolve(null) },
    });
    const erased: unknown[] = [];
    const sender = {
      send: async (payload: unknown) => {
        erased.push(payload);
      },
      sendBatch: async () => {},
      close: async () => {},
      waitUntilReady: async () => {},
    };
    service.connect({ recordTraceRowsErased: sender, recordTraceRowsEraseFailed: sender });
    service.bindRunEvents(runEvents);
    const erasureEvents = PipelineEventStore.create({
      pipeline: "experiment_trace_erasure",
      log: () => eventStore,
    });
    erasureEvents.bindTo(service.pipeline);
    service.bindErasureEvents(erasureEvents);

    return {
      tenantId,
      erased,
      erase: ({
        deliveryAttempt = 1,
        tracesFromMs,
      }: { deliveryAttempt?: number; tracesFromMs?: number } = {}) =>
        service.eraseMarkedTraces({
          marked: {
            requestId: `request-${tenantId}`,
            organizationId: "org-1",
            projectId: tenantId,
            requestedByUserId: "user-1",
            traceIds: ["trace-1"],
            chunk: { index: 0, count: 1 },
            tracesFromMs,
          },
          markedEventId: "event-1",
          deliveryAttempt,
        }),
      progressText: async () => JSON.stringify(await progress.readRunProgress({ runId: "run" })),
      close: () => runtime.close(),
    };
  }

  async function payloadsOf({ tenantId }: { tenantId: string }) {
    const result = await clickHouse.query({
      query:
        "SELECT EventId AS id, EventPayload AS payload FROM event_log FINAL " +
        "WHERE TenantId = {tenantId:String} AND AggregateType = 'experiment_run' ORDER BY EventTimestamp",
      query_params: { tenantId },
      format: "JSONEachRow",
    });
    return result.json<{ id: string; payload: string }>();
  }

  async function eventsHolding({ tenantId, text }: { tenantId: string; text: string }) {
    const result = await clickHouse.query({
      query:
        "SELECT toString(count()) AS total FROM event_log " +
        "WHERE TenantId = {tenantId:String} AND position(EventPayload, {text:String}) > 0",
      query_params: { tenantId, text },
      format: "JSONEachRow",
    });
    const [row] = await result.json<{ total: string }>();
    return Number(row?.total ?? 0);
  }

  /** How many results the run's stored rows count, one entry per row. */
  async function countedResults({ tenantId }: { tenantId: string }) {
    const result = await clickHouse.query({
      query:
        "SELECT toUInt32(CompletedCount) AS completed FROM experiment_runs " +
        "WHERE TenantId = {tenantId:String} ORDER BY UpdatedAt",
      query_params: { tenantId },
      format: "JSONEachRow",
    });
    return (await result.json<{ completed: number }>()).map(({ completed }) => completed);
  }

  async function runRowDeletes({ tenantId }: { tenantId: string }) {
    const result = await clickHouse.query({
      query:
        "SELECT toUInt32(count()) AS sent FROM system.mutations WHERE database = " +
        "currentDatabase() AND table = 'experiment_runs' " +
        "AND position(command, {tenantId:String}) > 0",
      query_params: { tenantId },
      format: "JSONEachRow",
    });
    return (await result.json<{ sent: number }>())[0]?.sent;
  }

  const keptIds = (tenantId: string) =>
    ["requested", "result-0", "verdict-0"].map((id) => `${tenantId}:${id}`);

  describe("when one of its traces is deleted forever", () => {
    /** @scenario The erasure job erases the results of a run recorded without an experiment */
    it("leaves no event holding the trace's content, and keeps the run's other results", async () => {
      const run = await seeded();
      const other = await seeded();
      expect(await eventsHolding({ tenantId: run.tenantId, text: SECRET })).toBe(2);
      expect(await run.progressText()).toContain(SECRET);

      await run.erase();

      expect(await eventsHolding({ tenantId: run.tenantId, text: SECRET })).toBe(0);
      const left = await payloadsOf({ tenantId: run.tenantId });
      expect(left.map((event) => event.id)).toEqual(keptIds(run.tenantId));
      expect(await run.progressText()).not.toContain(SECRET);
      expect(await run.progressText()).toContain(KEPT);
      expect(run.erased).toHaveLength(1);
      expect(await eventsHolding({ tenantId: other.tenantId, text: SECRET })).toBe(2);
      await Promise.all([run.close(), other.close()]);
    });
  });

  describe("when the caller dated its results a month before the trace", () => {
    /** @scenario The erasure job erases the results of a run recorded without an experiment */
    it("still finds the run, because the floor is on the time we received them", async () => {
      const day = 24 * 60 * 60 * 1000;
      const run = await seeded({ backdatedMs: 30 * day });

      await run.erase({ tracesFromMs: startedAt - 7 * day });

      expect(await eventsHolding({ tenantId: run.tenantId, text: SECRET })).toBe(0);
      expect(await run.progressText()).not.toContain(SECRET);
      await run.close();
    });
  });

  describe("when ClickHouse is slow to delete the run's old row", () => {
    /** @scenario "A run whose old row takes long to delete is deleted and rebuilt once" */
    it("waits on every attempt, sends one delete and keeps the rebuilt row", async () => {
      const run = await seeded({ mutationWaitMs: 1_000, experimentId: "experiment-1" });
      expect((await countedResults(run)).at(-1)).toBe(2);
      const attempt = () => run.erase({ deliveryAttempt: 1_000 });
      await clickHouse.command({ query: "SYSTEM STOP MERGES experiment_runs" });
      try {
        const waits = { waiting: true, retryAfterMs: expect.any(Number) };
        // The run's events are deleted before its row, and may take several attempts themselves.
        for (let asks = 0; asks < 60 && (await runRowDeletes(run)) === 0; asks += 1) {
          await expect(attempt()).rejects.toMatchObject(waits);
        }
        expect(await runRowDeletes(run)).toBe(1);
        for (let asks = 0; asks < 2; asks += 1) {
          await expect(attempt()).rejects.toMatchObject({
            ...waits,
            message: "ClickHouse still runs a mutation on experiment_runs",
          });
        }
        expect(await runRowDeletes(run)).toBe(1);
      } finally {
        await clickHouse.command({ query: "SYSTEM START MERGES experiment_runs" });
      }

      await expect
        .poll(() => attempt().then(() => "done", String), { timeout: 60_000 })
        .toBe("done");

      expect(run.erased).toHaveLength(1);
      expect(await runRowDeletes(run)).toBe(1);
      expect(await countedResults(run)).toEqual([1]);
      expect(await eventsHolding({ tenantId: run.tenantId, text: SECRET })).toBe(0);
      await run.close();
    }, 180_000);
  });

  describe("when the first attempt stops between the erase and the rebuild", () => {
    /** @scenario A retry still rebuilds a run whose events naming the traces are already erased */
    it("finds the run again on the retry and rebuilds it", async () => {
      const run = await seeded({ failingRefolds: 1 });

      await expect(run.erase()).rejects.toThrow("the worker stopped before the refold");
      expect(await eventsHolding({ tenantId: run.tenantId, text: SECRET })).toBe(0);
      expect(await run.progressText()).toContain(SECRET);

      await run.erase({ deliveryAttempt: 2 });

      expect(await run.progressText()).not.toContain(SECRET);
      expect(await run.progressText()).toContain(KEPT);
      const left = await payloadsOf({ tenantId: run.tenantId });
      expect(left.map((event) => event.id)).toEqual(keptIds(run.tenantId));
      expect(run.erased).toHaveLength(1);
      await run.close();
    });
  });
});
