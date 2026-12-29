/**
 * Coding Agent's reaction to trace's marked chunk (ADR-217, ARCHITECTURE §9.1), over its memory
 * rows, its own session pipeline and an in-memory event log.
 * @see modules/trace/specs/trace-removal.feature
 */
import {
  CODING_AGENT_TRACE_ERASURE_AGGREGATE_TYPE,
  CODING_AGENT_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
  CODING_AGENT_TRACE_ROWS_ERASED_EVENT_TYPE,
  SPAN_FACTS_CONTRIBUTED_EVENT_TYPE,
} from "@langwatch/coding-agent-contract";
import { MemoryEventing, peerSubscriberOf } from "@langwatch/eventing/testing";
import {
  TRACE_ERASURE_CHUNK_ATTEMPTS,
  TRACE_ERASURE_OWNER_DELAY_MS,
  type TraceErasureTracesMarkedEventData,
} from "@langwatch/trace-contract";
import { describe, expect, it, vi } from "vitest";

import {
  inertReceivedFacts,
  TestModelProviderService,
} from "../../__tests__/fixtures/coding-agent-processing.fixture.ts";
import { createTestProjects, TestClock } from "../../__tests__/fixtures/coding-agent.fixture.ts";
import { ClaudeAnswersTraceCanonicalisation } from "../../__tests__/fixtures/trace-canonicalisation.fixture.ts";
import { EventingCodingAgentProcessingAdapter } from "../../eventing/coding-agent-processing.pipeline.ts";
import { codingAgentTraceSessionsFoundEventSchema } from "../../eventing/coding-agent-trace-erasure.pipeline.ts";
import { MemoryCodingAgentSessionEventRepository } from "../../repositories/memory/memory.coding-agent-session-event.repository.ts";
import { MemoryCodingAgentSessionRepository } from "../../repositories/memory/memory.coding-agent-session.repository.ts";
import { MemoryCodingAgentTraceSessionRepository } from "../../repositories/memory/memory.coding-agent-trace-session.repository.ts";
import { MemoryCodingAgentDatabase } from "../../repositories/memory/memory.coding-agent.database.ts";
import { MemoryCodingAgentSessionFoldCacheRepository } from "../../repositories/memory/memory.coding-agent.repositories.ts";
import { MemorySessionContextMemoRepository } from "../../repositories/memory/memory.session-context-memo.repository.ts";
import { MemorySessionMetricSeriesRepository } from "../../repositories/memory/memory.session-metric-series.repository.ts";
import { OtelCodingAgentCostMetricsService } from "../coding-agent-cost-metrics.service.ts";
import { CodingAgentProjectionPersistenceService } from "../coding-agent-projection-persistence.service.ts";
import { CodingAgentTraceErasureService } from "../coding-agent-trace-erasure.service.ts";

const STARTED_AT = Date.UTC(2026, 7, 20, 11);

const marked: TraceErasureTracesMarkedEventData = {
  requestId: "request-1",
  organizationId: "org-1",
  projectId: "project-1",
  requestedByUserId: "user-1",
  traceIds: ["trace-erased"],
  chunk: { index: 0, count: 1 },
};
const delivery = { marked, markedEventId: "event-1", deliveryAttempt: 1 };

/** One model call per trace: a session of two traces, one of the erased trace alone, two others. */
const CALLS = [
  { projectId: "project-1", sessionId: "mixed", traceId: "trace-erased", outputTokens: 5 },
  { projectId: "project-1", sessionId: "mixed", traceId: "trace-kept", outputTokens: 70 },
  { projectId: "project-1", sessionId: "kept", traceId: "trace-of-kept", outputTokens: 9 },
  { projectId: "project-2", sessionId: "mixed", traceId: "trace-erased", outputTokens: 5 },
] as const;

const ALL = {
  sessions: [
    "project-1/kept [trace-of-kept] 9 tokens",
    "project-1/mixed [trace-erased,trace-kept] 75 tokens",
    "project-2/mixed [trace-erased] 5 tokens",
  ],
  traces: [
    "project-1/trace-erased",
    "project-1/trace-kept",
    "project-1/trace-of-kept",
    "project-2/trace-erased",
  ],
  events: [
    "project-1/trace-erased",
    "project-1/trace-kept",
    "project-1/trace-of-kept",
    "project-2/trace-erased",
  ],
};
const LEFT_AFTER_ERASURE = {
  sessions: [
    "project-1/kept [trace-of-kept] 9 tokens",
    "project-1/mixed [trace-kept] 70 tokens",
    "project-2/mixed [trace-erased] 5 tokens",
  ],
  traces: ["project-1/trace-kept", "project-1/trace-of-kept", "project-2/trace-erased"],
  events: ["project-1/trace-kept", "project-1/trace-of-kept", "project-2/trace-erased"],
};

