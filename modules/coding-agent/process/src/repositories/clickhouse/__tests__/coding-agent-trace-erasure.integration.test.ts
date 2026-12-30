/**
 * @vitest-environment node
 * @see modules/trace/specs/trace-removal.feature
 * Coding Agent's rows in a GDPR erasure (ADR-217) over the migrated ClickHouse: the sessions of an
 * erased trace are found, its per-trace rows go, and a session with no events left is deleted.
 * The session events in the event log go through eventing's own erase (own-event-store.feature).
 */
import { createHash, randomUUID } from "node:crypto";

import { type ClickHouseClient, createClient } from "@clickhouse/client";
import { DEFAULT_CLICKHOUSE_SETTINGS } from "@langwatch/clickhouse-client";
import {
  migrateTestClickHouseOnce,
  startTestClickHouseEndpoints,
  vendorQueryClient,
} from "@langwatch/clickhouse-client/testing";
import { ClickHouseMigrateTask } from "@langwatch/clickhouse-migrations";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { TestClock } from "../../../__tests__/fixtures/coding-agent.fixture.ts";
import { NoopCodingAgentReadMetricsService } from "../../../__tests__/support/coding-agent-read-metrics-noop.service.ts";
import { CODING_AGENT_ID_INDEXES } from "../clickhouse.coding-agent-id-indexes.database.ts";
import { CodingAgentSessionClickHouseRepository } from "../clickhouse.coding-agent-session.repository.ts";
import { CodingAgentTraceSessionClickHouseRepository } from "../clickhouse.coding-agent-trace-session.repository.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;

const tag = randomUUID();
const project = `test-coding-agent-erasure-${tag}`;
const otherProject = `test-coding-agent-erasure-other-${tag}`;
const erased = `${tag}-erased`;
const kept = `${tag}-kept`;
const session = `${tag}-session`;

let clickHouse: ClickHouseClient;
let repository: CodingAgentTraceSessionClickHouseRepository;

interface Seeded {
  tenantId: string;
  traceId: string;
}

const now = (): string => new Date().toISOString();

const traceSession = ({ tenantId, traceId }: Seeded) => ({
  TenantId: tenantId,
  TraceId: traceId,
  SessionId: session,
  OccurredAt: now(),
  UpdatedAt: now(),
});

const sessionEvent = ({ tenantId, traceId }: Seeded) => ({
  TenantId: tenantId,
  SessionId: session,
  TimeUnixMs: now(),
  RecordId: createHash("sha256").update(`${tenantId}:${traceId}`).digest("hex"),
  EventKind: "user_prompt",
  TraceId: traceId,
});

async function countOf({ table, tenantId, traceId }: Seeded & { table: string }): Promise<number> {
  const result = await clickHouse.query({
    query: `SELECT toString(count()) AS total FROM ${table} WHERE TenantId = {tenantId:String} AND TraceId = {traceId:String}`,
    query_params: { tenantId, traceId },
    format: "JSONEachRow",
  });
  const [row] = await result.json<{ total: string }>();
  return Number(row?.total ?? 0);
}

const TABLES = [
  "coding_agent_trace_sessions",
  "coding_agent_trace_sessions_id_index",
  "coding_agent_session_events",
  "coding_agent_session_declarations",
] as const;

const rowsOf = async (seeded: Seeded): Promise<number[]> =>
  Promise.all(TABLES.map((table) => countOf({ table, ...seeded })));

async function sessionRowsOf(sessionId: string): Promise<number[]> {
  return Promise.all(
    ["coding_agent_sessions", "coding_agent_sessions_id_index"].map(async (table) => {
      const result = await clickHouse.query({
        query: `SELECT toString(count()) AS total FROM ${table} WHERE TenantId = {tenantId:String} AND SessionId = {sessionId:String}`,
        query_params: { tenantId: project, sessionId },
        format: "JSONEachRow",
      });
      const [row] = await result.json<{ total: string }>();
      return Number(row?.total ?? 0);
    }),
  );
}

async function startMigratedClickHouse(): Promise<ClickHouseClient> {
  const [provisioned] = await startTestClickHouseEndpoints({
    suite: "analytics-migrated",
    names: ["schema"],
    environment: process.env,
  });
  if (!provisioned) throw new Error("No ClickHouse endpoint was provisioned for the schema suite");
  await migrateTestClickHouseOnce({
    url: provisioned.url,
    migrate: async () => {
      const previousCluster = process.env.CLICKHOUSE_CLUSTER;
      delete process.env.CLICKHOUSE_CLUSTER;
      try {
        await ClickHouseMigrateTask.createFromConfig({
          config: { buildTime: false, sharedUrl: provisioned.url, privateEndpoints: [] },
        }).execute();
      } finally {
        if (previousCluster !== undefined) process.env.CLICKHOUSE_CLUSTER = previousCluster;
      }
    },
  });
  return createClient({
    url: provisioned.url,
    clickhouse_settings: { ...DEFAULT_CLICKHOUSE_SETTINGS, date_time_input_format: "best_effort" },
  });
}

