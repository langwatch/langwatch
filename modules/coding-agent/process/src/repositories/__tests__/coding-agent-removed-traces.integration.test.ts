/**
 * The session pages once traces of a session were archived or deleted, read through real
 * ClickHouse SQL and through the memory twin, which must answer the same.
 * @see modules/trace/specs/trace-removal.feature
 */
import { randomUUID } from "node:crypto";

import type { ClickHouseClient } from "@clickhouse/client";
import { vendorQueryClient } from "@langwatch/clickhouse-client/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createTestProjects,
  cumulativeMetricsFixture,
  ownProof,
  session,
  sessionEventRecord,
  storedTracesFixture,
  TestBillingPolicy,
  TestGithubService,
} from "../../__tests__/fixtures/coding-agent.fixture.ts";
import { NoopCodingAgentReadMetricsService } from "../../__tests__/support/coding-agent-read-metrics-noop.service.ts";
import { SESSION_SET_LIMIT } from "../../rules/coding-agent-removed-traces.rules.ts";
import type { CodingAgentClock } from "../../services/coding-agent-clock.service.ts";
import { CodingAgentFeatureService } from "../../services/coding-agent.service.ts";
import { ModelCatalogCostEstimatorService } from "../../services/model-catalog-cost-estimator.service.ts";
import {
  createTestClickHouseClient,
  testClickHouseUrl,
} from "../clickhouse/__tests__/support/clickhouse-endpoint.support.ts";
import { CODING_AGENT_ID_INDEXES } from "../clickhouse/clickhouse.coding-agent-id-indexes.database.ts";
import { CodingAgentSessionEventsClickHouseRepository } from "../clickhouse/clickhouse.coding-agent-session-event.repository.ts";
import { CodingAgentSessionClickHouseRepository } from "../clickhouse/clickhouse.coding-agent-session.repository.ts";
import { CodingAgentTraceSessionClickHouseRepository } from "../clickhouse/clickhouse.coding-agent-trace-session.repository.ts";
import { SessionMetricSeriesClickHouseRepository } from "../clickhouse/clickhouse.session-metric-series.repository.ts";
import type { CodingAgentSessionEventRepository } from "../coding-agent-session-event.repository.ts";
import type { CodingAgentSessionRepository } from "../coding-agent-session.repository.ts";
import type { CodingAgentTraceSessionRepository } from "../coding-agent-trace-session.repository.ts";
import { MemoryCodingAgentSessionEventRepository } from "../memory/memory.coding-agent-session-event.repository.ts";
import { MemoryCodingAgentSessionRepository } from "../memory/memory.coding-agent-session.repository.ts";
import { MemoryCodingAgentTraceSessionRepository } from "../memory/memory.coding-agent-trace-session.repository.ts";
import { MemoryCodingAgentDatabase } from "../memory/memory.coding-agent.database.ts";
import { MemorySessionMetricSeriesRepository } from "../memory/memory.session-metric-series.repository.ts";
import type { SessionMetricSeriesRepository } from "../session-metric-series.repository.ts";

const clickHouseUrl = testClickHouseUrl();
const tag = randomUUID();
const now = Date.now();
const start = now - 60 * 60 * 1000;
const window = { fromMs: start - 60_000, toMs: now };

type RemovalState = "archived" | "deleted" | "restored";

interface Backend {
  sessions: CodingAgentSessionRepository;
  traceSessions: CodingAgentTraceSessionRepository;
  sessionEvents: CodingAgentSessionEventRepository;
  metricSeries: SessionMetricSeriesRepository;
  remove(input: { tenantId: string; traceIds: string[]; state: RemovalState }): Promise<void>;
}

class FixedClock implements CodingAgentClock {
  nowMs(): number {
    return now;
  }
}

function memoryBackend(): Backend {
  const memory = MemoryCodingAgentDatabase.create();
  return {
    sessions: MemoryCodingAgentSessionRepository.create(memory),
    traceSessions: MemoryCodingAgentTraceSessionRepository.create(memory),
    sessionEvents: MemoryCodingAgentSessionEventRepository.create(memory),
    metricSeries: MemorySessionMetricSeriesRepository.create(memory),
    remove: async ({ tenantId, traceIds, state }) => {
      for (const traceId of traceIds) memory.recordTraceRemoval({ tenantId, traceId, state });
    },
  };
}

let removalAtMs = now;

