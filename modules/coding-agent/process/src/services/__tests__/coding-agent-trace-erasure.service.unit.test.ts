/**
 * Coding Agent's reaction to trace's marked chunk (ADR-217, ARCHITECTURE §9.1).
 * @see modules/trace/specs/trace-removal.feature
 */
import type { EventingCommandSender } from "@langwatch/eventing";
import {
  TRACE_ERASURE_CHUNK_ATTEMPTS,
  type TraceErasureTracesMarkedEventData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import type {
  RecordCodingAgentTraceRowsErasedCommandData,
  RecordCodingAgentTraceRowsEraseFailedCommandData,
} from "../../eventing/coding-agent-trace-erasure.pipeline.ts";
import { CodingAgentTraceErasureService } from "../coding-agent-trace-erasure.service.ts";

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
  eraseTraces,
  sessionIds = ["session-1"],
}: {
  eraseTraces: (input: { tenantId: string; traceIds: readonly string[] }) => Promise<void>;
  sessionIds?: string[];
}) {
  const erased: RecordCodingAgentTraceRowsErasedCommandData[] = [];
  const failed: RecordCodingAgentTraceRowsEraseFailedCommandData[] = [];
  const steps: string[] = [];
  const service = CodingAgentTraceErasureService.create({
    rows: {
      eraseTraces: async (input) => {
        await eraseTraces(input);
        steps.push("rows");
      },
      sessionIdsOfTraces: async () => sessionIds,
    },
  });
  service.bindSessionEvents({
    append: async () => {},
    read: async () => [],
    findAggregates: async () => [],
    erase: async (input) => {
      steps.push(`erase ${JSON.stringify(input)}`);
    },
    rebuild: async (input) => {
      steps.push(`rebuild ${JSON.stringify(input)}`);
    },
  });
  service.connect({
    recordTraceRowsErased: recorder(erased),
    recordTraceRowsEraseFailed: recorder(failed),
  });
  return { service, erased, failed, steps };
}

const refused = async (): Promise<void> => {
  throw new Error("ClickHouse refused the delete");
};

describe("CodingAgentTraceErasureService", () => {
  describe("when trace marks a chunk of a project's traces", () => {
    /** @scenario The background job erases the trace's rows from storage */
    it("erases the project's per-trace session rows, then records the chunk", async () => {
      const erasing: { tenantId: string; traceIds: readonly string[] }[] = [];
      const { service, erased, failed } = serviceOver({
        eraseTraces: async (input) => {
          expect(erased).toEqual([]);
          erasing.push(input);
        },
      });

      await service.eraseMarkedTraces({ marked, markedEventId: "event-1" });

      expect(erasing).toEqual([{ tenantId: "project-1", traceIds: ["trace-1"] }]);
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

    it("erases the traces' session events, rebuilds the sessions, then deletes the rows", async () => {
      const { service, steps } = serviceOver({ eraseTraces: async () => {} });

      await service.eraseMarkedTraces({ marked, markedEventId: "event-1" });

      expect(steps).toEqual([
        `erase ${JSON.stringify({
          tenantId: "project-1",
          aggregateIds: ["session-1"],
          traceIdPath: ["traceId"],
          traceIds: ["trace-1"],
        })}`,
        `rebuild ${JSON.stringify({ tenantId: "project-1", aggregateIds: ["session-1"] })}`,
        "rows",
      ]);
    });

    it("touches no session when the traces belong to none", async () => {
      const { service, steps, erased } = serviceOver({
        eraseTraces: async () => {},
        sessionIds: [],
      });

      await service.eraseMarkedTraces({ marked, markedEventId: "event-1" });

      expect(steps).toEqual(["rows"]);
      expect(erased).toHaveLength(1);
    });
  });

  describe("when a retry marks the chunk for other owners only", () => {
    it("does nothing", async () => {
      const { service, erased, failed } = serviceOver({ eraseTraces: refused });

      await service.eraseMarkedTraces({
        marked: { ...marked, owners: ["someone-else"] },
        markedEventId: "event-1",
      });

      expect(erased).toEqual([]);
      expect(failed).toEqual([]);
    });
  });

  describe("when the delete fails with retries left", () => {
    it("throws for a retry and records nothing", async () => {
      const { service, erased, failed } = serviceOver({ eraseTraces: refused });

      await expect(
        service.eraseMarkedTraces({ marked, markedEventId: "event-1", deliveryAttempt: 1 }),
      ).rejects.toThrow("ClickHouse refused the delete");
      expect(erased).toEqual([]);
      expect(failed).toEqual([]);
    });
  });

  describe("when the delete fails on the last delivery", () => {
    it("records the chunk failed with the reason", async () => {
      const { service, erased, failed } = serviceOver({ eraseTraces: refused });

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
