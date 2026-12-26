/**
 * Automation's reaction to trace's marked chunk (ADR-217, ARCHITECTURE §9.1), over its memory
 * sent-alert records and an in-memory event log.
 * @see modules/trace/specs/trace-removal.feature
 */
import {
  AUTOMATION_TRACE_ERASURE_AGGREGATE_TYPE,
  AUTOMATION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  AUTOMATION_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/automation-contract";
import { MemoryEventing, peerSubscriberOf } from "@langwatch/eventing/testing";
import {
  TRACE_ERASURE_CHUNK_ATTEMPTS,
  TRACE_ERASURE_OWNER_DELAY_MS,
  type TraceErasureTracesMarkedEventData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { MemoryAutomationStore } from "../../repositories/memory/memory.automation.store.ts";
import { MemoryTriggerRepository } from "../../repositories/memory/memory.trigger.repository.ts";
import { AutomationTraceErasureService } from "../automation-trace-erasure.service.ts";

const marked: TraceErasureTracesMarkedEventData = {
  requestId: "request-1",
  organizationId: "org-1",
  projectId: "project-1",
  requestedByUserId: "user-1",
  traceIds: ["trace-erased"],
  chunk: { index: 1, count: 2 },
};
const delivery = { marked, markedEventId: "event-1", deliveryAttempt: 1 };

const SEEDED = [
  { projectId: "project-1", traceId: "trace-erased" },
  { projectId: "project-1", traceId: "trace-kept" },
  { projectId: "project-2", traceId: "trace-erased" },
] as const;
const ALL = ["project-1/trace-erased", "project-1/trace-kept", "project-2/trace-erased"];
const LEFT_AFTER_ERASURE = ["project-1/trace-kept", "project-2/trace-erased"];

/** The sent-alert records while they refuse deletes, as an unreachable Postgres does. */
class FailingTriggers extends MemoryTriggerRepository {
  refuses = true;

  static override create(memory: MemoryAutomationStore): FailingTriggers {
    return new FailingTriggers(memory);
  }

  override async eraseSendsOfTraces(input: { projectId: string; traceIds: readonly string[] }) {
    if (this.refuses) throw new Error("Postgres refused the delete");
    return super.eraseSendsOfTraces(input);
  }
}

async function seeded({
  sends = MemoryTriggerRepository.create(MemoryAutomationStore.create()),
}: { sends?: MemoryTriggerRepository } = {}) {
  for (const { projectId, traceId } of SEEDED) {
    await sends.claimSend({ triggerId: `trigger-${projectId}`, traceId, projectId });
  }

  const eventing = MemoryEventing.create();
  const service = AutomationTraceErasureService.create({ sends });
  service.connect(eventing.runtime.register(service.pipeline).commands);

  const left = async () => {
    const claimed = await Promise.all(
      ["project-1", "project-2"].map(async (projectId) => {
        const traceIds = await sends.findClaimedTraceIds({
          projectId,
          triggerId: `trigger-${projectId}`,
          traceIds: ["trace-erased", "trace-kept"],
        });
        return [...traceIds].map((traceId) => `${projectId}/${traceId}`);
      }),
    );
    return claimed.flat();
  };
  const facts = () =>
    eventing.eventsOf({
      tenantId: "project-1",
      aggregateType: AUTOMATION_TRACE_ERASURE_AGGREGATE_TYPE,
      aggregateId: "request-1",
    });
  return { service, left, facts };
}

const erasedFact = {
  type: AUTOMATION_TRACE_ROWS_ERASED_EVENT_TYPE,
  data: {
    requestId: "request-1",
    organizationId: "org-1",
    projectId: "project-1",
    chunkIndex: 1,
    erasedTraceCount: 1,
  },
};

describe("AutomationTraceErasureService", () => {
  describe("when trace marks a chunk of a project's traces", () => {
    /** @scenario The erasure job erases the traces' annotations, pins, sent alerts and voice sessions */
    it("erases that project's sent-alert records of those traces, then records the chunk", async () => {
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
      const sends = FailingTriggers.create(MemoryAutomationStore.create());
      const { service, left, facts } = await seeded({ sends });

      await expect(service.eraseMarkedTraces(delivery)).rejects.toThrow(
        "Postgres refused the delete",
      );
      expect(await left()).toEqual(ALL);
      expect(await facts()).toEqual([]);

      sends.refuses = false;
      await service.eraseMarkedTraces({ ...delivery, deliveryAttempt: 2 });

      expect(await left()).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });
  });

  describe("when the delete fails on the last delivery", () => {
    it("records the chunk failed with the reason instead of throwing", async () => {
      const { service, facts } = await seeded({
        sends: FailingTriggers.create(MemoryAutomationStore.create()),
      });

      await service.eraseMarkedTraces({
        ...delivery,
        deliveryAttempt: TRACE_ERASURE_CHUNK_ATTEMPTS,
      });

      expect(await facts()).toMatchObject([
        {
          type: AUTOMATION_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
          data: {
            requestId: "request-1",
            organizationId: "org-1",
            projectId: "project-1",
            chunkIndex: 1,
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
      const {
        service: { pipeline },
      } = await seeded();

      expect(peerSubscriberOf({ pipeline, name: "eraseTraceRows" }).options?.delay).toBe(
        TRACE_ERASURE_OWNER_DELAY_MS,
      );
    });
  });
});
