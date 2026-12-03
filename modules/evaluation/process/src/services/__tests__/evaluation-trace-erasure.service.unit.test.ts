/**
 * Evaluation's reaction to trace's marked chunk (ADR-217, ARCHITECTURE §9.1).
 * @see modules/trace/specs/trace-removal.feature
 */
import {
  TRACE_ERASURE_CHUNK_ATTEMPTS,
  type TraceErasureTracesMarkedEventData,
  type TraceRowsErasedEventData,
  type TraceRowsEraseFailedEventData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import type { OffloadedInputObject } from "../../repositories/evaluation.repository.ts";
import { evaluationInputKey } from "../../rules/evaluation-input-object.rules.ts";
import { EvaluationTraceErasureService } from "../evaluation-trace-erasure.service.ts";

const SHA = "a".repeat(64);
const LEGACY_SHA = "b".repeat(64);

const marked: TraceErasureTracesMarkedEventData = {
  requestId: "request-1",
  organizationId: "org-1",
  projectId: "project-1",
  requestedByUserId: "user-1",
  traceIds: ["trace-1", "trace-2"],
  chunk: { index: 2, count: 3 },
};

function serviceWith({
  failErase = false,
  objects = [],
}: { failErase?: boolean; objects?: OffloadedInputObject[] } = {}) {
  const steps: string[] = [];
  const recorded: TraceRowsErasedEventData[] = [];
  const failed: TraceRowsEraseFailedEventData[] = [];
  const service = EvaluationTraceErasureService.create({
    runs: {
      findInputObjectsOnlyOfTraces: async ({ tenantId, traceIds }) => {
        steps.push(`find ${tenantId} ${traceIds.join(",")}`);
        return objects;
      },
      eraseTraces: async ({ tenantId, traceIds }) => {
        steps.push(`erase ${tenantId} ${traceIds.join(",")}`);
        if (failErase) throw new Error("ClickHouse refused the delete");
      },
    },
    inputs: {
      remove: async ({ key }) => {
        steps.push(`remove ${key}`);
      },
    },
    record: async (fact) => {
      steps.push("record");
      recorded.push(fact);
    },
    recordFailed: async (fact) => {
      failed.push(fact);
    },
  });
  return { service, steps, recorded, failed };
}

describe("EvaluationTraceErasureService", () => {
  describe("when trace marks a chunk of a project's traces", () => {
    /** @scenario The background job erases the trace's rows from storage */
    it("removes their offloaded inputs, erases their runs, then records the chunk", async () => {
      const key = evaluationInputKey({
        retentionClass: "r90",
        tenantId: "project-1",
        sha256: SHA,
      });
      const { service, steps, recorded } = serviceWith({
        objects: [
          { key, sha256: SHA },
          { key: "", sha256: LEGACY_SHA },
          { key: "", sha256: "" },
        ],
      });

      await service.eraseMarkedTraces({ marked, markedEventId: "event-1" });

      expect(steps).toEqual([
        "find project-1 trace-1,trace-2",
        `remove ${key}`,
        `remove project-1/${LEGACY_SHA}`,
        "erase project-1 trace-1,trace-2",
        "record",
      ]);
      expect(recorded).toEqual([
        {
          requestId: "request-1",
          organizationId: "org-1",
          projectId: "project-1",
          chunkIndex: 2,
          erasedTraceCount: 2,
        },
      ]);
    });
  });

  describe("when a retry marks the chunk for other owners only", () => {
    it("does nothing", async () => {
      const { service, steps } = serviceWith();

      await service.eraseMarkedTraces({
        marked: { ...marked, owners: ["analytics"] },
        markedEventId: "event-2",
      });

      expect(steps).toEqual([]);
    });
  });

  describe("when the delete fails before the last delivery", () => {
    it("throws for a retry and records nothing", async () => {
      const { service, recorded, failed } = serviceWith({ failErase: true });

      await expect(
        service.eraseMarkedTraces({ marked, markedEventId: "event-1", deliveryAttempt: 3 }),
      ).rejects.toThrow("ClickHouse refused the delete");
      expect(recorded).toEqual([]);
      expect(failed).toEqual([]);
    });
  });

  describe("when the delete fails on the last delivery", () => {
    /** @scenario An owner that keeps failing marks the request failed, naming the owner */
    it("records the chunk failed with the reason instead of throwing", async () => {
      const { service, recorded, failed } = serviceWith({ failErase: true });

      await service.eraseMarkedTraces({
        marked,
        markedEventId: "event-1",
        deliveryAttempt: TRACE_ERASURE_CHUNK_ATTEMPTS,
      });

      expect(recorded).toEqual([]);
      expect(failed).toEqual([
        {
          requestId: "request-1",
          organizationId: "org-1",
          projectId: "project-1",
          chunkIndex: 2,
          traceIds: ["trace-1", "trace-2"],
          markedEventId: "event-1",
          reason: "ClickHouse refused the delete",
        },
      ]);
    });
  });
});
