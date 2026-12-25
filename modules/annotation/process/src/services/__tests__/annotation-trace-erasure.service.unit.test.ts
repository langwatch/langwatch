/**
 * Annotation's reaction to trace's marked chunk (ADR-217, ARCHITECTURE §9.1), over its memory
 * rows, its own lifecycle pipeline and an in-memory event log.
 * @see modules/trace/specs/trace-removal.feature
 */
import {
  ANNOTATION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  ANNOTATION_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/annotation-contract";
import { MemoryEventing, peerSubscriberOf } from "@langwatch/eventing/testing";
import {
  TRACE_ERASURE_CHUNK_ATTEMPTS,
  TRACE_ERASURE_OWNER_DELAY_MS,
  type TraceErasureTracesMarkedEventData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { buildAnnotationLifecyclePipeline } from "../../eventing/annotation-lifecycle.pipeline.ts";
import type { EraseTracesInput } from "../../repositories/annotation.repository.ts";
import { MemoryAnnotationQueueItemRepository } from "../../repositories/memory/memory.annotation-queue-item.repository.ts";
import { MemoryAnnotationQueueDatabase } from "../../repositories/memory/memory.annotation-queue.database.ts";
import { MemoryAnnotationRepository } from "../../repositories/memory/memory.annotation.repository.ts";
import { AnnotationFactsService } from "../annotation-facts.service.ts";
import { AnnotationTraceErasureService } from "../annotation-trace-erasure.service.ts";
import { AnnotationService } from "../annotation.service.ts";

const marked: TraceErasureTracesMarkedEventData = {
  requestId: "request-1",
  organizationId: "org-1",
  projectId: "project-1",
  requestedByUserId: "user-1",
  traceIds: ["trace-erased"],
  chunk: { index: 0, count: 1 },
};
const delivery = { marked, markedEventId: "event-1", deliveryAttempt: 1 };

/** "a-deleted" was deleted by its author before the erasure: only its events are left. */
const ANNOTATIONS = [
  { projectId: "project-1", id: "a-deleted", traceId: "trace-erased" },
  { projectId: "project-1", id: "a-erased", traceId: "trace-erased" },
  { projectId: "project-1", id: "a-kept", traceId: "trace-kept" },
  { projectId: "project-2", id: "a-other-project", traceId: "trace-erased" },
] as const;

const ALL = {
  events: ["a-deleted", "a-deleted", "a-erased", "a-kept", "a-other-project"],
  annotations: ["a-erased", "a-kept", "a-other-project"],
  queueItems: [
    "project-1/trace-erased",
    "project-1/trace-kept",
    "project-2/trace-erased",
    "project-2/trace-kept",
  ],
};
const LEFT_AFTER_ERASURE = {
  events: ["a-kept", "a-other-project"],
  annotations: ["a-kept", "a-other-project"],
  queueItems: ["project-1/trace-kept", "project-2/trace-erased", "project-2/trace-kept"],
};

/** The annotations while they refuse deletes, as an unreachable Postgres does. */
class FailingAnnotations extends MemoryAnnotationRepository {
  refuses = true;

  static override create(): FailingAnnotations {
    return new FailingAnnotations();
  }

  override async eraseTraces(input: EraseTracesInput) {
    if (this.refuses) throw new Error("Postgres refused the delete");
    return super.eraseTraces(input);
  }
}

/** The annotations written through their service, and the erasure over the same rows and log. */
async function annotated({
  annotations = MemoryAnnotationRepository.create(),
}: { annotations?: MemoryAnnotationRepository } = {}) {
  const eventing = MemoryEventing.create();
  const queueDatabase = MemoryAnnotationQueueDatabase.create();
  const queueItems = MemoryAnnotationQueueItemRepository.create({ memory: queueDatabase });
  const deleted = new Set<string>();
  const lifecycle = buildAnnotationLifecyclePipeline({
    erasedTraces: {
      findErasedTraceIds: async ({ projectId, traceIds }) =>
        projectId === "project-1" ? traceIds.filter((traceId) => deleted.has(traceId)) : [],
    },
  });
  const recorder = AnnotationFactsService.create();
  recorder.connect(eventing.runtime.register(lifecycle).commands);

  const authored = AnnotationService.create({ repository: annotations, facts: recorder });
  for (const annotation of ANNOTATIONS) {
    await authored.create({
      ...annotation,
      comment: "looks wrong",
      isThumbsUp: null,
      expectedOutput: null,
      scoreOptions: {},
    });
  }
  await authored.delete({ projectId: "project-1", id: "a-deleted" });
  for (const projectId of ["project-1", "project-2"]) {
    await queueItems.createQueueItems({
      projectId,
      traceIds: ["trace-erased", "trace-kept"],
      queueIds: [],
      userIds: ["reviewer"],
      createdByUserId: "reviewer",
    });
  }

  const lifecycleEvents = eventing.ownEventStore(lifecycle.metadata);
  const service = AnnotationTraceErasureService.create({
    annotations,
    queueItems,
    events: () => lifecycleEvents,
    record: (fact) => recorder.traceRowsErased(fact),
    recordFailed: (fact) => recorder.traceRowsEraseFailed(fact),
  });

  const left = async () => {
    const streams = await Promise.all(
      ANNOTATIONS.map(({ projectId, id }) =>
        eventing.eventsOf({
          tenantId: projectId,
          aggregateType: lifecycle.metadata.aggregateType,
          aggregateId: id,
        }),
      ),
    );
    const rows = await Promise.all(
      ["project-1", "project-2"].map((projectId) =>
        annotations.findAll({ projectId, anchor: "all" }),
      ),
    );
    return {
      events: streams.flat().map((event) => event.aggregateId),
      annotations: rows.flat().map((annotation) => annotation.id),
      queueItems: queueDatabase
        .items()
        .map((item) => `${item.projectId}/${item.traceId}`)
        .toSorted(),
    };
  };
  const facts = () =>
    eventing.eventsOf({
      tenantId: "project-1",
      aggregateType: lifecycle.metadata.aggregateType,
      aggregateId: "request-1",
    });
  return { service, eventing, recorder, deleted, left, facts };
}

const erasedFact = {
  type: ANNOTATION_TRACE_ROWS_ERASED_EVENT_TYPE,
  data: {
    requestId: "request-1",
    organizationId: "org-1",
    projectId: "project-1",
    chunkIndex: 0,
    erasedTraceCount: 1,
  },
};

describe("AnnotationTraceErasureService", () => {
  describe("when trace marks a chunk of a project's traces", () => {
    /** @scenario The erasure job erases the traces' annotations, pins, sent alerts and voice sessions */
    it("erases that project's annotations, their events and queue items, then records the chunk", async () => {
      const { service, left, facts } = await annotated();
      expect(await left()).toEqual(ALL);

      await service.eraseMarkedTraces(delivery);

      expect(await left()).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });

    it("changes nothing and records no second fact when the chunk is delivered again", async () => {
      const { service, left, facts } = await annotated();
      await service.eraseMarkedTraces(delivery);

      await service.eraseMarkedTraces(delivery);

      expect(await left()).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });
  });

  describe("given a write was queued before its trace was deleted", () => {
    /** @scenario Another owner's late event of a deleted trace is not written */
    it("stores no comment or expected output when it runs after the erasure", async () => {
      const annotations = MemoryAnnotationRepository.create();
      const { service, recorder, deleted, left } = await annotated({ annotations });
      const rows = await annotations.findAll({ projectId: "project-1", anchor: "all" });
      deleted.add("trace-erased");
      await service.eraseMarkedTraces(delivery);

      for (const annotation of rows) {
        await recorder.annotationCreated({ annotation });
        await recorder.annotationUpdated({ annotation });
      }

      const { events } = await left();
      expect(events.toSorted()).toEqual(["a-kept", "a-kept", "a-other-project"]);
    });

    it("still records that erasing the trace failed", async () => {
      const { service, deleted, facts } = await annotated({
        annotations: FailingAnnotations.create(),
      });
      deleted.add("trace-erased");

      await service.eraseMarkedTraces({
        ...delivery,
        deliveryAttempt: TRACE_ERASURE_CHUNK_ATTEMPTS,
      });

      expect(await facts()).toMatchObject([
        { type: ANNOTATION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE },
      ]);
    });
  });

  describe("when the annotations' events cannot be erased yet", () => {
    /** @scenario The erasure job erases the traces' annotations, pins, sent alerts and voice sessions */
    it("throws and keeps the rows, and the retry still finds the events to erase", async () => {
      const { service, eventing, left, facts } = await annotated();
      eventing.records.refusesErasures = true;

      await expect(service.eraseMarkedTraces(delivery)).rejects.toThrow(
        "The event log refused the delete",
      );
      expect(await left()).toEqual(ALL);
      expect(await facts()).toEqual([]);

      eventing.records.refusesErasures = false;
      await service.eraseMarkedTraces({ ...delivery, deliveryAttempt: 2 });

      expect(await left()).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });
  });

  describe("when a retry marks the chunk for other owners only", () => {
    it("erases nothing and records nothing", async () => {
      const { service, left, facts } = await annotated();

      await service.eraseMarkedTraces({
        ...delivery,
        marked: { ...marked, owners: ["evaluation"] },
      });

      expect(await left()).toEqual(ALL);
      expect(await facts()).toEqual([]);
    });
  });

  describe("when the rows' delete fails with retries left", () => {
    it("throws and records nothing, and the retry finishes the chunk", async () => {
      const annotations = FailingAnnotations.create();
      const { service, left, facts } = await annotated({ annotations });

      await expect(service.eraseMarkedTraces(delivery)).rejects.toThrow(
        "Postgres refused the delete",
      );
      expect(await left()).toEqual({ ...LEFT_AFTER_ERASURE, annotations: ALL.annotations });
      expect(await facts()).toEqual([]);

      annotations.refuses = false;
      await service.eraseMarkedTraces({ ...delivery, deliveryAttempt: 2 });

      expect(await left()).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });
  });

  describe("when the delete fails on the last delivery", () => {
    it("records the chunk failed with the reason instead of throwing", async () => {
      const { service, facts } = await annotated({ annotations: FailingAnnotations.create() });

      await service.eraseMarkedTraces({
        ...delivery,
        deliveryAttempt: TRACE_ERASURE_CHUNK_ATTEMPTS,
      });

      expect(await facts()).toMatchObject([
        {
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
        },
      ]);
    });
  });

  describe("when trace's marked chunk is scheduled", () => {
    /** @scenario The erasure starts only once every process knows of it */
    it("runs 60 seconds later, when every process knows of the mark", async () => {
      const pipeline = buildAnnotationLifecyclePipeline({
        erasedTraces: { findErasedTraceIds: async () => [] },
        eraseMarkedTraces: async () => {},
      });

      expect(peerSubscriberOf({ pipeline, name: "eraseTraceRows" }).options?.delay).toBe(
        TRACE_ERASURE_OWNER_DELAY_MS,
      );
    });
  });
});
