/**
 * @vitest-environment node
 * Spec: specs/trace/trace-evaluation-analytics.feature
 */
import { EVALUATION_REPORTED_EVENT_TYPE } from "@langwatch/evaluation-contract";
import {
  type Event,
  EventSourcing,
  type EventSourcedQueueDefinition,
  type EventSubscriberDefinition,
} from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { TRACE_CORRELATION_COALESCE_MAX_BATCH } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { TraceCanonicalisationService } from "../../features/derivation/services/trace-canonicalisation.service.ts";
import { evaluationOutcomeGroupOf } from "../../rules/trace-evaluation-outcome-group.rules.ts";
import type { TraceEvaluationOutcomeService } from "../../services/trace-evaluation-outcome.service.ts";
import type { EventingRecordSpanAdapter } from "../record-span.commands.ts";
import {
  EventingTracePipelineAdapter,
  type EventingTracePipelineAdapterOptions,
} from "../trace-processing-projections.pipeline.ts";

type Options = EventingTracePipelineAdapterOptions;
type ReportedBatch = Parameters<TraceEvaluationOutcomeService["recordReportedBatch"]>[0];

function compose() {
  const batches: ReportedBatch[] = [];
  const definition = EventingTracePipelineAdapter.create({
    spanStore: createApiFixture<Options["spanStore"]>(),
    summaryStore: createApiFixture<Options["summaryStore"]>(),
    derivedStore: createApiFixture<Options["derivedStore"]>(),
    rollupStore: createApiFixture<Options["rollupStore"]>(),
    spanAnalyticsStore: createApiFixture<Options["spanAnalyticsStore"]>(),
    canonicalisation: TraceCanonicalisationService.create(),
    ioExtraction: createApiFixture<Options["ioExtraction"]>(),
    mediaReferences: createApiFixture<Options["mediaReferences"]>(),
    modelCosts: createApiFixture<Options["modelCosts"]>(),
    spanNormalization: createApiFixture<Options["spanNormalization"]>(),
    prepareEventForProjection: (event) => event,
    recordSpanCommand: createApiFixture<EventingRecordSpanAdapter>(),
    evaluationOutcomes: createApiFixture<NonNullable<Options["evaluationOutcomes"]>>({
      recordReportedBatch: async (items) => void batches.push(items),
    }),
  })
    .build()
    .build();
  const subscribers: EventSubscriberDefinition<Event>[] = [];
  const registry = createApiFixture<
    Parameters<NonNullable<typeof definition.globalProjections>[number]["register"]>[0]
  >({
    registerEventSubscriber: (subscriber) => void subscribers.push(subscriber),
  });
  for (const projection of definition.globalProjections ?? []) {
    if (projection.name === "trace_processing.evaluationReportedOutcome") {
      projection.register(registry, createApiFixture());
    }
  }
  const [reportedLane] = subscribers;
  if (!reportedLane) throw new Error("the pipeline registered no reported outcome lane");
  return { definition, reportedLane, batches };
}

function reported({
  tenantId,
  evaluationId,
  traceId,
  origin,
}: {
  tenantId: string;
  evaluationId: string;
  traceId: string | null;
  origin?: "online" | "backfill" | "audit";
}): Event {
  return {
    id: `event-${evaluationId}`,
    aggregateId: evaluationId,
    aggregateType: "evaluation",
    tenantId,
    createdAt: 1,
    occurredAt: 1,
    type: EVALUATION_REPORTED_EVENT_TYPE,
    version: "2026-10-01",
    data: {
      evaluationId,
      evaluatorId: "evaluator-1",
      evaluatorType: "langevals/exact_match",
      evaluatorName: "Exact match",
      traceId,
      isGuardrail: false,
      status: "processed",
      passed: true,
      label: null,
      ...(origin ? { origin } : {}),
    },
  } as Event;
}

