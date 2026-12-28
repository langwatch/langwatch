/**
 * Data Retention's reaction to trace's marked chunk (ADR-217, ARCHITECTURE §9.1), over its
 * memory pins, its facts pipeline and an in-memory event log.
 * @see modules/trace/specs/trace-removal.feature
 */
import {
  DATA_RETENTION_PROJECT_AGGREGATE_TYPE,
  DATA_RETENTION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  DATA_RETENTION_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/data-retention-contract";
import { MemoryEventing, peerSubscriberOf } from "@langwatch/eventing/testing";
import {
  TRACE_ERASURE_CHUNK_ATTEMPTS,
  TRACE_ERASURE_OWNER_DELAY_MS,
  type TraceErasureTracesMarkedEventData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { buildDataRetentionFactsPipeline } from "../../eventing/data-retention-facts.pipeline.ts";
import { MemoryPinnedTraceRepository } from "../../repositories/memory/memory.pinned-trace.repository.ts";
import { DataRetentionTraceErasureService } from "../data-retention-trace-erasure.service.ts";

const marked: TraceErasureTracesMarkedEventData = {
  requestId: "request-1",
  organizationId: "org-1",
  projectId: "project-1",
  requestedByUserId: "user-1",
  traceIds: ["trace-erased"],
  chunk: { index: 2, count: 3 },
};
const delivery = { marked, markedEventId: "event-1", deliveryAttempt: 1 };

const SEEDED = [
  { projectId: "project-1", traceId: "trace-erased" },
  { projectId: "project-1", traceId: "trace-kept" },
  { projectId: "project-2", traceId: "trace-erased" },
] as const;
const ALL = ["project-1/trace-erased", "project-1/trace-kept", "project-2/trace-erased"];
const LEFT_AFTER_ERASURE = ["project-1/trace-kept", "project-2/trace-erased"];

/** The pins while they refuse deletes, as an unreachable Postgres does. */
class FailingPins extends MemoryPinnedTraceRepository {
  refuses = true;

  static override create(): FailingPins {
    return new FailingPins();
  }

  override async eraseTraces(input: { projectId: string; traceIds: readonly string[] }) {
    if (this.refuses) throw new Error("Postgres refused the delete");
    return super.eraseTraces(input);
  }
}

async function seeded({
  pins = MemoryPinnedTraceRepository.create(),
}: { pins?: MemoryPinnedTraceRepository } = {}) {
  for (const pinned of SEEDED) await pins.create({ ...pinned, source: "manual" });

  const eventing = MemoryEventing.create();
  const service = DataRetentionTraceErasureService.create({ pins });
  const { commands } = eventing.runtime.register(
    buildDataRetentionFactsPipeline({
      eraseMarkedTraces: (marking) => service.eraseMarkedTraces(marking),
    }),
  );
  service.connect({
    erased: commands.recordTraceRowsErased,
    failed: commands.recordTraceRowsEraseFailed,
  });

  const left = async () => {
    const pinned = await Promise.all(
      ["project-1", "project-2"].map((projectId) => pins.findAllByProject({ projectId })),
    );
    return pinned.flat().map(({ projectId, traceId }) => `${projectId}/${traceId}`);
  };
  const facts = () =>
    eventing.eventsOf({
      tenantId: "project-1",
      aggregateType: DATA_RETENTION_PROJECT_AGGREGATE_TYPE,
      aggregateId: "request-1",
    });
  return { service, left, facts };
}

const erasedFact = {
  type: DATA_RETENTION_TRACE_ROWS_ERASED_EVENT_TYPE,
  data: {
    requestId: "request-1",
    organizationId: "org-1",
    projectId: "project-1",
    chunkIndex: 2,
    erasedTraceCount: 1,
  },
};

describe("DataRetentionTraceErasureService", () => {
  describe("when trace marks a chunk of a project's traces", () => {
    /** @scenario The erasure job erases the traces' annotations, pins, sent alerts and voice sessions */
    it("erases that project's pins of those traces, then records the chunk", async () => {
      const { service, left, facts } = await seeded();
      expect(await left()).toEqual(ALL);

      await service.eraseMarkedTraces(delivery);

      expect(await left()).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });

    it("changes nothing and records no second fact when the chunk is delivered again", async () => {
      const { service, left, facts } = await seeded();
      await service.eraseMarkedTraces(delivery);

      await service.eraseMarkedTraces(delivery);

      expect(await left()).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });
  });

  describe("when a retry marks the chunk for other owners only", () => {
    it("erases nothing and records nothing", async () => {
      const { service, left, facts } = await seeded();

      await service.eraseMarkedTraces({
        ...delivery,
        marked: { ...marked, owners: ["trace"] },
      });

      expect(await left()).toEqual(ALL);
      expect(await facts()).toEqual([]);
    });
  });

  describe("when the delete fails with retries left", () => {
    it("throws and records nothing, and the retry finishes the chunk", async () => {
      const pins = FailingPins.create();
      const { service, left, facts } = await seeded({ pins });

      await expect(service.eraseMarkedTraces(delivery)).rejects.toThrow(
        "Postgres refused the delete",
      );
      expect(await left()).toEqual(ALL);
      expect(await facts()).toEqual([]);

      pins.refuses = false;
      await service.eraseMarkedTraces({ ...delivery, deliveryAttempt: 2 });

      expect(await left()).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });
  });

  describe("when the delete fails on the last delivery", () => {
    it("records the chunk failed with the reason instead of throwing", async () => {
      const { service, facts } = await seeded({ pins: FailingPins.create() });

      await service.eraseMarkedTraces({
        ...delivery,
        deliveryAttempt: TRACE_ERASURE_CHUNK_ATTEMPTS,
      });

      expect(await facts()).toMatchObject([
        {
          type: DATA_RETENTION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
          data: {
            requestId: "request-1",
            organizationId: "org-1",
            projectId: "project-1",
            chunkIndex: 2,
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
      const pipeline = buildDataRetentionFactsPipeline({ eraseMarkedTraces: async () => {} });

      expect(peerSubscriberOf({ pipeline, name: "eraseTraceRows" }).options?.delay).toBe(
        TRACE_ERASURE_OWNER_DELAY_MS,
      );
    });
  });
});
