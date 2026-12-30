/**
 * Sessions kept open for weeks, folded and listed through real ClickHouse: the fold continues
 * from the stored row however long ago the session started, the list finds the session by when
 * it last worked rather than by when it started, and a wider period never shows it cheaper.
 * @see specs/coding-agent/sessions-screen.feature
 * @see modules/coding-agent/specs/coding-agent-processing-composition.feature
 */
import { randomUUID } from "node:crypto";

import type { ClickHouseClient } from "@clickhouse/client";
import {
  readyIdIndexedClientDouble,
  vendorQueryClient,
} from "@langwatch/clickhouse-client/testing";
import {
  LOG_FACTS_CONTRIBUTED_EVENT_TYPE,
  type LogFactsContributedEvent,
} from "@langwatch/coding-agent-contract";
import { createTenantId, FoldProjectionExecutor } from "@langwatch/eventing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { TestModelProviderService } from "../../__tests__/fixtures/coding-agent-processing.fixture.ts";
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
import { ClaudeAnswersTraceCanonicalisation } from "../../__tests__/fixtures/trace-canonicalisation.fixture.ts";
import {
  CodingAgentSessionFoldProjection,
  type CodingAgentSessionState,
} from "../../eventing/coding-agent-session.projection.ts";
import type { CodingAgentClock } from "../../services/coding-agent-clock.service.ts";
import { CodingAgentProjectionPersistenceService } from "../../services/coding-agent-projection-persistence.service.ts";
import { EventingCodingAgentSessionStoreService } from "../../services/coding-agent-session-store.service.ts";
import { CodingAgentFeatureService } from "../../services/coding-agent.service.ts";
import { ModelCatalogCostEstimatorService } from "../../services/model-catalog-cost-estimator.service.ts";
import {
  createTestClickHouseClient,
  testClickHouseUrl,
} from "../clickhouse/__tests__/support/clickhouse-endpoint.support.ts";
import { CODING_AGENT_ID_INDEXES } from "../clickhouse/clickhouse.coding-agent-id-indexes.database.ts";
import { ClickHouseCodingAgentRepositories } from "../clickhouse/clickhouse.coding-agent.repositories.ts";
import type { CodingAgentProjectionRepositories } from "../coding-agent.repositories.ts";

const clickHouseUrl = testClickHouseUrl();
const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const nowMs = Date.now();
const tenantId = `${randomUUID()}-long-sessions`;
/** The list's own tenant, so the fold test's session does not land on its page. */
const listTenantId = `${randomUUID()}-long-sessions-list`;
/** Long enough that a 45- or 95-day-old row is not expired under the test. */
const RETENTION_DAYS = 400;

class FixedClock implements CodingAgentClock {
  nowMs(): number {
    return nowMs;
  }
}

let ch: ClickHouseClient;
let repositories: CodingAgentProjectionRepositories;
let sessionStore: EventingCodingAgentSessionStoreService;
let projection: CodingAgentSessionFoldProjection;

beforeAll(async () => {
  if (clickHouseUrl === null) return;
  ch = createTestClickHouseClient(clickHouseUrl);
  const vendor = vendorQueryClient({ vendor: ch, indexes: CODING_AGENT_ID_INDEXES });
  repositories = ClickHouseCodingAgentRepositories.create({
    clickhouse: await readyIdIndexedClientDouble({
      indexes: CODING_AGENT_ID_INDEXES,
      driver: {
        execute: async (request) => vendor.query(request),
        insert: async (request) => vendor.insert(request),
      },
    }),
    defaultRetentionDays: RETENTION_DAYS,
    clock: new FixedClock(),
  });
  sessionStore = EventingCodingAgentSessionStoreService.create({
    persistence: CodingAgentProjectionPersistenceService.create(repositories),
    defaultRetentionDays: () => RETENTION_DAYS,
  });
  projection = CodingAgentSessionFoldProjection.create({
    store: sessionStore,
    traceCanonicalisation: ClaudeAnswersTraceCanonicalisation.create(),
    modelProviders: new TestModelProviderService(() => 0),
  });
});

