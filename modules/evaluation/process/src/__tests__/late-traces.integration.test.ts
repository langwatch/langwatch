import { type ClickHouseClient, createClient } from "@clickhouse/client";
import type { AnalyticsApi, LangWatchQLProtections } from "@langwatch/analytics-contract";
/**
 * @vitest-environment node
 * Traces uploaded hours or a day after they happened: the trigger, the micro-batch and the
 * conversation end over the Redis queue, with page passes on ClickHouse cut at the pass window.
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import {
  EvaluatorExecutionError,
  type ExecuteEvaluationCommandData,
} from "@langwatch/evaluation-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { generate } from "@langwatch/ksuid";
import type {
  MonitorApi,
  MonitorMatchPlan,
  MonitorSummary,
  MonitorWithEvaluator,
} from "@langwatch/monitor-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import {
  ORIGIN_RESOLVED_EVENT_TYPE,
  SPAN_RECEIVED_EVENT_TYPE,
  type TraceApi,
  type TraceSummaryData,
} from "@langwatch/trace-contract";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createTraceEvaluationTrigger } from "../eventing/trace-evaluation-trigger.subscriber.ts";
import { EvaluationExecutionIntentService } from "../features/execution/services/evaluation-execution-intent.service.ts";
import { EvaluationMicrobatchRunService } from "../features/microbatch/services/evaluation-microbatch-run.service.ts";
import { RedisEvaluationMicrobatchQueueRepository } from "../repositories/redis/redis.evaluation-microbatch-queue.repository.ts";
import {
  MICROBATCH_MAX_TICKS,
  MICROBATCH_TICK_MS,
  microbatchSlotOf,
  queuedTraceOf,
} from "../rules/evaluation-microbatch.rules.ts";
import {
  buildExecuteCommand,
  buildExecutionDeps,
  buildMonitor,
} from "./support/evaluation-execution.fixtures.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;
const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DATABASE = `late_traces_${generate("test").toString().toLowerCase()}`;
const MONITOR = "monitor-late";
const PROTECTIONS: LangWatchQLProtections = {
  catalogue: { permissions: [] },
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
};

/** A UTC instant as a DateTime64 column reads it; a bare number would be read as seconds. */
const chTime = (ms: number) => new Date(ms).toISOString().replace("T", " ").replace("Z", "");

function summaryStartedAt({
  startedAt,
  threadId,
}: {
  startedAt: number;
  threadId?: string;
}): TraceSummaryData {
  return {
    traceId: "trace-1",
    traceName: "",
    spanCount: 1,
    totalDurationMs: 100,
    computedIOSchemaVersion: "2025-12-18",
    computedInput: "hello",
    computedOutput: "world",
    timeToFirstTokenMs: null,
    timeToLastTokenMs: null,
    tokensPerSecond: null,
    containsErrorStatus: false,
    containsOKStatus: true,
    errorMessage: null,
    models: [],
    totalCost: null,
    nonBilledCost: null,
    totalPromptTokenCount: null,
    totalCompletionTokenCount: null,
    rootSpanType: null,
    topicId: null,
    subTopicId: null,
    selectedPromptId: null,
    selectedPromptSpanId: null,
    selectedPromptStartTimeMs: null,
    lastUsedPromptId: null,
    lastUsedPromptVersionNumber: null,
    lastUsedPromptVersionId: null,
    lastUsedPromptSpanId: null,
    lastUsedPromptStartTimeMs: null,
    annotationIds: [],
    outputFromRootSpan: false,
    outputSpanEndTimeMs: 0,
    blockedByGuardrail: false,
    containsAi: false,
    containsPrompt: false,
    tokensEstimated: false,
    LastEventOccurredAt: 0,
    occurredAt: startedAt,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    attributes: {
      "langwatch.origin": "application",
      ...(threadId ? { "gen_ai.conversation.id": threadId } : {}),
    },
  };
}

