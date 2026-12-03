/**
 * Automation's reaction to trace's marked chunk (ADR-217, ARCHITECTURE §9.1).
 * @see modules/trace/specs/trace-removal.feature
 */
import type { EventingCommandSender } from "@langwatch/eventing";
import {
  TRACE_ERASURE_CHUNK_ATTEMPTS,
  type TraceErasureTracesMarkedEventData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import type {
  RecordAutomationTraceRowsEraseFailedCommandData,
  RecordAutomationTraceRowsErasedCommandData,
} from "../../eventing/automation-trace-erasure.pipeline.ts";
import { MemoryAutomationStore } from "../../repositories/memory/memory.automation.store.ts";
import { MemoryTriggerRepository } from "../../repositories/memory/memory.trigger.repository.ts";
import type { TriggerRepository } from "../../repositories/trigger.repository.ts";
import { AutomationTraceErasureService } from "../automation-trace-erasure.service.ts";

type ConstructorDeps = Pick<TriggerRepository, "eraseSendsOfTraces">;

async function seeded() {
  const store = MemoryAutomationStore.create();
  const repository = MemoryTriggerRepository.create(store);
  for (const [projectId, traceId] of [
    ["project-1", "trace-erased"],
    ["project-1", "trace-kept"],
    ["project-2", "trace-erased"],
  ] as const) {
    await repository.claimSend({ triggerId: `trigger-${projectId}`, traceId, projectId });
  }
  const left = () => store.sends.map((send) => `${send.projectId}/${send.traceId}`).toSorted();
  return { repository, left };
}

const marked: TraceErasureTracesMarkedEventData = {
  requestId: "request-1",
  organizationId: "org-1",
  projectId: "project-1",
  requestedByUserId: "user-1",
  traceIds: ["trace-erased"],
  chunk: { index: 1, count: 2 },
};
const delivery = { marked, markedEventId: "event-1", deliveryAttempt: 1 };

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

function connected(sends: ConstructorDeps) {
  const erased: RecordAutomationTraceRowsErasedCommandData[] = [];
  const failed: RecordAutomationTraceRowsEraseFailedCommandData[] = [];
  const service = AutomationTraceErasureService.create({ sends });
  service.connect({
    recordTraceRowsErased: recorder(erased),
    recordTraceRowsEraseFailed: recorder(failed),
  });
  return { service, erased, failed };
}

const refusing: ConstructorDeps = {
  eraseSendsOfTraces: async () => {
    throw new Error("Postgres refused the delete");
  },
};

describe("AutomationTraceErasureService", () => {
  describe("when trace marks a chunk of a project's traces", () => {
    /** @scenario The erasure job erases the traces' annotations, pins, sent alerts and voice sessions */
    it("erases that project's sent-alert records of those traces, then records the chunk", async () => {
      const { repository, left } = await seeded();
      const { service, erased, failed } = connected(repository);

      await service.eraseMarkedTraces(delivery);

      expect(left()).toEqual(["project-1/trace-kept", "project-2/trace-erased"]);
      expect(erased).toEqual([
        {
          tenantId: "project-1",
          requestId: "request-1",
          organizationId: "org-1",
          projectId: "project-1",
          chunkIndex: 1,
          erasedTraceCount: 1,
        },
      ]);
      expect(failed).toEqual([]);
    });

    it("leaves the rows as they are when the chunk is delivered again", async () => {
      const { repository, left } = await seeded();
      const { service } = connected(repository);
      await service.eraseMarkedTraces(delivery);

      await service.eraseMarkedTraces(delivery);

      expect(left()).toEqual(["project-1/trace-kept", "project-2/trace-erased"]);
    });
  });

  describe("when a retry marks the chunk only for other owners", () => {
    it("erases nothing and records nothing", async () => {
      const { repository, left } = await seeded();
      const { service, erased } = connected(repository);

      await service.eraseMarkedTraces({ ...delivery, marked: { ...marked, owners: ["trace"] } });

      expect(left()).toHaveLength(3);
      expect(erased).toEqual([]);
    });
  });

  describe("when the delete fails before the last attempt", () => {
    it("throws for a retry and records nothing", async () => {
      const { service, erased, failed } = connected(refusing);

      await expect(service.eraseMarkedTraces(delivery)).rejects.toThrow(
        "Postgres refused the delete",
      );
      expect(erased).toEqual([]);
      expect(failed).toEqual([]);
    });
  });

  describe("when the delete fails on the last attempt", () => {
    it("records the chunk failed with the reason instead of throwing", async () => {
      const { service, erased, failed } = connected(refusing);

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
          chunkIndex: 1,
          traceIds: ["trace-erased"],
          markedEventId: "event-1",
          reason: "Postgres refused the delete",
        },
      ]);
    });
  });
});