afterAll(async () => {
  if (clickHouseUrl === null) return;
  for (const table of [
    "coding_agent_sessions",
    "coding_agent_sessions_id_index",
    "coding_agent_session_events",
  ]) {
    await ch.exec({
      query: `ALTER TABLE ${table} DELETE WHERE TenantId IN ({tenantIds:Array(String)})`,
      query_params: { tenantIds: [tenantId, listTenantId] },
    });
  }
  await ch.close();
});

function promptEvent({
  sessionId,
  atMs,
}: {
  sessionId: string;
  atMs: number;
}): LogFactsContributedEvent {
  return {
    id: `evt-${sessionId}-${atMs}`,
    aggregateId: sessionId,
    aggregateType: "coding_agent_session",
    createdAt: atMs,
    occurredAt: atMs,
    version: "2025-01-01",
    tenantId: createTenantId(tenantId),
    type: LOG_FACTS_CONTRIBUTED_EVENT_TYPE,
    data: {
      tenantId,
      sessionId,
      sessionKeySource: "provider",
      agent: "claude_code",
      occurredAt: atMs,
      recordId: `rec-${sessionId}-${atMs}`,
      traceId: null,
      spanId: null,
      timeUnixMs: atMs,
      severityNumber: 9,
      providerKind: "claude_code",
      scopeName: "com.anthropic.claude_code.events",
      facts: {
        "event.name": "claude_code.user_prompt",
        "langwatch.session.title_fallback": "Keep the board in sync",
        prompt_length: "22",
      },
    },
  };
}

function serviceOverClickHouse(): CodingAgentFeatureService {
  return CodingAgentFeatureService.create({
    sessions: repositories.sessions,
    traceSessions: repositories.traceSessions,
    metricSeries: repositories.metricSeries,
    sessionEvents: repositories.sessionEvents,
    cumulativeMetrics: cumulativeMetricsFixture(),
    storedTraces: storedTracesFixture(),
    github: new TestGithubService(),
    projects: createTestProjects(),
    billing: new TestBillingPolicy(),
    clock: new FixedClock(),
    modelProviders: ModelCatalogCostEstimatorService.create(),
  });
}