const TRACE_LEVEL: MonitorSummary = {
  id: MONITOR,
  checkType: "langevals/llm_category",
  name: "Category judge",
  threadIdleTimeout: null,
  evaluator: null,
};

/** A conversation monitor read by query: a quiet end is queued per trace. */
const CONVERSATION_LEVEL: MonitorSummary = {
  ...TRACE_LEVEL,
  threadIdleTimeout: 300,
  runsConversationQuery: true,
};

/** What the trigger queues for one uploaded trace. Span events are stamped with their arrival. */
async function queuedFor(input: {
  startedAgoMs: number;
  /** How long the trace's event waited in our queues before the trigger ran. */
  lagMs?: number;
  monitor?: MonitorSummary;
  threadId?: string;
  type?: string;
}): Promise<ExecuteEvaluationCommandData[]> {
  const queued: ExecuteEvaluationCommandData[] = [];
  const startedAt = Date.now() - input.startedAgoMs;
  const arrivedAt = Date.now() - (input.lagMs ?? 0);
  const type = input.type ?? SPAN_RECEIVED_EVENT_TYPE;
  await createTraceEvaluationTrigger({
    findSummary: async () => summaryStartedAt({ startedAt, threadId: input.threadId }),
    featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => false }),
    monitors: { getEnabledOnMessageMonitors: async () => [input.monitor ?? TRACE_LEVEL] },
    queueTraceEvaluation: async (data) => {
      queued.push(data);
    },
    metrics: { loopBlocked: () => undefined },
  })({
    tenantId: "tenant-1",
    traceId: "trace-1",
    event: {
      type,
      // The deferred origin is back-dated to the trace; a span is stamped when it arrives.
      occurredAt: type === ORIGIN_RESOLVED_EVENT_TYPE ? startedAt : arrivedAt,
      createdAt: arrivedAt,
      spanAttributes: [],
    },
  });
  return queued;
}

describe("the trigger on a trace uploaded late", () => {
  /** @scenario "A trace that arrives within three days of its start is queued for evaluation" */
  it.each([23, 30, 71])("queues a trace that started %i hours before it arrived", async (hours) => {
    expect(await queuedFor({ startedAgoMs: hours * HOUR_MS })).toHaveLength(1);
  });

  /** @scenario "A trace that arrives more than three days after its start is not queued" */
  it.each([73, 180 * 24])("queues nothing for a trace %i hours old on arrival", async (hours) => {
    expect(await queuedFor({ startedAgoMs: hours * HOUR_MS })).toEqual([]);
  });

  /** @scenario "The conversation of a trace that arrives late is queued" */
  it("queues the conversation of a trace that started 30 hours before it arrived", async () => {
    const queued = await queuedFor({
      startedAgoMs: 30 * HOUR_MS,
      monitor: CONVERSATION_LEVEL,
      threadId: "thread-1",
    });
    expect(queued.filter((data) => data.conversation?.stage === "ended")).toHaveLength(1);
  });

  /** @scenario "A trace whose event waited over an hour in our queues is still queued for evaluation" */
  it("queues a trace whose event waited 61 minutes in our own queues", async () => {
    expect(await queuedFor({ startedAgoMs: 2 * HOUR_MS, lagMs: 61 * MINUTE_MS })).toHaveLength(1);
  });

  /** @scenario "A trace that passes the limit while it waits in our queues is still queued" */
  it("queues a trace just inside the limit on arrival that passed it in our queues", async () => {
    const startedAgoMs = 72 * HOUR_MS + 10 * MINUTE_MS;
    expect(await queuedFor({ startedAgoMs, lagMs: 30 * MINUTE_MS })).toHaveLength(1);
  });
});

