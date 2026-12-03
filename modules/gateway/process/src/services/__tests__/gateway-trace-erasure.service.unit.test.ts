/**
 * The gateway's reaction to trace's marked chunk (ADR-217, ARCHITECTURE §9.1).
 * @see modules/trace/specs/trace-removal.feature
 */
import type { EventingCommandSender } from "@langwatch/eventing";
import { fromDate } from "@langwatch/time";
import {
  TRACE_ERASURE_CHUNK_ATTEMPTS,
  type TraceErasureTracesMarkedEventData,
} from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import type {
  RecordGatewayTraceRowsEraseFailedCommandData,
  RecordGatewayTraceRowsErasedCommandData,
} from "../../eventing/gateway-trace-erasure.pipeline.ts";
import type { GatewayRealtimeSessionRepository } from "../../repositories/gateway-realtime-session.repository.ts";
import { MemoryGatewayRealtimeSessionRepository } from "../../repositories/memory/memory.gateway-realtime-session.repository.ts";
import { GatewayTraceErasureService } from "../gateway-trace-erasure.service.ts";

type ConstructorDeps = Pick<GatewayRealtimeSessionRepository, "eraseTraces">;

async function seeded() {
  const repository = MemoryGatewayRealtimeSessionRepository.create();
  for (const [id, projectId, traceId] of [
    ["session-open", "project-1", "trace-erased"],
    ["session-settled", "project-1", "trace-erased"],
    ["session-kept", "project-1", "trace-kept"],
    ["session-other-project", "project-2", "trace-erased"],
  ] as const) {
    await repository.reserve({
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
  await repository.release({
    sessionId: "session-settled",
    projectId: "project-1",
    status: "CLOSED",
    closeReason: "reported",
  });
  const left = () =>
    [...repository.rows.values()]
      .map((row) => `${row.id} ${row.status} ${row.traceId} ${row.endUserId}`)
      .toSorted();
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

function connected(sessions: ConstructorDeps) {
  const erased: RecordGatewayTraceRowsErasedCommandData[] = [];
  const failed: RecordGatewayTraceRowsEraseFailedCommandData[] = [];
  const service = GatewayTraceErasureService.create({ sessions });
  service.connect({
    recordTraceRowsErased: recorder(erased),
    recordTraceRowsEraseFailed: recorder(failed),
  });
  return { service, erased, failed };
}

const refusing: ConstructorDeps = {
  eraseTraces: async () => {
    throw new Error("Postgres refused the delete");
  },
};

/** Both are tombstones; the open one keeps its end user until it settles (ADR-217 §10). */
const LEFT_AFTER_ERASURE = [
  "session-kept OPEN trace-kept end-user-1",
  "session-open OPEN null end-user-1",
  "session-other-project OPEN trace-erased end-user-1",
  "session-settled CLOSED null null",
];

describe("GatewayTraceErasureService", () => {
  describe("when trace marks a chunk of a project's traces", () => {
    /** @scenario The erasure job erases the traces' annotations, pins, sent alerts and voice sessions */
    it("erases that project's realtime voice sessions of those traces, then records the chunk", async () => {
      const { repository, left } = await seeded();
      const { service, erased, failed } = connected(repository);

      await service.eraseMarkedTraces(delivery);

      expect(left()).toEqual(LEFT_AFTER_ERASURE);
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

      expect(left()).toEqual(LEFT_AFTER_ERASURE);
    });

    it("drops the open session's end user once it settles, and the sweep deletes the tombstones", async () => {
      const { repository, left } = await seeded();
      const { service } = connected(repository);
      await service.eraseMarkedTraces(delivery);

      await repository.close({
        sessionId: "session-open",
        projectId: "project-1",
        closedAt: fromDate(new Date("2026-12-02T12:00:00.000Z")),
        closeReason: "post-call report",
        settledCostNanoUsd: 1200,
      });

      expect(left()).toContain("session-open CLOSED null null");

      const deleted = await repository.deleteErasedEndedBefore({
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

  describe("when a retry marks the chunk only for other owners", () => {
    it("erases nothing and records nothing", async () => {
      const { repository, left } = await seeded();
      const { service, erased } = connected(repository);

      await service.eraseMarkedTraces({ ...delivery, marked: { ...marked, owners: ["trace"] } });

      expect(left()).toHaveLength(4);
      expect(left()).toContain("session-open OPEN trace-erased end-user-1");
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
