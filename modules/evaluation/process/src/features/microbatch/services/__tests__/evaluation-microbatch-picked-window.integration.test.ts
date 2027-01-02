/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-test-it.feature
 * A picked trace read by Test it and by a live run over the same scratch ClickHouse tables, each
 * cut at the window its own service asks for, as the LangWatchQL views cut theirs.
 */
import { type ClickHouseClient, createClient } from "@clickhouse/client";
import type { AnalyticsApi, LangWatchQLProtections } from "@langwatch/analytics-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  type ExecuteEvaluationCommandData,
  liveWindowLeadMsOf,
} from "@langwatch/evaluation-contract";
import { generate } from "@langwatch/ksuid";
import type {
  MonitorApi,
  MonitorMatchPlan,
  MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import type { TraceApi } from "@langwatch/trace-contract";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { buildMonitor } from "../../../../__tests__/support/evaluation-execution.fixtures.ts";
import { RedisEvaluationMicrobatchQueueRepository } from "../../../../repositories/redis/redis.evaluation-microbatch-queue.repository.ts";
import { microbatchSlotOf, queuedTraceOf } from "../../../../rules/evaluation-microbatch.rules.ts";
import { EvaluationDraftTraceReadService } from "../../../execution/services/evaluation-draft-trace-read.service.ts";
import { EvaluationMicrobatchRunService } from "../evaluation-microbatch-run.service.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;
const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;

const DATABASE = `online_picked_${generate("test").toString().toLowerCase()}`;
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const PICKED_AT = Date.now() - HOUR_MS;
const MONITOR = "monitor-picked";
const PROTECTIONS: LangWatchQLProtections = {
  catalogue: { permissions: [] },
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
};

/** What the Token spike template asks: over 3 times the average of the last 3 days. */
const TOKEN_SPIKE = `SELECT TraceId,
  Tokens > 3 * (
    SELECT avg(Tokens) FROM traces WHERE OccurredAt >= now() - INTERVAL 3 DAY AND Tokens > 0
  ) AS matched
FROM traces`;
const MANY_TURNS = "SELECT TraceId, ConversationId, TraceCount > 10 AS matched FROM conversations";

const planOf = (level: "trace" | "thread"): MonitorMatchPlan => ({
  version: 2,
  mode: level === "trace" ? "microbatch" : "conversation_end",
  conditions: [],
  end: level === "trace" ? null : { onEndedAttribute: true, quietMinutes: 30, conditions: [] },
  reads: level === "trace" ? ["trace"] : [],
  dependsOn: [],
  variables: [{ name: "matched", appFunction: null, text: "matched", source: null }],
});

/** The statement over tables that hold only what the window lets through. */
const withinWindow = ({ sql, fromMs }: { sql: string; fromMs: number }) =>
  `WITH traces AS (SELECT * FROM ${DATABASE}.traces WHERE toUnixTimestamp64Milli(OccurredAt) >= ${fromMs}), ` +
  "conversations AS (SELECT ConversationId, argMax(t.TraceId, t.OccurredAt) AS TraceId, " +
  "uniqExact(t.TraceId) AS TraceCount FROM traces AS t GROUP BY ConversationId) " +
  `SELECT * FROM (${sql}) AS q WHERE q.TraceId IN {trace_ids:Array(String)}`;

/** A UTC time as text: the server profile LangWatch ships reads no number with decimals. */
const utcTextOf = (atMs: number): string =>
  Temporal.Instant.fromEpochMilliseconds(atMs)
    .toString({ fractionalSecondDigits: 3 })
    .replace("T", " ")
    .replace("Z", "");

describe.skipIf(!clickHouseUrl || !redisUrl)("a picked trace's window", () => {
  let client: ClickHouseClient;
  let redis: RedisConnection;
  let queue: RedisEvaluationMicrobatchQueueRepository;
  let project: string;

  const id = (name: string) => `${project}-${name}`;

  const analytics = createApiFixture<AnalyticsApi>({
    resolveApiKeyRunCaller: async ({ projectId }) => ({ id: projectId, lwqlKey: "microbatch-key" }),
    resolveSavedBackgroundQueryProtections: async () => PROTECTIONS,
    resolveRunCaller: async ({ projectId }) => ({
      project: { id: projectId, lwqlKey: "member-key" },
      protections: PROTECTIONS,
    }),
    describeLangWatchQLStatement: async () => ({
      valid: true,
      view: "traces",
      conditions: [],
      selections: ["TraceId", "matched"].map((text) => ({ text, alias: null, appFunction: null })),
      parameters: [],
      hasLimit: false,
    }),
    assertLangWatchQLWithinBounds: async () => undefined,
    validateLangWatchQL: () => ({ parameters: [], appFunctions: [] }),
    hydrateLangWatchQLTextPage: async ({ sql, traceIds, window }) => {
      const result = await client.query({
        query: withinWindow({ sql, fromMs: window?.fromMs ?? 0 }),
        format: "JSONEachRow",
        query_params: { trace_ids: [...traceIds] },
      });
      return { rows: (await result.json()) as Record<string, unknown>[], isComplete: true };
    },
  });

  async function insertTraces(
    rows: { trace: string; conversation?: string; atMs: number; tokens?: number }[],
  ) {
    await client.insert({
      table: `${DATABASE}.traces`,
      format: "JSONEachRow",
      values: rows.map((row) => ({
        TraceId: id(row.trace),
        ConversationId: id(row.conversation ?? row.trace),
        OccurredAt: utcTextOf(row.atMs),
        Tokens: row.tokens ?? 0,
      })),
    });
  }

  type Check = { level: "trace" | "thread"; query: string; trace: string; conversation?: string };

  /** What the live run reads for the trace as it arrives. */
  async function liveVerdictOf({ level, query, trace, conversation }: Check): Promise<unknown> {
    const sent: ExecuteEvaluationCommandData[] = [];
    const monitor: MonitorWithEvaluator = buildMonitor({
      id: MONITOR,
      enabled: true,
      executionMode: "ON_MESSAGE",
      level,
      query,
      matchPlan: planOf(level),
      ...(level === "thread"
        ? { endRule: { onEndedAttribute: true, alsoEndsWhen: null, quietMinutes: 30 } }
        : {}),
    });
    const data: ExecuteEvaluationCommandData = {
      tenantId: project,
      traceId: id(trace),
      evaluationId: "evaluation-picked",
      evaluatorId: MONITOR,
      evaluatorType: "langwatch/query",
      occurredAt: PICKED_AT,
      ...(conversation
        ? { threadId: id(conversation), conversation: { stage: "ended" as const } }
        : {}),
    };
    await queue.enqueue({
      projectId: project,
      monitorId: MONITOR,
      slot: microbatchSlotOf(data),
      entry: queuedTraceOf(data),
      now: 0,
      maxQueued: 100,
    });
    await EvaluationMicrobatchRunService.create({
      queue,
      flag: { isOnStrictly: async () => true },
      monitors: createApiFixture<MonitorApi>({ findById: async () => monitor }),
      projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
      authz: createApiFixture<AuthzApi>({
        getStanding: async () => ({ person: true, organization: true }),
      }),
      analytics,
      traces: createApiFixture<TraceApi>({ findExistingTraceIds: async () => [] }),
      lifecycle: { monitorQueryRefused: async () => undefined },
      dispatch: async (command) => {
        sent.push(command);
      },
      now: () => 1_000,
    }).runProject({ projectId: project });
    return sent[0]?.microbatch?.variables?.matched;
  }

  /** What Test it reads for the same trace, over a window that opens `leadMs` before it. */
  async function testVerdictOf({
    level,
    query,
    trace,
    conversation,
    leadMs = liveWindowLeadMsOf({ isConversation: level === "thread" }),
  }: Check & { leadMs?: number }): Promise<unknown> {
    const reads = EvaluationDraftTraceReadService.create({
      flag: { isOn: async () => true },
      monitors: createApiFixture<MonitorApi>({
        describeQuery: async () => ({ valid: true, issues: [], matchPlan: planOf(level) }),
      }),
      analytics,
      preconditions: { pick: async ({ traceIds }) => ({ ids: [...traceIds], checked: 0 }) },
      execution: {
        readInputs: async () => ({ kind: "skipped", details: "" }),
        readTraceMedia: async () => ({}),
      },
      traces: createApiFixture<TraceApi>({}),
      retention: { getRetentionDays: async () => 90 },
    });
    const { traces } = await reads.read({
      projectId: project,
      level,
      query,
      limit: 1,
      traceIds: [id(trace)],
      ...(conversation ? { conversationIds: [id(conversation)] } : {}),
      window: {
        from: Temporal.Instant.fromEpochMilliseconds(PICKED_AT - leadMs).toString(),
        to: Temporal.Instant.fromEpochMilliseconds(Date.now()).toString(),
      },
      mapped: undefined,
      userId: "user-1",
      signal: AbortSignal.timeout(20_000),
    });
    return traces[0]?.variables?.matched;
  }

  beforeAll(async () => {
    client = createClient({ url: clickHouseUrl });
    await client.command({ query: `CREATE DATABASE IF NOT EXISTS ${DATABASE}` });
    await client.command({
      query:
        `CREATE TABLE ${DATABASE}.traces (TraceId String, ConversationId String, ` +
        "OccurredAt DateTime64(3, 'UTC'), Tokens UInt32) ENGINE = MergeTree ORDER BY TraceId",
    });
    redis = new RedisConnectionService().connect({
      url: redisUrl,
      clusterEndpoints: undefined,
      dbIndex: undefined,
    })!;
    queue = RedisEvaluationMicrobatchQueueRepository.create({ redis });
  });

  beforeEach(() => {
    project = `project_picked_${generate("test").toString().toLowerCase()}`;
  });

  afterAll(async () => {
    const keys = await redis?.keys("evaluation:microbatch:{project_picked_*");
    if (keys?.length) await redis.del(...keys);
    await redis?.quit();
    await client?.command({ query: `DROP DATABASE IF EXISTS ${DATABASE}` });
    await client?.close();
  });

  /** @scenario "A picked trace gets the verdict a live check would give it" */
  it("finds the same token spike, which the traces of one hour would hide", async () => {
    await insertTraces([
      { trace: "picked", atMs: PICKED_AT, tokens: 1_000 },
      { trace: "day-1", atMs: PICKED_AT - DAY_MS, tokens: 100 },
      { trace: "day-2", atMs: PICKED_AT - 2 * DAY_MS, tokens: 100 },
      { trace: "day-2b", atMs: PICKED_AT - 2 * DAY_MS, tokens: 100 },
      { trace: "day-2c", atMs: PICKED_AT - 2 * DAY_MS, tokens: 100 },
    ]);
    const check: Check = { level: "trace", query: TOKEN_SPIKE, trace: "picked" };

    expect(await liveVerdictOf(check)).toBe(1);
    expect(await testVerdictOf(check)).toBe(1);
    expect(await testVerdictOf({ ...check, leadMs: HOUR_MS })).toBe(0);
  });

  /** @scenario "A picked trace gets the verdict a live check would give it" */
  it("counts the same turns of a conversation that went on for days", async () => {
    await insertTraces(
      Array.from({ length: 12 }, (_, turn) => ({
        trace: turn === 11 ? "picked" : `turn-${turn}`,
        conversation: "long",
        atMs: PICKED_AT - (11 - turn) * (DAY_MS / 2),
      })),
    );
    const check: Check = {
      level: "thread",
      query: MANY_TURNS,
      trace: "picked",
      conversation: "long",
    };

    expect(await liveVerdictOf(check)).toBe(1);
    expect(await testVerdictOf(check)).toBe(1);
    expect(await testVerdictOf({ ...check, leadMs: HOUR_MS })).toBe(0);
  });
});
