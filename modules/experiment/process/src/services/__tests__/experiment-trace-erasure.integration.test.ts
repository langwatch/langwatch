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

import { startMigratedClickHouse } from "../../__tests__/support/migrated-clickhouse.fixture.ts";
import {
  evaluatorResultEventSchema,
  targetResultEventSchema,
  workflowEvaluationRequestedEventSchema,
} from "../../eventing/experiment-run-events.process.ts";
import { ExperimentRunProgressFoldProjection } from "../../eventing/experiment-run-progress.projection.ts";
import { ExperimentRunProgressStore } from "../../eventing/experiment-run-progress.store.ts";
import { ClickHouseExperimentRunRepository } from "../../repositories/clickhouse/clickhouse.experiment-run.repository.ts";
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

describe.skipIf(!clickHouseUrl)(
  "erasing a run recorded without an experiment (real ClickHouse)",
  () => {
    let clickHouse: ClickHouseClient;

    beforeAll(async () => {
      clickHouse = await startMigratedClickHouse();
    }, 600_000);

    afterAll(async () => {
      await clickHouse?.close();
    });

    /** The run pipeline, its folds and the erasure over ClickHouse; `refold` may fail first. */
    async function seeded({
      failingRefolds = 0,
      backdatedMs = 0,
    }: { failingRefolds?: number; backdatedMs?: number } = {}) {
      const tenantId = `test-experiment-run-erasure-${randomUUID()}`;
      const routed = vendorQueryClient({ vendor: clickHouse, indexes: [] });
      const client: EventingClickHouseClient = {
        query: ({ query, query_params, format }) =>
          clickHouse.query({ query, query_params, format }),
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
        .build();
      let refolds = 0;
      const runEvents = PipelineEventStore.create({
        pipeline: "experiment_run_processing",
        log: () => eventStore,
        refold: () => async (input) => {
          refolds += 1;
          if (refolds <= failingRefolds) throw new Error("the worker stopped before the refold");
          await runtime.refoldAggregates(input);
        },
      });
      runEvents.bindTo(definition);
      const pipeline = runtime.register(definition);
      // One at a time: the in-memory queue does not order one aggregate's jobs.
      for (const event of history(tenantId)) {
        const backdated = { ...event, occurredAt: event.occurredAt - backdatedMs };
        await pipeline.service.storeEvents([backdated], { tenantId: createTenantId(tenantId) });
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
  },
);
