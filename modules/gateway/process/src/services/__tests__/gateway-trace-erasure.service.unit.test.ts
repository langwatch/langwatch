/**
 * The gateway's reaction to trace's marked chunk (ADR-217, ARCHITECTURE §9.1), over its memory
 * realtime sessions and spend rows and an in-memory event log.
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

import {
  GATEWAY_SPEND_AGGREGATE_TYPE,
  GATEWAY_SPEND_PIPELINE_NAME,
} from "../../eventing/gateway-spend-commands.process.ts";
import { EventingGatewaySpendAdapter } from "../../eventing/gateway-spend.pipeline.ts";
import { GatewayRealtimeSessionErasureSweepService } from "../../features/realtime-session/services/gateway-realtime-session-erasure-sweep.service.ts";
import { MemoryGatewayRealtimeSessionRepository } from "../../repositories/memory/memory.gateway-realtime-session.repository.ts";
import { MemoryGatewaySpendEventsRepository } from "../../repositories/memory/memory.gateway-spend-events.repository.ts";
import { EMPTY_SPEND_USAGE } from "../../rules/gateway-spend-projection.rules.ts";
import { GatewaySpendErasureService } from "../gateway-spend-erasure.service.ts";
import { GatewayTraceErasureService } from "../gateway-trace-erasure.service.ts";
import {
  admission,
  confirmation,
  REQUEST_COST_NANO_USD,
} from "./support/gateway-spend-request.fixture.ts";

const marked: TraceErasureTracesMarkedEventData = {
  requestId: "request-1",
  organizationId: "org-1",
  projectId: "project-1",
  requestedByUserId: "user-1",
  traceIds: ["trace-erased"],
  chunk: { index: 1, count: 2 },
};
const delivery = { marked, markedEventId: "event-1", deliveryAttempt: 1 };

const SPENT_AT = Date.UTC(2026, 11, 2, 12);
const spendRow = ({
  tenantId = "project-1",
  requestId,
  traceId,
  endUserId,
}: {
  tenantId?: string;
  requestId: string;
  traceId: string;
  endUserId?: string;
}) =>
  `${tenantId} ${requestId} ${traceId} confirmed ${REQUEST_COST_NANO_USD} ` +
  (endUserId
    ? `[${endUserId}] [${JSON.stringify({ user: endUserId })}] [customer:${endUserId}]`
    : "[] [] []");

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
class FailingSessions extends MemoryGatewayRealtimeSessionRepository {
  refuses = true;

  static override create(): FailingSessions {
    return new FailingSessions({});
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
  const spendRows = MemoryGatewaySpendEventsRepository.create();
  const evicted: string[] = [];
  const spendPipeline = eventing.runtime.register(
    EventingGatewaySpendAdapter.create({ spendEvents: spendRows }).buildProcessing(),
  );
  const spend = GatewaySpendErasureService.create({
    rows: spendRows,
    foldCache: { evict: async ({ gatewayRequestIds }) => void evicted.push(...gatewayRequestIds) },
  });
  spend.bindSpendEvents(
    eventing.ownEventStore({
      name: GATEWAY_SPEND_PIPELINE_NAME,
      aggregateType: GATEWAY_SPEND_AGGREGATE_TYPE,
    }),
  );
  const charge = async (request: { requestId: string; traceId: string; tenantId?: string }) => {
    const charged = { tenantId: "project-1", endUserId: "end-user-1", at: SPENT_AT, ...request };
    await spendPipeline.commands.admitSpend?.send(admission(charged));
    await spendPipeline.commands.confirmSpend?.send(confirmation(charged));
  };
  const spent = () =>
    spendRows
      .latestRows()
      .map(
        (row) =>
          `${row.tenantId} ${row.gatewayRequestId} ${row.traceId} ${row.status} ` +
          `${row.costNanoUsd} [${row.endUserId}] [${row.metadata}] [${row.labels.join()}]`,
      )
      .toSorted();
  const spendEvents = async (requestId: string) =>
    (
      await eventing.eventsOf({
        tenantId: "project-1",
        aggregateType: GATEWAY_SPEND_AGGREGATE_TYPE,
        aggregateId: requestId,
      })
    ).length;
  const service = GatewayTraceErasureService.create({ sessions, spend });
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
  return { service, sessions, left, facts, charge, spend, spendRows, spent, spendEvents, evicted };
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

  describe("when the traces' requests were billed to an end user", () => {
    const requests = [
      { requestId: "request-a", traceId: "trace-erased" },
      { requestId: "request-b", traceId: "trace-kept" },
      { tenantId: "project-2", requestId: "request-c", traceId: "trace-erased" },
    ];
    const cleared = [
      spendRow(requests[0]!),
      spendRow({ ...requests[1]!, endUserId: "end-user-1" }),
      spendRow({ ...requests[2]!, endUserId: "end-user-1" }),
    ];

    /** @scenario The erasure job clears the end user from the gateway's spend and keeps the amounts */
    it("clears that trace's rows and events only, and keeps every amount", async () => {
      const { service, charge, spent, spendEvents, facts } = await seeded();
      for (const request of requests) await charge(request);
      expect(spent()).toEqual(
        requests.map((request) => spendRow({ ...request, endUserId: "end-user-1" })),
      );

      await service.eraseMarkedTraces(delivery);

      expect(spent()).toEqual(cleared);
      expect(await spendEvents("request-a")).toBe(0);
      expect(await spendEvents("request-b")).toBe(2);
      expect(await facts()).toMatchObject([erasedFact]);
    });

    /** @scenario Erasing the gateway's spend a second time changes nothing */
    it("changes nothing when the chunk is delivered again", async () => {
      const { service, charge, spent } = await seeded();
      for (const request of requests) await charge(request);
      await service.eraseMarkedTraces(delivery);

      await service.eraseMarkedTraces(delivery);

      expect(spent()).toEqual(cleared);
    });
  });

  describe("when a voice call was still open at the erasure", () => {
    /** @scenario The erasure sweep clears the end user from the spend of a call that closed later */
    it("clears the spend it billed after the erasure once the call has closed", async () => {
      const { service, sessions, charge, spend, spendRows, spent } = await seeded();
      await service.eraseMarkedTraces(delivery);
      const closedAt = fromDate(new Date("2026-12-02T12:00:00.000Z"));
      await sessions.recordReport({
        report: {
          sessionId: "session-open",
          projectId: "project-1",
          reportKey: "response-1",
          model: "gpt-realtime",
          usage: EMPTY_SPEND_USAGE,
          costNanoUsd: REQUEST_COST_NANO_USD,
          recordedAt: closedAt,
        },
      });
      await charge({ requestId: "session-open.response-1", traceId: "" });
      await charge({ requestId: "session-open", traceId: "" });
      await charge({ requestId: "session-kept", traceId: "" });
      const before = spendRows.latestRows().map((row) => row.costNanoUsd);
      await sessions.close({
        sessionId: "session-open",
        projectId: "project-1",
        closedAt,
        closeReason: "post-call report",
        settledCostNanoUsd: REQUEST_COST_NANO_USD,
      });
      const sweepAfter = (minutes: number) =>
        GatewayRealtimeSessionErasureSweepService.create({
          sessions,
          spend,
          now: () => closedAt.add({ minutes }),
        }).sweep();

      expect(await sweepAfter(30)).toEqual({ cleared: 0, deleted: 0 });
      expect(await sweepAfter(90)).toEqual({ cleared: 2, deleted: 0 });
      expect(await sweepAfter(150)).toEqual({ cleared: 0, deleted: 0 });

      expect(spent()).toEqual([
        spendRow({ requestId: "session-kept", traceId: "", endUserId: "end-user-1" }),
        spendRow({ requestId: "session-open", traceId: "" }),
        spendRow({ requestId: "session-open.response-1", traceId: "" }),
      ]);
      expect(spendRows.latestRows().map((row) => row.costNanoUsd)).toEqual(before);
    });
  });

  describe("when a sweep was cut short after the row of a closed call was cleared", () => {
    /** @scenario A sweep that was cut short still evicts the cached spend of a closed call */
    it("evicts the request's cached fold state on the next sweep", async () => {
      const { service, sessions, charge, spend, spendRows, evicted } = await seeded();
      await service.eraseMarkedTraces(delivery);
      const closedAt = fromDate(new Date("2026-12-02T12:00:00.000Z"));
      await charge({ requestId: "session-open", traceId: "" });
      await sessions.close({
        sessionId: "session-open",
        projectId: "project-1",
        closedAt,
        closeReason: "post-call report",
        settledCostNanoUsd: REQUEST_COST_NANO_USD,
      });
      await spendRows.clearCallerData({
        tenantId: "project-1",
        gatewayRequestIds: ["session-open"],
      });
      const now = () => closedAt.add({ minutes: 90 });

      const swept = await GatewayRealtimeSessionErasureSweepService.create({
        sessions,
        spend,
        now,
      }).sweep();

      expect(swept.cleared).toBe(0);
      expect(evicted).toContain("session-open");
    });
  });

  describe("when a sweep meets a project whose spend is still being deleted", () => {
    /** @scenario A sweep goes on past a project whose spend is still being deleted */
    it("clears the other projects, deletes old tombstones, then throws", async () => {
      const running = Object.assign(new Error("still runs"), {
        name: "ClickHouseMutationRunningError",
        retryAfterMs: 15_000,
      });
      const refused = new Error("ClickHouse refused the delete");
      const sweepOver = async (answers: Record<string, Error | undefined>) => {
        const asked: string[] = [];
        let deletes = 0;
        const sweep = GatewayRealtimeSessionErasureSweepService.create({
          sessions: {
            findErasedSpendRecords: async () =>
              Object.keys(answers).map((projectId) => ({
                sessionId: `session-${projectId}`,
                projectId,
                gatewayRequestIds: [`session-${projectId}`],
              })),
            deleteErasedEndedBefore: async () => {
              deletes += 1;
              return 0;
            },
          },
          spend: {
            eraseRequests: async ({ tenantId }) => {
              asked.push(tenantId);
              const failure = answers[tenantId];
              if (failure) throw failure;
              return 1;
            },
          },
        }).sweep();
        const thrown = await sweep.then(
          () => undefined,
          (error: unknown) => error,
        );
        return { asked, deletes, thrown };
      };

      expect(await sweepOver({ "project-1": running, "project-2": undefined })).toEqual({
        asked: ["project-1", "project-2"],
        deletes: 1,
        thrown: running,
      });
      const { thrown } = await sweepOver({ "project-1": running, "project-2": refused });
      expect(thrown).toBe(refused);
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
      const sessions = FailingSessions.create();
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
      const { service, facts } = await seeded({ sessions: FailingSessions.create() });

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