/** The per-trace rows while they refuse deletes, as an unreachable ClickHouse does. */
class FailingTraceSessions extends MemoryCodingAgentTraceSessionRepository {
  refuses = true;

  static override create(memory: MemoryCodingAgentDatabase): FailingTraceSessions {
    return new FailingTraceSessions(memory);
  }

  override async eraseTraces(input: { tenantId: string; traceIds: readonly string[] }) {
    if (this.refuses) throw new Error("ClickHouse refused the delete");
    await super.eraseTraces(input);
  }
}

/** Session rows whose deletes ClickHouse still runs once a rebuild asked for them. */
class SlowSessionDeletes extends MemoryCodingAgentTraceSessionRepository {
  deleting = false;

  static override create(memory: MemoryCodingAgentDatabase): SlowSessionDeletes {
    return new SlowSessionDeletes(memory);
  }

  override async settleSessionDeletes() {
    if (this.deleting) throw Object.assign(new Error("Still deleting"), { waiting: true });
  }
}

/** The calls received through coding_agent_processing, and the erasure over the same log. */
async function received({
  memory = MemoryCodingAgentDatabase.create(),
  traceSessions = MemoryCodingAgentTraceSessionRepository.create(memory),
  erased = [],
}: {
  memory?: MemoryCodingAgentDatabase;
  traceSessions?: MemoryCodingAgentTraceSessionRepository;
  /** The traces of project-1 deleted forever before their calls arrive. */
  erased?: readonly string[];
} = {}) {
  const eventing = MemoryEventing.create();
  const processing = EventingCodingAgentProcessingAdapter.create({
    traceCanonicalisation: ClaudeAnswersTraceCanonicalisation.create(),
    modelProviders: new TestModelProviderService(),
    costMetrics: OtelCodingAgentCostMetricsService.create(),
    projections: CodingAgentProjectionPersistenceService.create({
      sessions: MemoryCodingAgentSessionRepository.create(memory),
      traceSessions,
      metricSeries: MemorySessionMetricSeriesRepository.create(memory),
      sessionEvents: MemoryCodingAgentSessionEventRepository.create(memory),
    }),
    projects: createTestProjects(),
    clock: new TestClock(),
    defaultRetentionDays: () => 49,
    sessionContextMemo: MemorySessionContextMemoRepository.create(),
    sessionFoldCache: MemoryCodingAgentSessionFoldCacheRepository.create(),
    receivedFacts: inertReceivedFacts,
    erasedTraces: {
      findErasedTraceIds: async ({ projectId, traceIds }) =>
        projectId === "project-1" ? traceIds.filter((traceId) => erased.includes(traceId)) : [],
    },
  }).build();
  const { contributeSpanFacts } = eventing.runtime.register(processing).commands;
  if (!contributeSpanFacts) throw new Error("The pipeline has no contributeSpanFacts command");
  const service = CodingAgentTraceErasureService.create({
    rows: traceSessions,
    retention: { resolve: () => Promise.resolve(null) },
  });
  const sessionEvents = eventing.ownEventStore(processing.metadata);
  service.bindSessionEvents(sessionEvents);
  service.bindErasureEvents(eventing.ownEventStore(service.pipeline.metadata));
  service.connect(eventing.runtime.register(service.pipeline).commands);

  for (const [index, call] of CALLS.entries()) {
    const at = STARTED_AT + index * 1_000;
    await contributeSpanFacts.send({
      tenantId: call.projectId,
      sessionId: call.sessionId,
      sessionKeySource: "provider",
      agent: "claude_code",
      occurredAt: at,
      traceId: call.traceId,
      spanId: `span-${index}`,
      name: "claude_code.llm_request",
      startTimeUnixMs: at,
      endTimeUnixMs: at + 500,
      statusCode: 0,
      facts: { input_tokens: 10, output_tokens: call.outputTokens },
      scopeName: "com.anthropic.claude_code.tracing",
    });
  }

  const left = async () => {
    const streams = await Promise.all(
      [
        { tenantId: "project-1", aggregateId: "mixed" },
        { tenantId: "project-1", aggregateId: "kept" },
        { tenantId: "project-2", aggregateId: "mixed" },
      ].map((stream) =>
        eventing.eventsOf({ ...stream, aggregateType: processing.metadata.aggregateType }),
      ),
    );
    return {
      sessions: [...memory.sessions.values()]
        .map(
          ({ row }) =>
            `${row.tenantId}/${row.sessionId} [${row.traceIds.join()}] ${row.outputTokens} tokens`,
        )
        .toSorted(),
      traces: [...memory.traceSessions.values()].map((row) => `${row.tenantId}/${row.traceId}`),
      events: streams.flat().map((event) => {
        const call = CALLS.find(({ traceId }) => JSON.stringify(event.data).includes(traceId));
        return `${event.tenantId}/${call?.traceId}`;
      }),
    };
  };
  const recorded = () =>
    eventing.eventsOf({
      tenantId: "project-1",
      aggregateType: CODING_AGENT_TRACE_ERASURE_AGGREGATE_TYPE,
      aggregateId: "request-1",
    });
  const isFound = (event: unknown) => codingAgentTraceSessionsFoundEventSchema.validate(event);
  const session = (sessionId: string) => ({
    tenantId: "project-1",
    aggregateType: processing.metadata.aggregateType,
    aggregateId: sessionId,
  });
  return {
    service,
    sessionEvents,
    left,
    facts: async () => (await recorded()).filter((event) => !isFound(event)),
    found: async () => (await recorded()).filter(isFound),
    /** Stores a span's event whose projection was refused: the log holds it and no row does. */
    storeUnprojected: ({ sessionId, traceId }: { sessionId: string; traceId: string }) =>
      eventing.seedEvent({
        ...session(sessionId),
        id: `${sessionId}-${traceId}`,
        type: SPAN_FACTS_CONTRIBUTED_EVENT_TYPE,
        data: { sessionId, traceId, facts: { prompt: "personal data" } },
      }),
    tracesOf: async (sessionId: string) =>
      (await eventing.eventsOf(session(sessionId))).map(({ data }) =>
        Reflect.get(Object(data), "traceId"),
      ),
  };
}

