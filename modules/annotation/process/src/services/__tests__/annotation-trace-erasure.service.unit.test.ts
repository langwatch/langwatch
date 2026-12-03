/**
 * Annotation's reaction to trace's marked chunk (ADR-217, ARCHITECTURE §9.1).
 * @see modules/trace/specs/trace-removal.feature
 */
import {
  ANNOTATION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  ANNOTATION_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/annotation-contract";
import {
  TRACE_ERASURE_CHUNK_ATTEMPTS,
  type TraceErasureTracesMarkedEventData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { recordingLifecycleSenders } from "../../eventing/__tests__/annotation-lifecycle.fixture.ts";
import { MemoryAnnotationQueueItemRepository } from "../../repositories/memory/memory.annotation-queue-item.repository.ts";
import { MemoryAnnotationQueueDatabase } from "../../repositories/memory/memory.annotation-queue.database.ts";
import { MemoryAnnotationRepository } from "../../repositories/memory/memory.annotation.repository.ts";
import { AnnotationFactsService } from "../annotation-facts.service.ts";
import { AnnotationTraceErasureService } from "../annotation-trace-erasure.service.ts";

const marked: TraceErasureTracesMarkedEventData = {
  requestId: "request-1",
  organizationId: "org-1",
  projectId: "project-1",
  requestedByUserId: "user-1",
  traceIds: ["trace-erased"],
  chunk: { index: 0, count: 1 },
};
const delivery = { marked, markedEventId: "event-1", deliveryAttempt: 1 };

type ErasedEvents = { tenantId: string; aggregateIds: readonly string[] };

/** Annotations the log names by project and trace; "a-deleted" has no row left. */
const loggedAnnotations = [
  { tenantId: "project-1", traceId: "trace-erased", annotationId: "a-deleted" },
  { tenantId: "project-1", traceId: "trace-erased", annotationId: "a-erased" },
  { tenantId: "project-1", traceId: "trace-kept", annotationId: "a-kept" },
  { tenantId: "project-2", traceId: "trace-erased", annotationId: "a-other-project" },
];

async function setup({
  eraseEvents = async () => undefined,
}: { eraseEvents?: (input: ErasedEvents) => Promise<void> } = {}) {
  const erasedEvents: ErasedEvents[] = [];
  const annotations = MemoryAnnotationRepository.create();
  const queueDatabase = MemoryAnnotationQueueDatabase.create();
  const queueItems = MemoryAnnotationQueueItemRepository.create({ memory: queueDatabase });
  const recording = recordingLifecycleSenders();
  const facts = AnnotationFactsService.create();
  facts.connect(recording.senders);
  const service = AnnotationTraceErasureService.create({
    annotations,
    queueItems,
    events: () => ({
      findAggregateIdsOfTraces: async ({ tenantId, traceIds }) =>
        loggedAnnotations
          .filter((logged) => logged.tenantId === tenantId && traceIds.includes(logged.traceId))
          .map((logged) => logged.annotationId),
      erase: async (input) => {
        await eraseEvents(input);
        erasedEvents.push({ tenantId: input.tenantId, aggregateIds: [...input.aggregateIds] });
      },
    }),
    record: (fact) => facts.traceRowsErased(fact),
    recordFailed: (fact) => facts.traceRowsEraseFailed(fact),
  });

  for (const [id, projectId, traceId] of [
    ["a-erased", "project-1", "trace-erased"],
    ["a-kept", "project-1", "trace-kept"],
    ["a-other-project", "project-2", "trace-erased"],
  ] as const) {
    await annotations.create({
      id,
      projectId,
      traceId,
      comment: "looks wrong",
      isThumbsUp: null,
      expectedOutput: null,
      scoreOptions: {},
    });
  }
  for (const projectId of ["project-1", "project-2"]) {
    await queueItems.createQueueItems({
      projectId,
      traceIds: ["trace-erased", "trace-kept"],
      queueIds: [],
      userIds: ["reviewer"],
      createdByUserId: "reviewer",
    });
  }

  const left = async () => ({
    annotations: [
      ...(await annotations.findAll({ projectId: "project-1", anchor: "all" })),
      ...(await annotations.findAll({ projectId: "project-2", anchor: "all" })),
    ]
      .map((annotation) => annotation.id)
      .toSorted(),
    queueItems: queueDatabase
      .items()
      .map((item) => `${item.projectId}/${item.traceId}`)
      .toSorted(),
  });
  const factsOf = (type: string) => recording.events().filter((event) => event.type === type);
  return { service, left, factsOf, erasedEvents };
}

function failingService() {
  const recording = recordingLifecycleSenders();
  const facts = AnnotationFactsService.create();
  facts.connect(recording.senders);
  const service = AnnotationTraceErasureService.create({
    annotations: {
      eraseTraces: async () => {
        throw new Error("Postgres refused the delete");
      },
    },
    events: () => ({
      findAggregateIdsOfTraces: async () => ["a-erased"],
      erase: async () => undefined,
    }),
    queueItems: { eraseTraces: async () => 0 },
    record: (fact) => facts.traceRowsErased(fact),
    recordFailed: (fact) => facts.traceRowsEraseFailed(fact),
  });
  return { service, events: () => recording.events() };
}

describe("AnnotationTraceErasureService", () => {
  describe("when trace marks a chunk of a project's traces", () => {
    /** @scenario The erasure job erases the traces' annotations, pins, sent alerts and voice sessions */
    it("erases that project's annotations and queue items of those traces, then records the chunk", async () => {
      const { service, left, factsOf, erasedEvents } = await setup();

      await service.eraseMarkedTraces(delivery);

      expect(erasedEvents).toEqual([
        { tenantId: "project-1", aggregateIds: ["a-deleted", "a-erased"] },
      ]);
      expect(await left()).toEqual({
        annotations: ["a-kept", "a-other-project"],
        queueItems: ["project-1/trace-kept", "project-2/trace-erased", "project-2/trace-kept"],
      });
      const erased = factsOf(ANNOTATION_TRACE_ROWS_ERASED_EVENT_TYPE);
      expect(erased).toHaveLength(1);
      expect(erased[0]).toMatchObject({
        aggregateType: "annotation",
        aggregateId: "request-1",
        data: {
          requestId: "request-1",
          organizationId: "org-1",
          projectId: "project-1",
          chunkIndex: 0,
          erasedTraceCount: 1,
        },
      });
    });

    it("changes nothing and appends no second fact when the chunk is delivered again", async () => {
      const { service, left, factsOf } = await setup();
      await service.eraseMarkedTraces(delivery);
      const before = await left();

      await service.eraseMarkedTraces(delivery);

      expect(await left()).toEqual(before);
      expect(factsOf(ANNOTATION_TRACE_ROWS_ERASED_EVENT_TYPE)).toHaveLength(1);
    });
  });

  describe("when the annotations' events cannot be erased yet", () => {
    /** @scenario The erasure job erases the traces' annotations, pins, sent alerts and voice sessions */
    it("throws for a retry and keeps the rows, so the retry still finds the events to erase", async () => {
      const { service, left, factsOf } = await setup({
        eraseEvents: async () => {
          throw new Error("ClickHouse refused the delete");
        },
      });
      const before = await left();

      await expect(service.eraseMarkedTraces(delivery)).rejects.toThrow(
        "ClickHouse refused the delete",
      );

      expect(await left()).toEqual(before);
      expect(factsOf(ANNOTATION_TRACE_ROWS_ERASED_EVENT_TYPE)).toEqual([]);
    });
  });

  describe("when a retry marks the chunk only for other owners", () => {
    it("erases nothing and records nothing", async () => {
      const { service, left, factsOf } = await setup();
      const before = await left();

      await service.eraseMarkedTraces({
        ...delivery,
        marked: { ...marked, owners: ["evaluation"] },
      });

      expect(await left()).toEqual(before);
      expect(factsOf(ANNOTATION_TRACE_ROWS_ERASED_EVENT_TYPE)).toEqual([]);
    });
  });

  describe("when a delete fails before the last attempt", () => {
    it("throws for a retry and records nothing", async () => {
      const { service, events } = failingService();

      await expect(service.eraseMarkedTraces(delivery)).rejects.toThrow(
        "Postgres refused the delete",
      );
      expect(events()).toEqual([]);
    });
  });

  describe("when a delete fails on the last attempt", () => {
    it("records the chunk failed with the reason instead of throwing", async () => {
      const { service, events } = failingService();

      await service.eraseMarkedTraces({
        ...delivery,
        deliveryAttempt: TRACE_ERASURE_CHUNK_ATTEMPTS,
      });

      expect(events()).toHaveLength(1);
      expect(events()[0]).toMatchObject({
        type: ANNOTATION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
        data: {
          requestId: "request-1",
          organizationId: "org-1",
          projectId: "project-1",
          chunkIndex: 0,
          traceIds: ["trace-erased"],
          markedEventId: "event-1",
          reason: "Postgres refused the delete",
        },
      });
    });
  });
});
