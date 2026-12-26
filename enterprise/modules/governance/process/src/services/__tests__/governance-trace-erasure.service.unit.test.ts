// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

/**
 * Governance's reaction to trace's marked chunk (ADR-217, ARCHITECTURE §9.1), over its memory
 * OCSF rows, the in-memory process store its pushes wait in, and an in-memory event log.
 * @see modules/trace/specs/trace-removal.feature
 */
import {
  GOVERNANCE_TRACE_ERASURE_AGGREGATE_TYPE,
  GOVERNANCE_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  GOVERNANCE_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/enterprise-governance-contract";
import { InMemoryProcessStore } from "@langwatch/eventing";
import { MemoryEventing, peerSubscriberOf } from "@langwatch/eventing/testing";
import {
  TRACE_ERASURE_CHUNK_ATTEMPTS,
  TRACE_ERASURE_OWNER_DELAY_MS,
  type TraceErasureTracesMarkedEventData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { OutboxOcsfPushDelivery } from "../../features/ocsf/eventing/ocsf-push-delivery.intent.ts";
import {
  OCSF_PUSH_PROCESS_KEY,
  OCSF_PUSH_PROCESS_NAME,
  ocsfPushIntentSchema,
} from "../../features/ocsf/eventing/ocsf-push-delivery.process.ts";
import { toOcsfApiActivity } from "../../features/ocsf/rules/ocsf-v1-9-event.rules.ts";
import { OcsfPushErasureService } from "../../features/ocsf/services/ocsf-push-erasure.service.ts";
import { MemoryRollupErasureRepository } from "../../repositories/memory/memory.rollup-erasure.repository.ts";
import { GovernanceTraceErasureService } from "../governance-trace-erasure.service.ts";

const marked: TraceErasureTracesMarkedEventData = {
  requestId: "request-1",
  organizationId: "org-1",
  projectId: "project-1",
  requestedByUserId: "user-1",
  traceIds: ["trace-erased"],
  chunk: { index: 0, count: 1 },
};
const delivery = { marked, markedEventId: "event-1", deliveryAttempt: 1 };

const LEFT_AFTER_ERASURE = [
  { tenantId: "project-1", traceId: "trace-kept" },
  { tenantId: "project-2", traceId: "trace-erased" },
];
const ALL = [{ tenantId: "project-1", traceId: "trace-erased" }, ...LEFT_AFTER_ERASURE];

/** The rows while they refuse deletes, as an unreachable ClickHouse does. */
class FailingRows extends MemoryRollupErasureRepository {
  refuses = true;

  static override create(): FailingRows {
    return new FailingRows();
  }

  override async eraseTraces(input: { tenantId: string; traceIds: readonly string[] }) {
    if (this.refuses) throw new Error("ClickHouse refused the delete");
    await super.eraseTraces(input);
  }
}

const PERSON = "person-5f1c0a";

/** One event as the push queues it, naming a person as its actor and as its end user. */
function pushOf({ tenantId, traceId }: { tenantId: string; traceId: string }) {
  return {
    organizationId: "org-1",
    projectId: tenantId,
    endpointId: "endpoint-1",
    eventId: `${tenantId}/${traceId}`,
    body: toOcsfApiActivity({
      uid: `${tenantId}/${traceId}`,
      timeMs: 1,
      activityId: 2,
      severityId: 1,
      operation: "chat",
      stream: "governance",
      organizationId: "org-1",
      actor: { userUid: PERSON, email: `${PERSON}@acme.test` },
      endUserUid: PERSON,
      cost: { usd: 0.4 },
      langwatch: { trace_id: traceId },
    }),
  };
}

async function queuedPushes() {
  const processStore = InMemoryProcessStore.createForTesting();
  let clock = Date.now();
  const pushes = OcsfPushErasureService.create({ now: () => clock });
  pushes.bindOutbox(processStore);
  await OutboxOcsfPushDelivery.create(processStore).record(ALL.map(pushOf));
  return {
    pushes,
    /** Leases every queued push, as a dispatcher handing them over holds them. */
    holdAll: async ({ leaseDurationMs }: { leaseDurationMs: number }) => {
      clock += 1_000;
      await processStore.leaseDueMessages({
        now: clock,
        limit: 10,
        leaseDurationMs,
        processNames: [OCSF_PUSH_PROCESS_NAME],
      });
    },
    passTime: (ms: number) => {
      clock += ms;
    },
    queued: async () => {
      const messages = await processStore.findMessagesByRef({
        ref: {
          processName: OCSF_PUSH_PROCESS_NAME,
          projectId: "org-1",
          processKey: OCSF_PUSH_PROCESS_KEY,
        },
      });
      return messages.map(({ payload }) => ocsfPushIntentSchema.parse(payload));
    },
  };
}

async function seeded({
  rows = MemoryRollupErasureRepository.create(),
}: { rows?: MemoryRollupErasureRepository } = {}) {
  rows.traceRows.push(...ALL);

  const eventing = MemoryEventing.create();
  const outbox = await queuedPushes();
  const service = GovernanceTraceErasureService.create({ rows, pushes: outbox.pushes });
  service.connect(eventing.runtime.register(service.pipeline).commands);

  const facts = () =>
    eventing.eventsOf({
      tenantId: "project-1",
      aggregateType: GOVERNANCE_TRACE_ERASURE_AGGREGATE_TYPE,
      aggregateId: "request-1",
    });
  return { service, rows, outbox, facts };
}

const erasedFact = {
  type: GOVERNANCE_TRACE_ROWS_ERASED_EVENT_TYPE,
  data: {
    requestId: "request-1",
    organizationId: "org-1",
    projectId: "project-1",
    chunkIndex: 0,
    erasedTraceCount: 1,
  },
};

describe("GovernanceTraceErasureService", () => {
  describe("when trace marks a chunk of a project's traces", () => {
    /** @scenario The background job erases the trace's rows from storage */
    it("leaves no OCSF event of them, keeps every other, and records the chunk", async () => {
      const { service, rows, facts } = await seeded();

      await service.eraseMarkedTraces(delivery);

      expect(rows.traceRows).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });

    it("changes nothing and records no second fact when the chunk is delivered again", async () => {
      const { service, rows, facts } = await seeded();
      await service.eraseMarkedTraces(delivery);

      await service.eraseMarkedTraces(delivery);

      expect(rows.traceRows).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });
  });

  describe("when pushes of the trace still wait in the outbox", () => {
    /** @scenario The erasure job clears the person from queued OCSF pushes */
    it("leaves the person in none of them, and changes nothing else", async () => {
      const { service, outbox } = await seeded();
      const [erased, ...others] = await outbox.queued();
      expect(JSON.stringify(erased)).toContain(PERSON);

      await service.eraseMarkedTraces(delivery);

      const afterFirst = await outbox.queued();
      const [cleared, ...left] = afterFirst;
      expect(left).toEqual(others);
      expect(JSON.stringify(cleared)).not.toContain(PERSON);
      expect(cleared).toEqual({
        ...erased,
        body: {
          ...erased?.body,
          actor: {},
          unmapped: { langwatch: { trace_id: "trace-erased", cost_usd: 0.4 } },
        },
      });

      await service.eraseMarkedTraces(delivery);
      expect(await outbox.queued()).toEqual(afterFirst);
    });

    it("throws while one is being handed over, and finishes once that is over", async () => {
      const { service, outbox, facts } = await seeded();
      await outbox.holdAll({ leaseDurationMs: 60_000 });

      await expect(service.eraseMarkedTraces(delivery)).rejects.toThrow(/still being pushed/);
      expect(await facts()).toEqual([]);

      outbox.passTime(60_001);
      await service.eraseMarkedTraces({ ...delivery, deliveryAttempt: 2 });
      expect(await facts()).toMatchObject([erasedFact]);
    });
  });

  describe("when a retry marks the chunk for other owners only", () => {
    it("erases nothing and records nothing", async () => {
      const { service, rows, facts } = await seeded();

      await service.eraseMarkedTraces({
        ...delivery,
        marked: { ...marked, owners: ["someone-else"] },
      });

      expect(rows.traceRows).toEqual(ALL);
      expect(await facts()).toEqual([]);
    });
  });

  describe("when the delete fails with retries left", () => {
    it("throws and records nothing, and the retry finishes the chunk", async () => {
      const rows = FailingRows.create();
      const { service, facts } = await seeded({ rows });

      await expect(service.eraseMarkedTraces(delivery)).rejects.toThrow(
        "ClickHouse refused the delete",
      );
      expect(rows.traceRows).toEqual(ALL);
      expect(await facts()).toEqual([]);

      rows.refuses = false;
      await service.eraseMarkedTraces({ ...delivery, deliveryAttempt: 2 });

      expect(rows.traceRows).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });
  });

  describe("when the delete fails on the last delivery", () => {
    it("records the chunk failed with the reason", async () => {
      const { service, facts } = await seeded({ rows: FailingRows.create() });

      await service.eraseMarkedTraces({
        ...delivery,
        deliveryAttempt: TRACE_ERASURE_CHUNK_ATTEMPTS,
      });

      expect(await facts()).toMatchObject([
        {
          type: GOVERNANCE_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
          data: {
            requestId: "request-1",
            organizationId: "org-1",
            projectId: "project-1",
            chunkIndex: 0,
            traceIds: ["trace-erased"],
            markedEventId: "event-1",
            reason: "ClickHouse refused the delete",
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
