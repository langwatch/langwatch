/**
 * data-retention's reaction to trace's marked chunk (ADR-217, ARCHITECTURE §9.1).
 * @see modules/trace/specs/trace-removal.feature
 */
import {
  TRACE_ERASURE_CHUNK_ATTEMPTS,
  type TraceErasureTracesMarkedEventData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import type {
  RecordDataRetentionTraceRowsEraseFailedCommandData,
  RecordDataRetentionTraceRowsErasedCommandData,
} from "../../eventing/data-retention-facts.commands.ts";
import { MemoryPinnedTraceRepository } from "../../repositories/memory/memory.pinned-trace.repository.ts";
import type { PinnedTraceRepository } from "../../repositories/pinned-trace.repository.ts";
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

async function pinnedRepository() {
  const pins = MemoryPinnedTraceRepository.create();
  await pins.create({ projectId: "project-1", traceId: "trace-erased", source: "manual" });
  await pins.create({ projectId: "project-1", traceId: "trace-kept", source: "manual" });
  await pins.create({ projectId: "project-2", traceId: "trace-erased", source: "share" });
  return pins;
}

function connected(pins: Pick<PinnedTraceRepository, "eraseTraces">) {
  const erased: RecordDataRetentionTraceRowsErasedCommandData[] = [];
  const failed: RecordDataRetentionTraceRowsEraseFailedCommandData[] = [];
  const service = DataRetentionTraceErasureService.create({ pins });
  service.connect({
    erased: { send: async (data) => void erased.push(data) },
    failed: { send: async (data) => void failed.push(data) },
  });
  return { service, erased, failed };
}

const refusingPins = {
  eraseTraces: async (): Promise<number> => {
    throw new Error("Postgres refused the delete");
  },
};

describe("DataRetentionTraceErasureService", () => {
  describe("when trace marks a chunk of a project's traces", () => {
    /** @scenario The erasure job erases the traces' annotations, pins, sent alerts and voice sessions */
    it("erases that project's pins of those traces, then records the chunk", async () => {
      const pins = await pinnedRepository();
      const { service, erased, failed } = connected(pins);

      await service.eraseMarkedTraces(delivery);

      await expect(pins.findAllTraceIds({ projectId: "project-1" })).resolves.toEqual([
        "trace-kept",
      ]);
      await expect(pins.findAllTraceIds({ projectId: "project-2" })).resolves.toEqual([
        "trace-erased",
      ]);
      expect(erased).toEqual([
        {
          tenantId: "project-1",
          requestId: "request-1",
          organizationId: "org-1",
          projectId: "project-1",
          chunkIndex: 2,
          erasedTraceCount: 1,
        },
      ]);
      expect(failed).toEqual([]);
    });

    it("leaves the rows as they are when the chunk is delivered again", async () => {
      const pins = await pinnedRepository();
      const { service } = connected(pins);
      await service.eraseMarkedTraces(delivery);

      await service.eraseMarkedTraces(delivery);

      await expect(pins.findAllTraceIds({ projectId: "project-1" })).resolves.toEqual([
        "trace-kept",
      ]);
    });
  });

  describe("when a retry marks the chunk only for other owners", () => {
    it("erases nothing and records nothing", async () => {
      const pins = await pinnedRepository();
      const { service, erased } = connected(pins);

      await service.eraseMarkedTraces({ ...delivery, marked: { ...marked, owners: ["trace"] } });

      await expect(pins.findAllTraceIds({ projectId: "project-1" })).resolves.toHaveLength(2);
      expect(erased).toEqual([]);
    });
  });

  describe("when the delete fails before the last attempt", () => {
    it("throws for a retry and records nothing", async () => {
      const { service, erased, failed } = connected(refusingPins);

      await expect(service.eraseMarkedTraces(delivery)).rejects.toThrow(
        "Postgres refused the delete",
      );
      expect(erased).toEqual([]);
      expect(failed).toEqual([]);
    });
  });

  describe("when the delete fails on the last attempt", () => {
    it("records the chunk failed with the reason instead of throwing", async () => {
      const { service, erased, failed } = connected(refusingPins);

      await service.eraseMarkedTraces({
        ...delivery,
        deliveryAttempt: TRACE_ERASURE_CHUNK_ATTEMPTS,
      });

      expect(erased).toEqual([]);
      expect(failed).toEqual([
        {
          tenantId: "project-1",
          requestId: "request-1",
          organizationId: "org-1",
          projectId: "project-1",
          chunkIndex: 2,
          traceIds: ["trace-erased"],
          markedEventId: "event-1",
          reason: "Postgres refused the delete",
        },
      ]);
    });
  });
});