describe("a judge that is briefly unavailable on a trace uploaded late", () => {
  const unavailable = () =>
    new EvaluatorExecutionError("Evaluator cannot be reached", {
      meta: { evaluatorType: "custom/test", retryAfterMs: 5_000 },
      httpStatus: 503,
      retryable: true,
    });

  async function retriesFor(type: string) {
    const [data] = await queuedFor({ startedAgoMs: 20 * HOUR_MS, type });
    const deps = buildExecutionDeps({ executionError: unavailable() });
    await EvaluationExecutionIntentService.create(deps).handle(
      buildExecuteCommand({ occurredAt: data!.occurredAt }),
    );
    return deps.retries.retryEvaluation.mock.calls.length;
  }

  /** @scenario "A judge that is briefly unavailable is tried again on a trace that arrived late" */
  it("tries again when the trace carried its origin", async () => {
    expect(await retriesFor(SPAN_RECEIVED_EVENT_TYPE)).toBe(1);
  });

  /** @scenario "A judge that is briefly unavailable is tried again on a trace that arrived late" */
  it("tries again when the trace's origin was resolved five minutes later", async () => {
    expect(await retriesFor(ORIGIN_RESOLVED_EVENT_TYPE)).toBe(1);
  });
});

const PLAN: MonitorMatchPlan = {
  version: 2,
  mode: "microbatch",
  conditions: [],
  end: null,
  reads: [],
  dependsOn: [],
  variables: [{ name: "question", appFunction: null, text: "CapturedInput", source: null }],
};

const TRACE_MONITOR = buildMonitor({
  id: MONITOR,
  enabled: true,
  executionMode: "ON_MESSAGE",
  level: "trace",
  query:
    "SELECT TraceId, CapturedInput AS question FROM traces WHERE CapturedInput LIKE '%refund%'",
  matchPlan: PLAN,
});

const CONVERSATION_MONITOR = buildMonitor({
  id: MONITOR,
  enabled: true,
  executionMode: "ON_MESSAGE",
  level: "thread",
  query: "SELECT TraceId, ConversationId, TraceCount AS turns FROM conversations",
  matchPlan: {
    ...PLAN,
    mode: "conversation_end",
    end: { onEndedAttribute: false, quietMinutes: 5, conditions: [] },
    variables: [{ name: "turns", appFunction: null, text: "TraceCount", source: null }],
  },
  endRule: { onEndedAttribute: false, alsoEndsWhen: null, quietMinutes: 5 },
});