describe("the trace pipeline's evaluation outcome lanes", () => {
  /** @scenario "Reported outcomes queue per tenant and trace" */
  it("groups reported outcomes per tenant and trace, and one naming no trace by its evaluation", () => {
    const { reportedLane } = compose();
    const groupOf = (event: Event) => reportedLane.options?.groupKeyFn?.(event);

    const first = groupOf(reported({ tenantId: "t1", evaluationId: "e1", traceId: "trace-a" }));
    expect(groupOf(reported({ tenantId: "t1", evaluationId: "e2", traceId: "trace-a" }))).toBe(
      first,
    );
    expect(groupOf(reported({ tenantId: "t1", evaluationId: "e3", traceId: "trace-b" }))).not.toBe(
      first,
    );
    expect(groupOf(reported({ tenantId: "t2", evaluationId: "e4", traceId: "trace-a" }))).not.toBe(
      first,
    );
    expect(groupOf(reported({ tenantId: "t1", evaluationId: "e5", traceId: null }))).toBe(
      evaluationOutcomeGroupOf({ tenantId: "t1", aggregateId: "e5", data: {} }),
    );
  });

  /** @scenario "Reported outcomes queue per tenant and trace" */
  it("coalesces the reported lane and the outcome command up to the trace correlation batch", () => {
    const { definition, reportedLane } = compose();
    const command = definition.commands.find(
      ({ definition: { name } }) => name === "recordEvaluationOutcome",
    );

    expect(reportedLane.options?.coalesceMaxBatch).toBe(TRACE_CORRELATION_COALESCE_MAX_BATCH);
    expect(command?.definition.options?.coalesceMaxBatch).toBe(
      TRACE_CORRELATION_COALESCE_MAX_BATCH,
    );
  });

  /** @scenario "A trace's backed-up evaluation outcomes are recorded in one send" */
  it("hands a coalesced batch to the outcome service in one call, in queue order", async () => {
    const { reportedLane, batches } = compose();
    const events = [
      reported({ tenantId: "t1", evaluationId: "e1", traceId: "trace-a" }),
      reported({ tenantId: "t1", evaluationId: "e2", traceId: "trace-a" }),
    ];

    await reportedLane.handleBatch?.(
      events,
      events.map(() => ({ tenantId: "t1", aggregateId: "trace-a" })),
    );

    expect(batches).toHaveLength(1);
    expect(batches[0]?.map(({ data, context }) => [data.evaluationId, context.eventId])).toEqual([
      ["e1", "event-e1"],
      ["e2", "event-e2"],
    ]);
  });

  /** @scenario "An audit result leaves the trace's evaluation outcomes alone" */
  it("leaves an audit out of the batch and keeps the online and backfill results", async () => {
    const { reportedLane, batches } = compose();
    const ofTrace = { tenantId: "t1", traceId: "trace-a" };
    const events = [
      reported({ ...ofTrace, evaluationId: "e1", origin: "online" }),
      reported({ ...ofTrace, evaluationId: "e2", origin: "audit" }),
      reported({ ...ofTrace, evaluationId: "e3", origin: "backfill" }),
    ];

    await reportedLane.handleBatch?.(
      events,
      events.map(() => ({ tenantId: "t1", aggregateId: "trace-a" })),
    );

    expect(batches.flat().map(({ data }) => data.evaluationId)).toEqual(["e1", "e3"]);
  });
});

describe("given the trace pipeline is registered", () => {
  describe("when the queue asks which groups are limited", () => {
    /** @scenario "The trace pipeline limits what it records of an evaluation" */
    it("names the groups of an evaluation's outcome, going first, and no span's group", async () => {
      const queues: EventSourcedQueueDefinition<Record<string, unknown>>[] = [];
      const eventing = new EventSourcing({
        eventStore: EventStoreMemory.createForTesting(),
        queueFactory: (queue) => {
          queues.push(queue as never);
          return {
            send: async () => undefined,
            sendBatch: async () => undefined,
            waitUntilReady: async () => undefined,
            close: async () => undefined,
          };
        },
      });
      eventing.register(compose().definition);
      eventing.startConsumers();

      const limited = queues.flatMap((queue) => queue.limitedGroups?.() ?? []);

      expect(limited).toHaveLength(3);
      expect(limited).toEqual(
        expect.arrayContaining([
          { prefix: "command/recordEvaluationOutcome/trace:", goesFirst: true },
          { prefix: "subscriber/trace_processing.evaluationCompletedOutcome/", goesFirst: true },
          { prefix: "subscriber/trace_processing.evaluationReportedOutcome/", goesFirst: true },
        ]),
      );
      await eventing.close();
    });
  });
});