function clickHouseBackend(client: ClickHouseClient): Backend {
  const clickhouse = vendorQueryClient({ vendor: client, indexes: CODING_AGENT_ID_INDEXES });
  const deps = { clickhouse, defaultTraceRetentionDays: 30 };
  return {
    sessions: CodingAgentSessionClickHouseRepository.create({
      ...deps,
      metrics: NoopCodingAgentReadMetricsService.create(),
      clock: new FixedClock(),
    }),
    traceSessions: CodingAgentTraceSessionClickHouseRepository.create(deps),
    sessionEvents: CodingAgentSessionEventsClickHouseRepository.create(deps),
    metricSeries: SessionMetricSeriesClickHouseRepository.create(deps),
    remove: async ({ tenantId, traceIds, state }) => {
      removalAtMs += 1;
      const at = new Date(removalAtMs).toISOString().replace("T", " ").replace("Z", "");
      await client.insert({
        table: "trace_removals",
        format: "JSONEachRow",
        values: traceIds.map((traceId) => ({
          TenantId: tenantId,
          TraceId: traceId,
          State: state,
          OccurredAt: at,
          RemovedAt: at,
          RemovedByUserId: "user",
          RequestId: randomUUID(),
          UpdatedAt: at,
        })),
      });
    },
  };
}

function serviceOver(backend: Backend): CodingAgentFeatureService {
  return CodingAgentFeatureService.create({
    sessions: backend.sessions,
    traceSessions: backend.traceSessions,
    metricSeries: backend.metricSeries,
    sessionEvents: backend.sessionEvents,
    cumulativeMetrics: cumulativeMetricsFixture(),
    storedTraces: storedTracesFixture({
      findExistingTraceIds: async ({ traceIds }) => [...traceIds],
    }),
    github: new TestGithubService(),
    projects: createTestProjects(),
    billing: new TestBillingPolicy(),
    clock: new FixedClock(),
    modelProviders: ModelCatalogCostEstimatorService.create(),
  });
}

/** One session with everything a reader could learn a removed turn from, and an event per trace. */
async function seedSession({
  backend,
  tenantId,
  sessionId,
  traceIds,
  startedAtMs = start,
  lastEventOccurredAt = startedAtMs + 10_000,
}: {
  backend: Backend;
  tenantId: string;
  sessionId: string;
  traceIds: string[];
  startedAtMs?: number;
  lastEventOccurredAt?: number;
}): Promise<void> {
  await backend.sessions.upsert(
    session({
      tenantId,
      sessionId,
      startedAtMs,
      lastEventOccurredAt,
      traceIds: traceIds.slice(0, SESSION_SET_LIMIT),
      title: "secret title",
      finalRequestId: "secret-request",
      filesTouched: ["secret.ts"],
      steps: [["secret-step", 1, false]],
      stepStartedAt: [startedAtMs],
      slashCommands: ["secret-command"],
      repositoryHost: "github.com",
      repositoryOwner: "acme",
      repositoryName: "repo",
      gitBranch: "main",
      costUsd: 2,
      inputTokens: 100,
    }),
    30,
    ["event-applied"],
  );
  await backend.traceSessions.ensure(
    traceIds.map((traceId, index) => ({
      tenantId,
      traceId,
      sessionId,
      occurredAtMs: startedAtMs + index,
    })),
    30,
  );
  await backend.sessionEvents.ensure(
    [...traceIds, ""].map((traceId, index) =>
      sessionEventRecord({
        tenantId,
        sessionId,
        recordId: `${sessionId}-${index}`,
        traceId,
        timeUnixMs: startedAtMs + index,
      }),
    ),
    30,
  );
}

let client: ClickHouseClient | undefined;

beforeAll(() => {
  if (clickHouseUrl !== null) client = createTestClickHouseClient(clickHouseUrl);
});

afterAll(async () => {
  if (client === undefined) return;
  for (const table of [
    "coding_agent_sessions",
    "coding_agent_sessions_id_index",
    "coding_agent_trace_sessions",
    "coding_agent_trace_sessions_id_index",
    "coding_agent_session_events",
    "trace_removals",
  ]) {
    await client.command({
      query: `ALTER TABLE ${table} DELETE WHERE startsWith(TenantId, {tag:String})`,
      query_params: { tag },
    });
  }
  await client.close();
});

const backends = [
  { name: "memory", isReachable: true, create: memoryBackend },
  {
    name: "clickhouse",
    isReachable: clickHouseUrl !== null,
    create: () => clickHouseBackend(client!),
  },
];

