import { type ClickHouseClient, createClient } from "@clickhouse/client";
import type { AnalyticsApi, LangWatchQLProtections } from "@langwatch/analytics-contract";
/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-conversation-level.feature
 * A conversation-level evaluation's arrivals and ends over the Redis queue, with the end check
 * and the conversation page pass on ClickHouse against scratch `traces` and `spans` tables and a
 * `conversations` view grouped from them, read inside the page wrapper. ADR-260.
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import { applicationTrafficConditionOf } from "@langwatch/evaluator-contract";
import { generate } from "@langwatch/ksuid";
import type {
  MonitorApi,
  MonitorEndRule,
  MonitorMatchPlan,
  MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { TraceApi } from "@langwatch/trace-contract";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { buildMonitor } from "../../../../__tests__/support/evaluation-execution.fixtures.ts";
import { RedisEvaluationMicrobatchQueueRepository } from "../../../../repositories/redis/redis.evaluation-microbatch-queue.repository.ts";
import {
  MICROBATCH_MAX_TICKS,
  MICROBATCH_TICK_MS,
  microbatchSlotOf,
  queuedTraceOf,
} from "../../../../rules/evaluation-microbatch.rules.ts";
import { EvaluationMicrobatchRunService } from "../evaluation-microbatch-run.service.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;
const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;

const RUN = generate("test").toString().toLowerCase();
const DATABASE = `online_conversation_${RUN}`;
const OCCURRED_AT = Date.UTC(2026, 11, 13, 10, 0, 0);
const MONITOR = "monitor-conversation";
const PROTECTIONS: LangWatchQLProtections = {
  catalogue: { permissions: [] },
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
};
const END_RULE: MonitorEndRule = { onEndedAttribute: true, alsoEndsWhen: null, quietMinutes: 30 };
const QUERY =
  "SELECT TraceId, ConversationId, TraceCount AS turns FROM conversations WHERE TraceCount >= 1";

const PLAN: MonitorMatchPlan = {
  version: 2,
  mode: "conversation_end",
  conditions: [],
  end: { onEndedAttribute: true, quietMinutes: 30, conditions: [] },
  reads: [],
  dependsOn: [],
  variables: [{ name: "turns", appFunction: null, text: "TraceCount", source: null }],
};

function conversationMonitor(query: string = QUERY): MonitorWithEvaluator {
  return buildMonitor({
    id: MONITOR,
    enabled: true,
    executionMode: "ON_MESSAGE",
    level: "thread",
    query,
    matchPlan: PLAN,
    endRule: END_RULE,
  });
}

describe.skipIf(!clickHouseUrl || !redisUrl)("a conversation-level micro-batch run", () => {
  let client: ClickHouseClient;
  let inDatabase: ClickHouseClient;
  let redis: RedisConnection;
  let queue: RedisEvaluationMicrobatchQueueRepository;
  let project: string;
  let passes: { sql: string; traceIds: string[]; conversationIds?: string[] }[];

  /** Trace ids are made unique per test, so each scratch read sees only its own rows. */
  const id = (name: string) => `${project}-${name}`;

  async function insertTraces(
    rows: { trace: string; conversation: string; minute: number; origin?: string }[],
  ) {
    await client.insert({
      table: `${DATABASE}.traces`,
      format: "JSONEachRow",
      values: rows.map((row) => ({
        TenantId: project,
        TraceId: id(row.trace),
        ConversationId: id(row.conversation),
        OccurredAt: OCCURRED_AT + row.minute * 60_000,
        Origin: row.origin ?? "",
      })),
    });
  }

  async function markEnded(trace: string) {
    await client.insert({
      table: `${DATABASE}.spans`,
      format: "JSONEachRow",
      values: [
        {
          TenantId: project,
          TraceId: id(trace),
          SpanAttributes: { "langwatch.conversation.ended": "true" },
        },
      ],
    });
  }

  async function enqueue(input: {
    trace: string;
    conversation: string;
    stage: "arrival" | "ended";
  }) {
    const data: ExecuteEvaluationCommandData = {
      tenantId: project,
      traceId: id(input.trace),
      threadId: id(input.conversation),
      evaluationId: `evaluation-${input.trace}`,
      evaluatorId: MONITOR,
      evaluatorType: "langevals/llm_boolean",
      occurredAt: OCCURRED_AT,
      conversation: { stage: input.stage },
    };
    await queue.enqueue({
      projectId: project,
      monitorId: MONITOR,
      slot: microbatchSlotOf(data),
      entry: queuedTraceOf(data),
      now: 0,
      maxQueued: 100_000,
    });
  }

  /** Analytics answering each page pass from ClickHouse, as the page wrapper reads it. */
  const analytics = createApiFixture<AnalyticsApi>({
    resolveApiKeyRunCaller: async ({ projectId }) => ({ id: projectId, lwqlKey: "microbatch-key" }),
    resolveSavedBackgroundQueryProtections: async () => PROTECTIONS,
    assertLangWatchQLWithinBounds: async () => undefined,
    validateLangWatchQL: () => ({ parameters: [], appFunctions: [] }),
    hydrateLangWatchQLTextPage: async ({ sql, traceIds, conversationIds }) => {
      passes.push({
        sql,
        traceIds: [...traceIds],
        ...(conversationIds ? { conversationIds: [...conversationIds] } : {}),
      });
      const byConversation = conversationIds
        ? " AND q.ConversationId IN {conversation_ids:Array(String)}"
        : "";
      const result = await inDatabase.query({
        query: `SELECT * FROM (${sql}) AS q WHERE q.TraceId IN {trace_ids:Array(String)}${byConversation}`,
        format: "JSONEachRow",
        query_params: { trace_ids: [...traceIds], conversation_ids: [...(conversationIds ?? [])] },
      });
      return { rows: (await result.json()) as Record<string, unknown>[], isComplete: true };
    },
  });

  const traces = createApiFixture<TraceApi>({
    findExistingTraceIds: async ({ projectId, traceIds }) => {
      const result = await inDatabase.query({
        query:
          "SELECT DISTINCT TraceId FROM traces WHERE TenantId = {tenant:String} " +
          "AND TraceId IN {trace_ids:Array(String)}",
        format: "JSONEachRow",
        query_params: { tenant: projectId, trace_ids: [...traceIds] },
      });
      return ((await result.json()) as { TraceId: string }[]).map((row) => row.TraceId);
    },
  });

  function runnerOver(monitor: MonitorWithEvaluator) {
    const sent: ExecuteEvaluationCommandData[] = [];
    const clock = { now: 1_000 };
    const runner = EvaluationMicrobatchRunService.create({
      queue,
      flag: { isOnStrictly: async () => true },
      monitors: createApiFixture<MonitorApi>({ findById: async () => monitor }),
      projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
      authz: createApiFixture<AuthzApi>({
        getStanding: async () => ({ person: true, organization: true }),
      }),
      analytics,
      traces,
      lifecycle: { monitorQueryRefused: async () => undefined },
      dispatch: async (data) => {
        sent.push(data);
      },
      now: () => clock.now,
    });
    const tick = async () => {
      await runner.runProject({ projectId: project });
      clock.now += MICROBATCH_TICK_MS;
    };
    return { tick, sent };
  }

  const queued = async () =>
    queue.takeDue({
      projectId: project,
      monitorId: MONITOR,
      now: Number.MAX_SAFE_INTEGER,
      limit: 100,
    });

  beforeAll(async () => {
    client = createClient({ url: clickHouseUrl });
    await client.command({ query: `CREATE DATABASE IF NOT EXISTS ${DATABASE}` });
    await client.command({
      query:
        `CREATE TABLE ${DATABASE}.traces ` +
        "(TenantId String, TraceId String, ConversationId String, OccurredAt DateTime64(3), " +
        "Origin String) " +
        "ENGINE = MergeTree ORDER BY TraceId",
    });
    await client.command({
      query:
        `CREATE TABLE ${DATABASE}.spans ` +
        "(TenantId String, TraceId String, SpanAttributes Map(String, String)) " +
        "ENGINE = MergeTree ORDER BY TraceId",
    });
    await client.command({
      query:
        `CREATE VIEW ${DATABASE}.conversations AS SELECT TenantId, ConversationId, ` +
        "argMax(t.TraceId, t.OccurredAt) AS TraceId, uniqExact(t.TraceId) AS TraceCount, " +
        "argMax(t.Origin, t.OccurredAt) AS Origin " +
        `FROM ${DATABASE}.traces AS t GROUP BY TenantId, ConversationId`,
    });
    inDatabase = createClient({ url: clickHouseUrl, database: DATABASE });
    redis = new RedisConnectionService().connect({
      url: redisUrl,
      clusterEndpoints: undefined,
      dbIndex: undefined,
    })!;
    queue = RedisEvaluationMicrobatchQueueRepository.create({ redis });
  });

  beforeEach(() => {
    project = `project_conversation_${generate("test").toString().toLowerCase()}`;
    passes = [];
  });

  afterAll(async () => {
    const keys = await redis?.keys("evaluation:microbatch:{project_conversation_*");
    if (keys?.length) await redis.del(...keys);
    await redis?.quit();
    await inDatabase?.close();
    await client?.command({ query: `DROP DATABASE IF EXISTS ${DATABASE}` });
    await client?.close();
  });

  describe("when an arrival's span sets the end attribute", () => {
    /** @scenario "An arrival whose span sets the end attribute ends the conversation and is judged" */
    it("ends the conversation and sends the end trace with the conversation's row", async () => {
      await insertTraces([
        { trace: "t1", conversation: "c1", minute: 0 },
        { trace: "t2", conversation: "c1", minute: 1 },
      ]);
      await markEnded("t2");
      await enqueue({ trace: "t2", conversation: "c1", stage: "arrival" });
      const { tick, sent } = runnerOver(conversationMonitor());

      await tick();

      expect(passes).toHaveLength(2);
      expect(passes[0]!.sql).toContain("langwatch.conversation.ended");
      expect(passes[1]).toEqual({
        sql: QUERY,
        traceIds: [id("t2")],
        conversationIds: [id("c1")],
      });
      expect(sent).toEqual([
        expect.objectContaining({
          traceId: id("t2"),
          threadId: id("c1"),
          conversation: { stage: "ended" },
          microbatch: expect.objectContaining({ variables: { turns: 2 } }),
        }),
      ]);
      expect(await queued()).toEqual([]);
    });
  });

  describe("when an arrival ends nothing", () => {
    /** @scenario "An arrival that ends nothing leaves the queue unjudged" */
    it("sends nothing and lets the projected arrival go", async () => {
      await insertTraces([{ trace: "t1", conversation: "c1", minute: 0 }]);
      await enqueue({ trace: "t1", conversation: "c1", stage: "arrival" });
      const { tick, sent } = runnerOver(conversationMonitor());

      await tick();

      expect(passes).toHaveLength(1);
      expect(sent).toEqual([]);
      expect(await queued()).toEqual([]);
    });
  });

  describe("when a newer trace overtook the end", () => {
    /** @scenario "An end overtaken by a newer trace is stale and judges nothing" */
    it("sends nothing and lets the end go after its last tick", async () => {
      await insertTraces([
        { trace: "t1", conversation: "c1", minute: 0 },
        { trace: "t2", conversation: "c1", minute: 5 },
      ]);
      await enqueue({ trace: "t1", conversation: "c1", stage: "ended" });
      const { tick, sent } = runnerOver(conversationMonitor());

      for (let run = 0; run < MICROBATCH_MAX_TICKS - 1; run++) await tick();
      expect(await queued()).toHaveLength(1);
      await tick();

      expect(sent).toEqual([]);
      expect(await queued()).toEqual([]);
    });
  });

  describe("when an unmerged version of an earlier trace reads as the latest", () => {
    /** @scenario "An end read before its conversation's rows settle is judged on a later tick" */
    it("waits, then judges the end with the row read at that tick", async () => {
      await insertTraces([
        { trace: "t1", conversation: "c1", minute: 0 },
        { trace: "t2", conversation: "c1", minute: 1 },
        { trace: "t1", conversation: "c1", minute: 9 },
      ]);
      await enqueue({ trace: "t2", conversation: "c1", stage: "ended" });
      const { tick, sent } = runnerOver(conversationMonitor());

      await tick();
      expect(sent).toEqual([]);
      expect(await queued()).toHaveLength(1);

      await client.command({
        query:
          `ALTER TABLE ${DATABASE}.traces DELETE WHERE TraceId = {trace:String} ` +
          `AND OccurredAt > (SELECT OccurredAt FROM ${DATABASE}.traces WHERE TraceId = {end:String})`,
        query_params: { trace: id("t1"), end: id("t2") },
        clickhouse_settings: { mutations_sync: "2" },
      });
      await tick();

      expect(sent).toEqual([
        expect.objectContaining({
          traceId: id("t2"),
          microbatch: expect.objectContaining({ variables: { turns: 2 } }),
        }),
      ]);
      expect(await queued()).toEqual([]);
    });
  });

  describe("when the query keeps the live application's traffic", () => {
    /** @scenario "Ten of twenty conversations are judged at conversation level" */
    it("judges the ten application conversations and none of the ten simulations", async () => {
      const indexes = Array.from({ length: 20 }, (_, index) => index);
      const originOf = (index: number) => {
        if (index >= 10) return "simulation";
        return index < 3 ? "" : "application";
      };
      await insertTraces(
        indexes.map((index) => ({
          trace: `t${index}`,
          conversation: `c${index}`,
          minute: index,
          origin: originOf(index),
        })),
      );
      for (const index of indexes) {
        await enqueue({ trace: `t${index}`, conversation: `c${index}`, stage: "ended" });
      }
      const { tick, sent } = runnerOver(
        conversationMonitor(
          "SELECT TraceId, ConversationId, TraceCount AS turns FROM conversations " +
            `WHERE ${applicationTrafficConditionOf("conversation")}`,
        ),
      );

      for (let run = 0; run < MICROBATCH_MAX_TICKS; run++) await tick();

      const judged = sent.map((item) => String(item.threadId));
      expect(judged.toSorted((left, right) => left.localeCompare(right))).toEqual(
        indexes.slice(0, 10).map((index) => id(`c${index}`)),
      );
      expect(await queued()).toEqual([]);
    });
  });

  describe("when the query does not match the ended conversation", () => {
    /** @scenario "An end the query does not match is checked again, then leaves" */
    it("checks the end on each tick, then lets it go", async () => {
      await insertTraces([{ trace: "t1", conversation: "c1", minute: 0 }]);
      await enqueue({ trace: "t1", conversation: "c1", stage: "ended" });
      const { tick, sent } = runnerOver(
        conversationMonitor(
          "SELECT TraceId, ConversationId, TraceCount AS turns FROM conversations WHERE TraceCount > 5",
        ),
      );

      for (let run = 0; run < MICROBATCH_MAX_TICKS; run++) await tick();

      expect(passes).toHaveLength(MICROBATCH_MAX_TICKS);
      expect(sent).toEqual([]);
      expect(await queued()).toEqual([]);
    });
  });
});