describe.skipIf(!clickHouseUrl || !redisUrl)("the micro-batch on traces uploaded late", () => {
  let client: ClickHouseClient;
  let redis: RedisConnection;
  let queue: RedisEvaluationMicrobatchQueueRepository;
  let project: string;

  const id = (name: string) => `${project}-${name}`;

  async function upload(rows: { trace: string; agoMs: number; conversation?: string }[]) {
    await client.insert({
      table: `${DATABASE}.uploaded`,
      format: "JSONEachRow",
      values: rows.map((row) => ({
        TenantId: project,
        TraceId: id(row.trace),
        ConversationId: row.conversation ? id(row.conversation) : "",
        OccurredAt: chTime(Date.now() - row.agoMs),
        CapturedInput: "a refund please",
      })),
    });
  }

  /** Queues a trace as the trigger does for a span that arrives now. */
  async function enqueue(input: { trace: string; conversation?: string }) {
    const data: ExecuteEvaluationCommandData = {
      tenantId: project,
      traceId: id(input.trace),
      evaluationId: `evaluation-${input.trace}`,
      evaluatorId: MONITOR,
      evaluatorType: "langevals/llm_category",
      occurredAt: Date.now(),
      ...(input.conversation
        ? { threadId: id(input.conversation), conversation: { stage: "ended" } }
        : {}),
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

  /** Runs the project's micro-batch until every queued trace is judged or has left. */
  async function judged(monitor: MonitorWithEvaluator) {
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
      analytics: createApiFixture<AnalyticsApi>({
        resolveApiKeyRunCaller: async ({ projectId }) => ({ id: projectId, lwqlKey: "key" }),
        resolveSavedBackgroundQueryProtections: async () => PROTECTIONS,
        assertLangWatchQLWithinBounds: async () => undefined,
        validateLangWatchQL: () => ({ parameters: [], appFunctions: [] }),
        // LangWatchQL cuts each view at the pass window on its time column, as `traces` is here.
        hydrateLangWatchQLTextPage: async ({ sql, traceIds, window }) => {
          const result = await client.query({
            query:
              `WITH traces AS (SELECT * FROM ${DATABASE}.uploaded WHERE TenantId = {tenant:String} ` +
              "AND OccurredAt >= fromUnixTimestamp64Milli({from:Int64})), " +
              "conversations AS (SELECT ConversationId, argMax(t.TraceId, t.OccurredAt) AS TraceId, " +
              "toUInt32(uniqExact(t.TraceId)) AS TraceCount FROM traces AS t GROUP BY ConversationId) " +
              `SELECT * FROM (${sql}) AS q WHERE q.TraceId IN {ids:Array(String)}`,
            format: "JSONEachRow",
            query_params: { tenant: project, from: window?.fromMs ?? 0, ids: [...traceIds] },
          });
          return { rows: (await result.json()) as Record<string, unknown>[], isComplete: true };
        },
      }),
      traces: createApiFixture<TraceApi>({ findExistingTraceIds: async () => [] }),
      lifecycle: { monitorQueryRefused: async () => undefined },
      dispatch: async (data) => {
        sent.push(data);
      },
      now: () => clock.now,
    });
    for (let run = 0; run < MICROBATCH_MAX_TICKS; run++) {
      await runner.runProject({ projectId: project });
      clock.now += MICROBATCH_TICK_MS;
    }
    return sent.map((data) => ({
      traceId: data.traceId.slice(project.length + 1),
      variables: data.microbatch?.variables,
    }));
  }

  beforeAll(async () => {
    client = createClient({ url: clickHouseUrl });
    await client.command({ query: `CREATE DATABASE IF NOT EXISTS ${DATABASE}` });
    await client.command({
      query:
        `CREATE TABLE ${DATABASE}.uploaded (TenantId String, TraceId String, ` +
        "ConversationId String, OccurredAt DateTime64(3, 'UTC'), CapturedInput String) " +
        "ENGINE = MergeTree ORDER BY TraceId",
    });
    redis = new RedisConnectionService().connect({
      url: redisUrl,
      clusterEndpoints: undefined,
      dbIndex: undefined,
    })!;
    queue = RedisEvaluationMicrobatchQueueRepository.create({ redis });
  });

  beforeEach(() => {
    project = `project_late_${generate("test").toString().toLowerCase()}`;
  });

  afterAll(async () => {
    const keys = await redis?.keys("evaluation:microbatch:{project_late_*");
    if (keys?.length) await redis.del(...keys);
    await redis?.quit();
    await client?.command({ query: `DROP DATABASE IF EXISTS ${DATABASE}` });
    await client?.close();
  });

  /** @scenario "The micro-batch judges a queued trace that arrived within three days of its start" */
  it.each([23, 30, 71])("judges a queued trace that started %i hours before", async (hours) => {
    await upload([{ trace: "t1", agoMs: hours * HOUR_MS }]);
    await enqueue({ trace: "t1" });

    expect(await judged(TRACE_MONITOR)).toEqual([expect.objectContaining({ traceId: "t1" })]);
  });

  /** @scenario "A conversation uploaded late in one go is judged once, with every turn" */
  it("judges a conversation uploaded in one go once, on its last trace, with every turn", async () => {
    const turns = ["t1", "t2", "t3"];
    await upload(
      turns.map((trace, index) => ({
        trace,
        conversation: "c1",
        agoMs: 30 * HOUR_MS - index * MINUTE_MS,
      })),
    );
    for (const trace of turns) await enqueue({ trace, conversation: "c1" });

    expect(await judged(CONVERSATION_MONITOR)).toEqual([
      { traceId: "t3", variables: { turns: 3 } },
    ]);
  });
});