describe.skipIf(clickHouseUrl === null)("Coding-agent sessions kept open for weeks", () => {
  describe("given a session that started 45 days before the event being folded", () => {
    /** @scenario "A session's read-window miss reads the row by its id, however long ago it started" */
    it("continues from the stored totals instead of starting over", async () => {
      const sessionId = randomUUID();
      const startedAtMs = nowMs - 45 * DAY_MS;
      let earlier: CodingAgentSessionState = projection.init();
      for (const offset of [0, 1_000, 2_000]) {
        earlier = projection.handleCodingAgentSessionLogFactsContributed(
          promptEvent({ sessionId, atMs: startedAtMs + offset }),
          earlier,
        );
      }
      await sessionStore.store(earlier, {
        aggregateId: sessionId,
        tenantId: createTenantId(tenantId),
      });

      const folded = await new FoldProjectionExecutor().execute(
        projection,
        promptEvent({ sessionId, atMs: nowMs - HOUR_MS }),
        { aggregateId: sessionId, tenantId: createTenantId(tenantId), deliveryAttempt: 1 },
      );

      expect(folded.prompts).toBe(4);
      const stored = await repositories.sessions.findBySessionId({ tenantId, sessionId });
      expect(stored?.prompts).toBe(4);
      expect(stored?.startedAtMs).toBe(startedAtMs);
    });
  });

  describe("given a session that started 95 days ago and is still working", () => {
    const LONG = randomUUID();
    const NEWER_COUNT = 6;

    beforeAll(async () => {
      if (clickHouseUrl === null) return;
      // Newer sessions that stopped working days ago, more than the page below holds.
      for (let index = 0; index < NEWER_COUNT; index++) {
        const startedAtMs = nowMs - (10 - index) * DAY_MS;
        await repositories.sessions.upsert(
          session({
            tenantId: listTenantId,
            sessionId: `newer-${index}-${randomUUID()}`,
            startedAtMs,
            lastEventOccurredAt: startedAtMs + HOUR_MS,
            traceIds: [],
            costUsd: 1,
          }),
          RETENTION_DAYS,
          [],
        );
      }
      await repositories.sessions.upsert(
        session({
          tenantId: listTenantId,
          sessionId: LONG,
          startedAtMs: nowMs - 95 * DAY_MS,
          lastEventOccurredAt: nowMs - HOUR_MS,
          traceIds: [],
          inputTokens: 1_000,
          outputTokens: 2_000,
          cacheReadTokens: 120_000_000,
          cacheCreationTokens: 3_000_000,
          costUsd: 89.4,
        }),
        RETENTION_DAYS,
        [],
      );
      await repositories.sessionEvents.ensure(
        [
          sessionEventRecord({
            tenantId: listTenantId,
            sessionId: LONG,
            recordId: `old-${LONG}`,
            timeUnixMs: nowMs - 60 * DAY_MS,
            inputTokens: 0,
            outputTokens: 0,
            cacheReadTokens: 2_000_000,
            cacheCreationTokens: 0,
            costUsd: 3.2,
          }),
          sessionEventRecord({
            tenantId: listTenantId,
            sessionId: LONG,
            recordId: `recent-${LONG}`,
            timeUnixMs: nowMs - 2 * HOUR_MS,
            inputTokens: 1_100,
            outputTokens: 2_100,
            cacheReadTokens: 121_000_000,
            cacheCreationTokens: 3_100_000,
            costUsd: 109.36,
          }),
        ],
        RETENTION_DAYS,
      );
    });

    /** @scenario "A session kept open for weeks is listed by when it last worked" */
    it("lists it first, ahead of sessions that started later but stopped earlier", async () => {
      const rows = await repositories.sessions.findManyRecentFenced({
        authorization: ownProof({ projectId: listTenantId }),
        fromMs: 0,
        toMs: nowMs,
        limit: 3,
      });

      expect(rows).toHaveLength(3);
      expect(rows[0]?.sessionId).toBe(LONG);
    });

    /** @scenario "A session kept open for weeks is listed by when it last worked" */
    it("leaves out a session that stopped working before a picked period began", async () => {
      const rows = await repositories.sessions.findManyRecentFenced({
        authorization: ownProof({ projectId: listTenantId }),
        fromMs: nowMs - DAY_MS,
        toMs: nowMs,
        limit: 50,
      });

      expect(rows.map((row) => row.sessionId)).toEqual([LONG]);
    });

    /** @scenario "A wider period never shows less than a narrower one" */
    it("never shows it cheaper with no period than for the last thirty days", async () => {
      const service = serviceOverClickHouse();
      const read = async (usageWindow?: { fromMs: number; toMs: number }) => {
        const rows = await service.listForProject({
          projectId: listTenantId,
          usageWindow,
          authorization: ownProof({ projectId: listTenantId }),
        });
        return rows.find((row) => row.sessionId === LONG);
      };

      const recent = await read({ fromMs: nowMs - 30 * DAY_MS, toMs: nowMs });
      const lifetime = await read();

      expect(recent?.costUsd).toBeCloseTo(109.36);
      expect(lifetime?.costUsd).toBeCloseTo(112.56);
      for (const field of [
        "costUsd",
        "inputTokens",
        "outputTokens",
        "cacheReadTokens",
        "cacheCreationTokens",
      ] as const) {
        expect(lifetime?.[field]).toBeGreaterThanOrEqual(recent?.[field] ?? Number.NaN);
      }
    });
  });
});
