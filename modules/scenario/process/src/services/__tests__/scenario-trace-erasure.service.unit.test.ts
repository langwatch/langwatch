/**
 * Scenario's reaction to trace's marked chunk (ADR-217, ARCHITECTURE §9.1).
 * @see modules/trace/specs/trace-removal.feature
 */
import type { EventingCommandSender, OwnEventStore } from "@langwatch/eventing";
import {
  TRACE_ERASURE_CHUNK_ATTEMPTS,
  type TraceErasureTracesMarkedEventData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import type {
  RecordScenarioTraceRowsErasedCommandData,
  RecordScenarioTraceRowsEraseFailedCommandData,
} from "../../eventing/scenario-trace-erasure.pipeline.ts";
import { ScenarioTraceErasureService } from "../scenario-trace-erasure.service.ts";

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

function serviceOver({
  eraseRuns,
  eraseEvents = async () => {},
  found = ["run-1"],
}: {
  eraseRuns: (input: { tenantId: string; runIds: readonly string[] }) => Promise<void>;
  eraseEvents?: NonNullable<OwnEventStore["erase"]>;
  found?: string[];
}) {
  const erased: RecordScenarioTraceRowsErasedCommandData[] = [];
  const failed: RecordScenarioTraceRowsEraseFailedCommandData[] = [];
  const service = ScenarioTraceErasureService.create({
    rows: { findRunIdsOfTraces: async () => found, eraseRuns },
  });
  service.bindRunEvents({
    append: async () => {},
    read: async () => [],
    findAggregates: async () => [],
    erase: eraseEvents,
  });
  service.connect({
    recordTraceRowsErased: recorder(erased),
    recordTraceRowsEraseFailed: recorder(failed),
  });
  return { service, erased, failed };
}

const refused = async (): Promise<void> => {
  throw new Error("ClickHouse refused the delete");
};

describe("ScenarioTraceErasureService", () => {
  describe("when trace marks a chunk of a project's traces", () => {
    /** @scenario The background job erases the trace's rows from storage */
    it("erases the simulation runs' events, then the simulation runs, then records the chunk", async () => {
      const steps: unknown[] = [];
      const { service, erased, failed } = serviceOver({
        eraseEvents: async (input) => {
          steps.push({ events: input });
        },
        eraseRuns: async (input) => {
          expect(erased).toEqual([]);
          steps.push({ rows: input });
        },
      });

      await service.eraseMarkedTraces({ marked, markedEventId: "event-1" });

      expect(steps).toEqual([
        { events: { tenantId: "project-1", aggregateIds: ["run-1"] } },
        { rows: { tenantId: "project-1", runIds: ["run-1"] } },
      ]);
      expect(erased).toEqual([
        {
          tenantId: "project-1",
          requestId: "request-1",
          organizationId: "org-1",
          projectId: "project-1",
          chunkIndex: 0,
          erasedTraceCount: 1,
        },
      ]);
      expect(failed).toEqual([]);
    });
  });

  describe("when a retry marks the chunk for other owners only", () => {
    it("does nothing", async () => {
      const { service, erased, failed } = serviceOver({ eraseRuns: refused });

      await service.eraseMarkedTraces({
        marked: { ...marked, owners: ["someone-else"] },
        markedEventId: "event-1",
      });

      expect(erased).toEqual([]);
      expect(failed).toEqual([]);
    });
  });

  describe("when the process holds no event store that erases", () => {
    it("throws rather than recording erased", async () => {
      const { service, erased } = serviceOver({ eraseRuns: async () => {} });
      service.bindRunEvents(undefined);

      await expect(
        service.eraseMarkedTraces({ marked, markedEventId: "event-1", deliveryAttempt: 1 }),
      ).rejects.toThrow(/event store that erases/);
      expect(erased).toEqual([]);
    });
  });

  describe("when the delete fails with retries left", () => {
    it("throws for a retry and records nothing", async () => {
      const { service, erased, failed } = serviceOver({ eraseRuns: refused });

      await expect(
        service.eraseMarkedTraces({ marked, markedEventId: "event-1", deliveryAttempt: 1 }),
      ).rejects.toThrow("ClickHouse refused the delete");
      expect(erased).toEqual([]);
      expect(failed).toEqual([]);
    });
  });

  describe("when the delete fails on the last delivery", () => {
    it("records the chunk failed with the reason", async () => {
      const { service, erased, failed } = serviceOver({ eraseRuns: refused });

      await service.eraseMarkedTraces({
        marked,
        markedEventId: "event-1",
        deliveryAttempt: TRACE_ERASURE_CHUNK_ATTEMPTS,
      });

      expect(erased).toEqual([]);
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