describe.each(backends)("the session pages over $name", ({ name, isReachable, create }) => {
  const tenantOf = (slug: string) => `${tag}-${name}-${slug}`;

  describe.skipIf(!isReachable)("given one of a session's two traces is archived", () => {
    /** @scenario A coding-agent session keeps the turns of its remaining traces */
    it("shows the session without the removed trace and what could describe it", async () => {
      const backend = create();
      const service = serviceOver(backend);
      const tenantId = tenantOf("partly");
      const sessionId = "session";
      await seedSession({ backend, tenantId, sessionId, traceIds: ["kept", "gone"] });
      await backend.remove({ tenantId, traceIds: ["gone"], state: "archived" });

      const found = await service.findBySessionId({ projectId: tenantId, sessionId });
      expect(found).toMatchObject({ sessionId, traceIds: ["kept"], costUsd: 2, inputTokens: 100 });

      const lists = [
        found,
        await service.findBySessionId({ projectId: tenantId, sessionId, startedAtMs: start }),
        await service.listRecent({ projectId: tenantId, ...window }),
        await backend.sessions.findManyRecentFenced({
          authorization: ownProof({ projectId: tenantId }),
          ...window,
          limit: 10,
        }),
        await service.findSessionForTrace({ projectId: tenantId, traceId: "kept" }),
        await backend.sessions.findBySessionIds({
          tenantIds: [tenantId],
          sessionIds: [sessionId],
          startedAtFromMs: 0,
        }),
      ];
      for (const answer of lists) {
        const text = JSON.stringify(answer);
        expect(text).toContain(`"sessionId":"session"`);
        expect(text).not.toMatch(/secret|gone/);
      }

      const { events } = await service.getSessionEvents({
        projectId: tenantId,
        sessionId,
        limit: 10,
      });
      expect(events.map((event) => event.traceId)).toEqual(["kept"]);
      await expect(
        service.findSessionForTrace({ projectId: tenantId, traceId: "gone" }),
      ).resolves.toBeNull();
      await expect(
        service.findLastTurnOfSession({ projectId: tenantId, sessionId }),
      ).resolves.toMatchObject({ traceId: "kept" });
    });

    it("folds the next event onto the session as stored", async () => {
      const backend = create();
      const tenantId = tenantOf("fold");
      await seedSession({ backend, tenantId, sessionId: "session", traceIds: ["kept", "gone"] });
      await backend.remove({ tenantId, traceIds: ["kept", "gone"], state: "archived" });

      await expect(
        backend.sessions.findBySessionIdWithApplied({ tenantId, sessionId: "session" }),
      ).resolves.toMatchObject({
        row: { title: "secret title", traceIds: ["kept", "gone"], filesTouched: ["secret.ts"] },
        appliedEventIds: ["event-applied"],
      });
    });
  });

  describe.skipIf(!isReachable)("given every trace of a session is removed", () => {
    /** @scenario A coding-agent session is hidden once all its traces are removed */
    it("answers nothing on every page", async () => {
      const backend = create();
      const service = serviceOver(backend);
      const tenantId = tenantOf("hidden");
      const sessionId = "session";
      await seedSession({ backend, tenantId, sessionId, traceIds: ["one", "two"] });
      await backend.remove({ tenantId, traceIds: ["one"], state: "archived" });
      await backend.remove({ tenantId, traceIds: ["two"], state: "deleted" });

      await expect(service.findBySessionId({ projectId: tenantId, sessionId })).resolves.toBeNull();
      await expect(service.listRecent({ projectId: tenantId, ...window })).resolves.toEqual([]);
      await expect(
        backend.sessions.findManyRecentFenced({
          authorization: ownProof({ projectId: tenantId }),
          ...window,
          limit: 10,
        }),
      ).resolves.toEqual([]);
      await expect(
        service.findSessionForTrace({ projectId: tenantId, traceId: "one" }),
      ).resolves.toBeNull();
      await expect(
        service.findLastTurnOfSession({ projectId: tenantId, sessionId }),
      ).resolves.toBeNull();
      await expect(
        service.getSessionEvents({ projectId: tenantId, sessionId, limit: 10 }),
      ).resolves.toEqual({ events: [], nextCursor: null });
    });

    /** @scenario Session costs still count hidden sessions */
    it("keeps its cost and tokens in the totals and the pull-request rows", async () => {
      const backend = create();
      const tenantId = tenantOf("costs");
      await seedSession({ backend, tenantId, sessionId: "session", traceIds: ["one"] });
      const totals = () => serviceOver(backend).getUsageTotals({ projectId: tenantId, ...window });
      const before = await totals();
      await backend.remove({ tenantId, traceIds: ["one"], state: "archived" });

      expect(before).toMatchObject({ sessionCount: 1, costUsd: 2 });
      await expect(totals()).resolves.toEqual(before);
      await expect(
        backend.sessions.findByRepositoryBranch({
          tenantIds: [tenantId],
          repositoryHost: "github.com",
          repositoryOwner: "acme",
          repositoryName: "repo",
          branches: ["main"],
          startedAtFromMs: 0,
        }),
      ).resolves.toMatchObject([{ sessionId: "session", title: "", costUsd: 2, inputTokens: 100 }]);
      await expect(backend.sessions.countUsage({ projectIds: [tenantId] })).resolves.toMatchObject({
        sessions: 1,
      });
    });

    /** @scenario A restored trace brings its coding-agent session back */
    it("shows the session in full again after a restore", async () => {
      const backend = create();
      const service = serviceOver(backend);
      const tenantId = tenantOf("restored");
      const sessionId = "session";
      await seedSession({ backend, tenantId, sessionId, traceIds: ["one"] });
      await backend.remove({ tenantId, traceIds: ["one"], state: "archived" });
      await expect(service.findBySessionId({ projectId: tenantId, sessionId })).resolves.toBeNull();

      await backend.remove({ tenantId, traceIds: ["one"], state: "restored" });

      await expect(
        service.findBySessionId({ projectId: tenantId, sessionId }),
      ).resolves.toMatchObject({ title: "secret title", traceIds: ["one"] });
      const { events } = await service.getSessionEvents({
        projectId: tenantId,
        sessionId,
        limit: 10,
      });
      expect(events.map((event) => event.traceId)).toEqual(["one", ""]);
    });
  });

  describe.skipIf(!isReachable)("given the newest sessions are hidden", () => {
    /** @scenario A page of coding-agent sessions stays full when sessions are hidden */
    it("fills the page with the sessions after them", async () => {
      const backend = create();
      const tenantId = tenantOf("page");
      for (let index = 0; index < 6; index += 1) {
        await seedSession({
          backend,
          tenantId,
          sessionId: `session-${index}`,
          traceIds: [`trace-${index}`],
          startedAtMs: start + index * 1_000,
        });
      }
      await backend.remove({
        tenantId,
        traceIds: ["trace-5", "trace-4", "trace-3", "trace-2"],
        state: "archived",
      });

      const page = { ...window, limit: 2 };
      const recent = await backend.sessions.findManyRecent({ tenantId, ...page });
      const fenced = await backend.sessions.findManyRecentFenced({
        authorization: ownProof({ projectId: tenantId }),
        ...page,
      });
      for (const rows of [recent, fenced]) {
        expect(rows.map((row) => row.sessionId)).toEqual(["session-1", "session-0"]);
      }
    });
  });

  describe.skipIf(!isReachable)("given a session that names no trace", () => {
    it("shows it whatever else was removed", async () => {
      const backend = create();
      const tenantId = tenantOf("traceless");
      await seedSession({ backend, tenantId, sessionId: "session", traceIds: [] });
      await backend.remove({ tenantId, traceIds: ["elsewhere"], state: "archived" });

      await expect(
        backend.sessions.findBySessionId({ tenantId, sessionId: "session" }),
      ).resolves.toMatchObject({ title: "secret title" });
    });
  });

  describe.skipIf(!isReachable)("given a session with more traces than its row names", () => {
    const traceIds = Array.from({ length: SESSION_SET_LIMIT + 2 }, (_, index) => `trace-${index}`);
    const read = async (backend: Backend, tenantId: string) => ({
      single: await backend.sessions.findBySessionId({ tenantId, sessionId: "session" }),
      listed: await backend.sessions.findManyRecentFenced({
        authorization: ownProof({ projectId: tenantId }),
        ...window,
        limit: 10,
      }),
    });

    it("finds a removed trace the row does not name", async () => {
      const backend = create();
      const tenantId = tenantOf("long-partly");
      await seedSession({ backend, tenantId, sessionId: "session", traceIds });
      await backend.remove({ tenantId, traceIds: traceIds.slice(-1), state: "archived" });

      const { single, listed } = await read(backend, tenantId);
      expect(single).toMatchObject({ title: "", filesTouched: [] });
      expect(listed).toMatchObject([{ title: "", filesTouched: [] }]);
    });

    it("stays while a trace the row does not name is left, and goes with the last one", async () => {
      const backend = create();
      const tenantId = tenantOf("long-hidden");
      await seedSession({ backend, tenantId, sessionId: "session", traceIds });
      await backend.remove({ tenantId, traceIds: traceIds.slice(0, -1), state: "archived" });

      const partly = await read(backend, tenantId);
      expect(partly.single).toMatchObject({ sessionId: "session", title: "", traceIds: [] });
      expect(partly.listed).toHaveLength(1);

      await backend.remove({ tenantId, traceIds: traceIds.slice(-1), state: "archived" });
      await expect(read(backend, tenantId)).resolves.toEqual({ single: null, listed: [] });
    });

    it("stays listed when the trace left was mapped long before the window it worked in", async () => {
      const backend = create();
      const tenantId = tenantOf("long-old");
      await seedSession({
        backend,
        tenantId,
        sessionId: "session",
        traceIds,
        startedAtMs: now - 20 * 24 * 60 * 60 * 1000,
        lastEventOccurredAt: now - 60_000,
      });
      await backend.remove({ tenantId, traceIds: traceIds.slice(0, -1), state: "archived" });

      const { listed } = await read(backend, tenantId);
      expect(listed.map((row) => row.sessionId)).toEqual(["session"]);
    });
  });
});
