/**
 * The gateway's reaction to trace's marked chunk (ADR-217, ARCHITECTURE §9.1), over its memory
 * realtime sessions and an in-memory event log.
 * @see modules/trace/specs/trace-removal.feature
 */
import { MemoryEventing } from "@langwatch/eventing/testing";
import {
  GATEWAY_TRACE_ERASURE_AGGREGATE_TYPE,
  GATEWAY_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  GATEWAY_TRACE_ROWS_ERASED_EVENT_TYPE,
} from "@langwatch/gateway-contract";
import { fromDate } from "@langwatch/time";
import {
  TRACE_ERASURE_CHUNK_ATTEMPTS,
  type TraceErasureTracesMarkedEventData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { MemoryGatewayRealtimeSessionRepository } from "../../repositories/memory/memory.gateway-realtime-session.repository.ts";
import { GatewayTraceErasureService } from "../gateway-trace-erasure.service.ts";

const marked: TraceErasureTracesMarkedEventData = {
  requestId: "request-1",
  organizationId: "org-1",
  projectId: "project-1",
  requestedByUserId: "user-1",
  traceIds: ["trace-erased"],
  chunk: { index: 1, count: 2 },
};
const delivery = { marked, markedEventId: "event-1", deliveryAttempt: 1 };

const ALL = [
  "session-kept OPEN trace-kept end-user-1",
  "session-open OPEN trace-erased end-user-1",
  "session-other-project OPEN trace-erased end-user-1",
  "session-settled CLOSED trace-erased end-user-1",
];
/** Both are tombstones; the open one keeps its end user until it settles (ADR-217 §10). */
const LEFT_AFTER_ERASURE = [
  "session-kept OPEN trace-kept end-user-1",
  "session-open OPEN null end-user-1",
  "session-other-project OPEN trace-erased end-user-1",
  "session-settled CLOSED null null",
];

/** The sessions while they refuse updates, as an unreachable Postgres does. */
class RefusingSessions extends MemoryGatewayRealtimeSessionRepository {
  refuses = true;

  static override create(): RefusingSessions {
    return new RefusingSessions({});
  }

  override async eraseTraces(input: { projectId: string; traceIds: readonly string[] }) {
    if (this.refuses) throw new Error("Postgres refused the delete");
    return super.eraseTraces(input);
  }
}

async function seeded({
  sessions = MemoryGatewayRealtimeSessionRepository.create(),
}: { sessions?: MemoryGatewayRealtimeSessionRepository } = {}) {
  for (const [id, projectId, traceId] of [
    ["session-open", "project-1", "trace-erased"],
    ["session-settled", "project-1", "trace-erased"],
    ["session-kept", "project-1", "trace-kept"],
    ["session-other-project", "project-2", "trace-erased"],
  ] as const) {
    await sessions.reserve({
      session: {
        id,
        projectId,
        organizationId: "org-1",
        virtualKeyId: "vk-1",
        modelProviderId: "provider-1",
        vendor: "openai",
        agentId: null,
        model: "gpt-realtime",
        traceId,
        requestedModel: null,
        kind: "realtime",
        metering: "client",
        transcriptionModel: null,
        endUserId: "end-user-1",
        credentialExpiresAt: null,
      },
      staleBefore: fromDate(new Date("2026-01-01T00:00:00.000Z")),
      closeReason: "expired",
    });
  }
  await sessions.release({
    sessionId: "session-settled",
    projectId: "project-1",
    status: "CLOSED",
    closeReason: "reported",
  });

  const eventing = MemoryEventing.create();
  const service = GatewayTraceErasureService.create({ sessions });
  service.connect(eventing.runtime.register(service.pipeline).commands);

  const left = () =>
    [...sessions.rows.values()]
      .map((row) => `${row.id} ${row.status} ${row.traceId} ${row.endUserId}`)
      .toSorted();
  const facts = () =>
    eventing.eventsOf({
      tenantId: "project-1",
      aggregateType: GATEWAY_TRACE_ERASURE_AGGREGATE_TYPE,
      aggregateId: "request-1",
    });
  return { service, sessions, left, facts };
}

const erasedFact = {
  type: GATEWAY_TRACE_ROWS_ERASED_EVENT_TYPE,
  data: {
    requestId: "request-1",
    organizationId: "org-1",
    projectId: "project-1",
    chunkIndex: 1,
    erasedTraceCount: 1,
  },
};

describe("GatewayTraceErasureService", () => {
  describe("when trace marks a chunk of a project's traces", () => {
    /** @scenario The erasure job erases the traces' annotations, pins, sent alerts and voice sessions */
    it("erases that project's realtime voice sessions of those traces, then records the chunk", async () => {
      const { service, left, facts } = await seeded();
      expect(left()).toEqual(ALL);

      await service.eraseMarkedTraces(delivery);

      expect(left()).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });

    it("changes nothing and records no second fact when the chunk is delivered again", async () => {
      const { service, left, facts } = await seeded();
      await service.eraseMarkedTraces(delivery);

      await service.eraseMarkedTraces(delivery);

      expect(left()).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });

    it("drops the open session's end user once it settles, and the sweep deletes the tombstones", async () => {
      const { service, sessions, left } = await seeded();
      await service.eraseMarkedTraces(delivery);

      await sessions.close({
        sessionId: "session-open",
        projectId: "project-1",
        closedAt: fromDate(new Date("2026-12-02T12:00:00.000Z")),
        closeReason: "post-call report",
        settledCostNanoUsd: 1200,
      });

      expect(left()).toContain("session-open CLOSED null null");

      const deleted = await sessions.deleteErasedEndedBefore({
        endedBefore: fromDate(new Date(Date.now() + 60_000)),
        limit: 10,
      });

      expect(deleted).toBe(2);
      expect(left()).toEqual([
        "session-kept OPEN trace-kept end-user-1",
        "session-other-project OPEN trace-erased end-user-1",
      ]);
    });
  });

  describe("when a retry marks the chunk for other owners only", () => {
    it("erases nothing and records nothing", async () => {
      const { service, left, facts } = await seeded();

      await service.eraseMarkedTraces({
        ...delivery,
        marked: { ...marked, owners: ["trace"] },
      });

      expect(left()).toEqual(ALL);
      expect(await facts()).toEqual([]);
    });
  });

  describe("when the delete fails with retries left", () => {
    it("throws and records nothing, and the retry finishes the chunk", async () => {
      const sessions = RefusingSessions.create();
      const { service, left, facts } = await seeded({ sessions });

      await expect(service.eraseMarkedTraces(delivery)).rejects.toThrow(
        "Postgres refused the delete",
      );
      expect(left()).toEqual(ALL);
      expect(await facts()).toEqual([]);

      sessions.refuses = false;
      await service.eraseMarkedTraces({ ...delivery, deliveryAttempt: 2 });

      expect(left()).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });
  });

  describe("when the delete fails on the last delivery", () => {
    it("records the chunk failed with the reason instead of throwing", async () => {
      const { service, facts } = await seeded({ sessions: RefusingSessions.create() });

      await service.eraseMarkedTraces({
        ...delivery,
        deliveryAttempt: TRACE_ERASURE_CHUNK_ATTEMPTS,
      });

      expect(await facts()).toMatchObject([
        {
          type: GATEWAY_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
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
});