const erasedFact = {
  type: CODING_AGENT_TRACE_ROWS_ERASED_EVENT_TYPE,
  data: {
    requestId: "request-1",
    organizationId: "org-1",
    projectId: "project-1",
    chunkIndex: 0,
    erasedTraceCount: 1,
  },
};

describe("CodingAgentTraceErasureService", () => {
  describe("when trace marks a chunk of a project's traces", () => {
    /** @scenario The background job erases the trace's rows from storage */
    it("erases their rows and events, rebuilds their session without them, then records the chunk", async () => {
      const { service, left, facts } = await received();
      expect(await left()).toEqual(ALL);

      await service.eraseMarkedTraces(delivery);

      expect(await left()).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });

    it("deletes a session that held only the erased traces", async () => {
      const { service, left } = await received();

      await service.eraseMarkedTraces({
        ...delivery,
        marked: { ...marked, traceIds: ["trace-of-kept"] },
      });

      expect(await left()).toEqual({
        sessions: [ALL.sessions[1], ALL.sessions[2]],
        traces: ["project-1/trace-erased", "project-1/trace-kept", "project-2/trace-erased"],
        events: ["project-1/trace-erased", "project-1/trace-kept", "project-2/trace-erased"],
      });
    });

    it("touches no session when the traces belong to none, and records the chunk", async () => {
      const { service, left, facts } = await received();

      await service.eraseMarkedTraces({
        ...delivery,
        marked: { ...marked, traceIds: ["trace-of-no-session"] },
      });

      expect(await left()).toEqual(ALL);
      expect(await facts()).toMatchObject([erasedFact]);
    });

    it("changes nothing and records no second fact when the chunk is delivered again", async () => {
      const { service, left, facts } = await received();
      await service.eraseMarkedTraces(delivery);

      await service.eraseMarkedTraces(delivery);

      expect(await left()).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });
  });

  describe("given an event was stored and its projection was refused", () => {
    /** @scenario An owner's stored event is erased although its projection was refused */
    it("erases the event of a session no row ties to the trace", async () => {
      const { service, facts, storeUnprojected, tracesOf } = await received();
      await storeUnprojected({ sessionId: "unprojected", traceId: "trace-erased" });
      await storeUnprojected({ sessionId: "unprojected-kept", traceId: "trace-kept" });

      await service.eraseMarkedTraces(delivery);

      expect(await tracesOf("unprojected")).toEqual([]);
      expect(await tracesOf("unprojected-kept")).toEqual(["trace-kept"]);
      expect(await facts()).toMatchObject([erasedFact]);
    });

    /** @scenario A retry still finds what an earlier attempt erased the events of */
    it("rebuilds the session on a retry, once its event is gone", async () => {
      const memory = MemoryCodingAgentDatabase.create();
      const traceSessions = FailingTraceSessions.create(memory);
      const { service, facts, found, left, storeUnprojected } = await received({
        memory,
        traceSessions,
      });
      await storeUnprojected({ sessionId: "kept", traceId: "trace-refused" });
      const refused = { ...delivery, marked: { ...marked, traceIds: ["trace-refused"] } };
      await expect(service.eraseMarkedTraces(refused)).rejects.toThrow(
        "ClickHouse refused the delete",
      );
      expect(await found()).toMatchObject([{ data: { chunkIndex: 0, sessionIds: ["kept"] } }]);

      memory.sessions.clear();
      traceSessions.refuses = false;
      await service.eraseMarkedTraces({ ...refused, deliveryAttempt: 2 });

      expect((await left()).sessions).toEqual([ALL.sessions[0]]);
      expect(await found()).toHaveLength(1);
      expect(await facts()).toMatchObject([erasedFact]);
    });
  });

  describe("when the log still answers the erased events after their delete", () => {
    /** @scenario A rebuilt run or session holds nothing of the erased traces while a replica is behind */
    it("rebuilds the sessions without them", async () => {
      const { service, sessionEvents, left } = await received();
      vi.spyOn(sessionEvents, "erase").mockResolvedValue(undefined);

      await service.eraseMarkedTraces(delivery);

      expect((await left()).events).toEqual(ALL.events);
      expect((await left()).sessions).toEqual(LEFT_AFTER_ERASURE.sessions);
    });
  });

  describe("when a retry marks the chunk for other owners only", () => {
    it("erases nothing and records nothing", async () => {
      const { service, left, facts } = await received();

      await service.eraseMarkedTraces({
        ...delivery,
        marked: { ...marked, owners: ["someone-else"] },
      });

      expect(await left()).toEqual(ALL);
      expect(await facts()).toEqual([]);
    });
  });

  describe("when the process holds no event store that erases", () => {
    it("throws and keeps the rows rather than recording erased", async () => {
      const { service, left, facts } = await received();
      service.bindSessionEvents(undefined);

      await expect(service.eraseMarkedTraces(delivery)).rejects.toThrow(/event store that erases/);

      expect(await left()).toEqual(ALL);
      expect(await facts()).toEqual([]);
    });
  });

  describe("when a session's old row is still being deleted", () => {
    /** @scenario A session whose old row takes long to delete makes the erasure wait */
    it("waits on the last delivery too, records no failure and finishes later", async () => {
      const memory = MemoryCodingAgentDatabase.create();
      const traceSessions = SlowSessionDeletes.create(memory);
      const { service, sessionEvents, left, facts } = await received({ memory, traceSessions });
      vi.spyOn(sessionEvents, "rebuild").mockImplementationOnce(async () => {
        traceSessions.deleting = true;
        throw new Error("The rebuild stopped draining");
      });
      const last = { ...delivery, deliveryAttempt: TRACE_ERASURE_CHUNK_ATTEMPTS };

      await expect(service.eraseMarkedTraces(last)).rejects.toMatchObject({ waiting: true });

      expect(await facts()).toEqual([]);
      traceSessions.deleting = false;
      await service.eraseMarkedTraces(last);
      expect(await left()).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });
  });

  describe("when the delete fails with retries left", () => {
    it("throws and records nothing, and the retry still finds the sessions to finish", async () => {
      const memory = MemoryCodingAgentDatabase.create();
      const traceSessions = FailingTraceSessions.create(memory);
      const { service, left, facts } = await received({ memory, traceSessions });

      await expect(service.eraseMarkedTraces(delivery)).rejects.toThrow(
        "ClickHouse refused the delete",
      );
      expect(await left()).toEqual({ ...LEFT_AFTER_ERASURE, traces: ALL.traces });
      expect(await facts()).toEqual([]);

      traceSessions.refuses = false;
      await service.eraseMarkedTraces({ ...delivery, deliveryAttempt: 2 });

      expect(await left()).toEqual(LEFT_AFTER_ERASURE);
      expect(await facts()).toMatchObject([erasedFact]);
    });
  });

  describe("when the delete fails on the last delivery", () => {
    it("records the chunk failed with the reason", async () => {
      const memory = MemoryCodingAgentDatabase.create();
      const { service, facts } = await received({
        memory,
        traceSessions: FailingTraceSessions.create(memory),
      });

      await service.eraseMarkedTraces({
        ...delivery,
        deliveryAttempt: TRACE_ERASURE_CHUNK_ATTEMPTS,
      });

      expect(await facts()).toMatchObject([
        {
          type: CODING_AGENT_TRACE_ROWS_ERASE_FAILED_EVENT_TYPE,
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

  describe("when a call of a deleted trace arrives after the erasure", () => {
    /** @scenario Another owner's late event of a deleted trace is not written */
    it("stores its event nowhere and folds the session without it", async () => {
      const { left } = await received({ erased: marked.traceIds });

      expect(await left()).toEqual(LEFT_AFTER_ERASURE);
    });
  });

  describe("when trace's marked chunk is scheduled", () => {
    /** @scenario The erasure starts only once every process knows of it */
    it("runs 60 seconds later, when every process knows of the mark", async () => {
      const {
        service: { pipeline },
      } = await received();

      expect(peerSubscriberOf({ pipeline, name: "eraseTraceRows" }).options?.delay).toBe(
        TRACE_ERASURE_OWNER_DELAY_MS,
      );
    });
  });
});
