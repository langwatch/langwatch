/**
 * Instant Eval's reaction to trace's marked chunk (ADR-217, ARCHITECTURE §9.1).
 * @see modules/trace/specs/trace-removal.feature
 */
import type { EventingCommandSender } from "@langwatch/eventing";
import {
  TRACE_ERASURE_CHUNK_ATTEMPTS,
  type TraceErasureTracesMarkedEventData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import type {
  RecordInstantEvalTraceRowsErasedCommandData,
  RecordInstantEvalTraceRowsEraseFailedCommandData,
} from "../../eventing/instant-eval-trace-erasure.pipeline.ts";
import { InstantEvalTraceErasureService } from "../instant-eval-trace-erasure.service.ts";

const marked: TraceErasureTracesMarkedEventData = {
  requestId: "request-1",
  organizationId: "org-1",
  projectId: "project-1",
  requestedByUserId: "user-1",
  traceIds: ["trace-1"],
  chunk: { index: 0, count: 1 },
};

function recorder<Payload>(sent: Payload[]): EventingCommandSender<Payload> {
  return {
    send: async (payload) => {
      sent.push(payload);
    },
    sendBatch: async (payloads) => {
      sent.push(...payloads);
    },
    close: async () => {},
    waitUntilReady: async () => {},
  };
}

function serviceWith({ failErase = false }: { failErase?: boolean } = {}) {
  const erasing: { tenantId: string; traceIds: readonly string[] }[] = [];
  const erasingResults: { tenantId: string; traceIds: readonly string[] }[] = [];
  const sent: RecordInstantEvalTraceRowsErasedCommandData[] = [];
  const failed: RecordInstantEvalTraceRowsEraseFailedCommandData[] = [];
  const service = InstantEvalTraceErasureService.create({
    judgments: {
      eraseTraces: async (input) => {
        expect(sent).toEqual([]);
        erasing.push(input);
        if (failErase) throw new Error("ClickHouse refused the delete");
      },
    },
    results: {
      eraseTraces: async (input) => {
        expect(sent).toEqual([]);
        erasingResults.push(input);
      },
    },
  });
  service.connect({
    recordTraceRowsErased: recorder(sent),
    recordTraceRowsEraseFailed: recorder(failed),
  });
  return { service, erasing, erasingResults, sent, failed };
}

describe("InstantEvalTraceErasureService", () => {
  describe("when trace marks a chunk of a project's traces", () => {
    /** @scenario The background job erases the trace's rows from storage */
    it("erases the project's judgments and results of those traces, then records the chunk", async () => {
      const { service, erasing, erasingResults, sent } = serviceWith();

      await service.eraseMarkedTraces({ marked, markedEventId: "event-1" });

      expect(erasing).toEqual([{ tenantId: "project-1", traceIds: ["trace-1"] }]);
      expect(erasingResults).toEqual(erasing);
      expect(sent).toEqual([
        {
          tenantId: "project-1",
          requestId: "request-1",
          organizationId: "org-1",
          projectId: "project-1",
          chunkIndex: 0,
          erasedTraceCount: 1,
        },
      ]);
    });
  });

  describe("when a retry marks the chunk for other owners only", () => {
    it("does nothing", async () => {
      const { service, erasing, sent } = serviceWith();

      await service.eraseMarkedTraces({
        marked: { ...marked, owners: ["evaluation"] },
        markedEventId: "event-2",
      });

      expect(erasing).toEqual([]);
      expect(sent).toEqual([]);
    });
  });

  describe("when the delete fails before the last delivery", () => {
    it("throws for a retry and records nothing", async () => {
      const { service, sent, failed } = serviceWith({ failErase: true });

      await expect(
        service.eraseMarkedTraces({ marked, markedEventId: "event-1", deliveryAttempt: 1 }),
      ).rejects.toThrow("ClickHouse refused the delete");
      expect(sent).toEqual([]);
      expect(failed).toEqual([]);
    });
  });

  describe("when the delete fails on the last delivery", () => {
    it("records the chunk failed with the reason instead of throwing", async () => {
      const { service, sent, failed } = serviceWith({ failErase: true });

      await service.eraseMarkedTraces({
        marked,
        markedEventId: "event-1",
        deliveryAttempt: TRACE_ERASURE_CHUNK_ATTEMPTS,
      });

      expect(sent).toEqual([]);
      expect(failed).toEqual([
        {
          tenantId: "project-1",
          requestId: "request-1",
          organizationId: "org-1",
          projectId: "project-1",
          chunkIndex: 0,
          traceIds: ["trace-1"],
          markedEventId: "event-1",
          reason: "ClickHouse refused the delete",
        },
      ]);
    });
  });
});