describe.skipIf(!clickHouseUrl)("erasing coding agent's per-trace rows (real ClickHouse)", () => {
  beforeAll(async () => {
    clickHouse = await startMigratedClickHouse();
    repository = CodingAgentTraceSessionClickHouseRepository.create({
      clickhouse: vendorQueryClient({ vendor: clickHouse, indexes: CODING_AGENT_ID_INDEXES }),
      defaultTraceRetentionDays: 30,
    });
    const seeded: Seeded[] = [
      { tenantId: project, traceId: erased },
      { tenantId: project, traceId: kept },
      { tenantId: otherProject, traceId: erased },
    ];
    await clickHouse.insert({
      table: "coding_agent_trace_sessions",
      values: seeded.map(traceSession),
      format: "JSONEachRow",
    });
    await clickHouse.insert({
      table: "coding_agent_session_events",
      values: seeded.map(sessionEvent),
      format: "JSONEachRow",
    });
  }, 600_000);

  afterAll(async () => {
    await clickHouse?.close();
  });

  /**
   * @scenario The background job erases the trace's rows from storage
   * @scenario "A trace's erasure deletes its rows from the declarations copy"
   */
  it("erases the trace's mapping, index row, events and their declarations copy", async () => {
    expect(await rowsOf({ tenantId: project, traceId: erased })).toEqual([1, 1, 1, 1]);
    expect(
      await repository.sessionIdsOfTraces({ tenantId: project, traceIds: [erased, "unknown"] }),
    ).toEqual([session]);

    await repository.eraseTraces({ tenantId: project, traceIds: [erased] });

    expect(await rowsOf({ tenantId: project, traceId: erased })).toEqual([0, 0, 0, 0]);
    expect(await rowsOf({ tenantId: project, traceId: kept })).toEqual([1, 1, 1, 1]);
    expect(await rowsOf({ tenantId: otherProject, traceId: erased })).toEqual([1, 1, 1, 1]);
  });

  it("deletes a session's row and its id-index row, keeping another session's", async () => {
    const sessions = CodingAgentSessionClickHouseRepository.create({
      clickhouse: vendorQueryClient({ vendor: clickHouse, indexes: CODING_AGENT_ID_INDEXES }),
      defaultTraceRetentionDays: 30,
      metrics: NoopCodingAgentReadMetricsService.create(),
      clock: new TestClock(),
    });
    const keptSession = `${tag}-kept-session`;
    await clickHouse.insert({
      table: "coding_agent_sessions",
      values: [session, keptSession].map((sessionId) => ({
        TenantId: project,
        SessionId: sessionId,
        StartedAt: now(),
        UpdatedAt: now(),
      })),
      format: "JSONEachRow",
    });
    expect(await sessionRowsOf(session)).toEqual([1, 1]);

    const deletion = { tenantId: project, sessionId: session, erasureId: "erasure-1" };
    await sessions.deleteSession(deletion);
    await sessions.deleteSession(deletion);

    expect(await sessionRowsOf(session)).toEqual([0, 0]);
    expect(await sessionRowsOf(keptSession)).toEqual([1, 1]);
  });

  /** @scenario "A session's row is deleted once per erasure and a rebuilt one stays" */
  it("waits while a session's row is deleted, and keeps the row stored since", async () => {
    const slow = vendorQueryClient({
      vendor: clickHouse,
      indexes: CODING_AGENT_ID_INDEXES,
      mutationWaitMs: 100,
    });
    const sessions = CodingAgentSessionClickHouseRepository.create({
      clickhouse: slow,
      defaultTraceRetentionDays: 30,
      metrics: NoopCodingAgentReadMetricsService.create(),
      clock: new TestClock(),
    });
    const rows = CodingAgentTraceSessionClickHouseRepository.create({
      clickhouse: slow,
      defaultTraceRetentionDays: 30,
    });
    const sessionId = `${tag}-slow-session`;
    const store = (outputTokens: number) =>
      clickHouse.insert({
        table: "coding_agent_sessions",
        values: [
          {
            TenantId: project,
            SessionId: sessionId,
            StartedAt: now(),
            UpdatedAt: now(),
            OutputTokens: outputTokens,
          },
        ],
        format: "JSONEachRow",
      });
    const deletion = { tenantId: project, sessionId, erasureId: "erasure-slow" };
    const settle = () =>
      rows.settleSessionDeletes({
        tenantId: project,
        sessionIds: [sessionId],
        erasureId: "erasure-slow",
      });
    const waits = { waiting: true, retryAfterMs: expect.any(Number) };
    await store(70);
    await clickHouse.command({ query: "SYSTEM STOP MERGES coding_agent_sessions" });
    try {
      await expect(sessions.deleteSession(deletion)).rejects.toMatchObject(waits);
      await expect(settle()).rejects.toMatchObject(waits);
      await store(5);
    } finally {
      await clickHouse.command({ query: "SYSTEM START MERGES coding_agent_sessions" });
    }

    await expect.poll(() => settle().then(() => "done", String), { timeout: 30_000 }).toBe("done");
    await sessions.deleteSession(deletion);

    const left = await clickHouse.query({
      query:
        "SELECT toUInt32(OutputTokens) AS tokens FROM coding_agent_sessions " +
        "WHERE TenantId = {tenantId:String} AND SessionId = {sessionId:String}",
      query_params: { tenantId: project, sessionId },
      format: "JSONEachRow",
    });
    expect(await left.json()).toEqual([{ tokens: 5 }]);
  });

  it("treats a repeat as a no-op", async () => {
    await repository.eraseTraces({ tenantId: project, traceIds: [erased] });

    expect(await rowsOf({ tenantId: project, traceId: erased })).toEqual([0, 0, 0, 0]);
    expect(await rowsOf({ tenantId: project, traceId: kept })).toEqual([1, 1, 1, 1]);
  });
});
