import { type ClickHouseClient, createClient } from "@clickhouse/client";
import {
  type AnalyticsApi,
  LangWatchQLAppFunctionKeyCapError,
  LangWatchQLRateLimitedError,
  type LangWatchQLProtections,
  LangWatchQLResultTooLargeError,
} from "@langwatch/analytics-contract";
/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-microbatch.feature
 * @see modules/evaluation/specs/online-evaluation-deterministic.feature
 * One project's micro-batch over the Redis queue, with its page passes on ClickHouse against a
 * scratch `traces` table holding the view's columns, read inside the page wrapper. ADR-246.
 */
import type { AuthzApi } from "@langwatch/authz-contract";
import type { ExecuteEvaluationCommandData } from "@langwatch/evaluation-contract";
import { generate } from "@langwatch/ksuid";
import type {
  MonitorApi,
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
  queuedTraceOf,
} from "../../../../rules/evaluation-microbatch.rules.ts";
import { EvaluationMicrobatchRunService } from "../evaluation-microbatch-run.service.ts";

const clickHouseUrl =
  process.env.LANGWATCH_TEST_CLICKHOUSE_URL ??
  process.env.TEST_CLICKHOUSE_URL ??
  process.env.CI_CLICKHOUSE_URL;
const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;

const RUN = generate("test").toString().toLowerCase();
const DATABASE = `online_microbatch_${RUN}`;
const OCCURRED_AT = Date.UTC(2026, 11, 13, 10, 0, 0);
const PROTECTIONS: LangWatchQLProtections = {
  catalogue: { permissions: [] },
  canSeeCosts: true,
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
};
const QUERY =
  "SELECT TraceId, CapturedInput AS question FROM traces " +
  "WHERE positionCaseInsensitive(CapturedInput, 'refund') > 0";

function planOf({ dependsOn = [] }: { dependsOn?: string[] } = {}): MonitorMatchPlan {
  return {
    version: 2,
    mode: "microbatch",
    conditions: [
      {
        text: "positionCaseInsensitive(CapturedInput, 'refund') > 0",
        kind: "custom",
        reads: [],
        runsOn: "trace_microbatch",
        dependsOn: dependsOn[0] ?? null,
        filter: null,
      },
    ],
    end: null,
    reads: [],
    dependsOn,
    variables: [{ name: "question", appFunction: null, text: "CapturedInput", source: null }],
  };
}

function monitorOf(input: {
  id: string;
  plan?: MonitorMatchPlan;
  enabled?: boolean;
  query?: string;
  evaluator?: Record<string, unknown>;
}): MonitorWithEvaluator {
  return buildMonitor({
    id: input.id,
    enabled: input.enabled ?? true,
    executionMode: "ON_MESSAGE",
    level: "trace",
    query: input.query ?? QUERY,
    matchPlan: input.plan ?? planOf(),
    ...(input.evaluator === undefined ? {} : { evaluator: input.evaluator }),
  });
}

/** The evaluator a monitor built without a version number runs, as a match names it. */
const UNVERSIONED = { id: "evaluator-test", version: null };

/** A deterministic evaluation: every row is a result, `matched` read from the page pass. */
const DETERMINISTIC_QUERY =
  "SELECT TraceId, positionCaseInsensitive(CapturedInput, 'refund') > 0 AS matched FROM traces";

function deterministicMonitorOf({ id }: { id: string }): MonitorWithEvaluator {
  return monitorOf({
    id,
    query: DETERMINISTIC_QUERY,
    plan: {
      ...planOf(),
      mode: "streaming",
      conditions: [],
      variables: [{ name: "matched", appFunction: null, text: "matched", source: null }],
    },
    evaluator: {
      type: "evaluator",
      config: { evaluatorType: "langwatch/query", settings: { column: "matched" } },
    },
  });
}

describe.skipIf(!clickHouseUrl || !redisUrl)("the online evaluation micro-batch run", () => {
  let client: ClickHouseClient;
  let inDatabase: ClickHouseClient;
  let redis: RedisConnection;
  let queue: RedisEvaluationMicrobatchQueueRepository;
  let project: string;
  let pageSizes: number[];
  let failPages: number;
  /** Most distinct conversations one pass may hydrate; past it the pass is refused. */
  let keyCap: number | undefined;
  /** Most rows that fit under the hydrated byte ceiling; past it the page is cut. */
  let rowCeiling: number | undefined;
  let failSends: number;
  /** Most traces whose raw result fits the result ceiling; past it the pass is refused. */
  let resultCap: number | undefined;
  /** Passes refused at the project's per-minute LangWatchQL limit before one is admitted. */
  let rateLimited: number;

  async function insertTraces(rows: { traceId: string; input: string }[]) {
    await client.insert({
      table: `${DATABASE}.traces`,
      format: "JSONEachRow",
      values: rows.map((row) => ({
        TenantId: project,
        TraceId: row.traceId,
        CapturedInput: row.input,
      })),
    });
  }

  async function enqueue(monitorId: string, traceIds: string[]) {
    for (const traceId of traceIds) {
      const data: ExecuteEvaluationCommandData = {
        tenantId: project,
        traceId,
        evaluationId: `evaluation-${traceId}`,
        evaluatorId: monitorId,
        evaluatorType: "langevals/llm_boolean",
        occurredAt: OCCURRED_AT,
      };
      await queue.enqueue({
        projectId: project,
        monitorId,
        slot: traceId,
        entry: queuedTraceOf(data),
        now: 0,
        maxQueued: 100_000,
      });
    }
  }

  /** Queues a run that follows `upstream`'s result on the trace, as a dependent evaluation does. */
  async function enqueueDependent({
    monitorId,
    upstream,
    traceId,
  }: {
    monitorId: string;
    upstream: string;
    traceId: string;
  }) {
    const data: ExecuteEvaluationCommandData = {
      tenantId: project,
      traceId,
      evaluationId: `evaluation-${traceId}-${monitorId}`,
      evaluatorId: monitorId,
      evaluatorType: "langevals/llm_boolean",
      occurredAt: OCCURRED_AT,
      dependency: { evaluatorId: upstream, evaluationId: `evaluation-${traceId}-${upstream}` },
    };
    await queue.enqueue({
      projectId: project,
      monitorId,
      slot: `${traceId}/${data.evaluationId}`,
      entry: queuedTraceOf(data),
      now: 0,
      maxQueued: 100_000,
    });
  }

  async function insertUpstreamResult({
    traceId,
    evaluatorId,
    evaluationId = `evaluation-${traceId}-${evaluatorId}`,
  }: {
    traceId: string;
    evaluatorId: string;
    evaluationId?: string;
  }) {
    await client.insert({
      table: `${DATABASE}.evaluations`,
      format: "JSONEachRow",
      values: [
        {
          TenantId: project,
          TraceId: traceId,
          EvaluatorId: evaluatorId,
          EvaluationId: evaluationId,
          Status: "processed",
        },
      ],
    });
  }

  /** Analytics answering the run's page pass from ClickHouse, as the page wrapper reads it. */
  const analytics = createApiFixture<AnalyticsApi>({
    resolveApiKeyRunCaller: async ({ projectId }) => ({ id: projectId, lwqlKey: "microbatch-key" }),
    resolveSavedBackgroundQueryProtections: async () => PROTECTIONS,
    assertLangWatchQLWithinBounds: async () => {
      if (rateLimited > 0) {
        rateLimited -= 1;
        throw new LangWatchQLRateLimitedError({ retryAfterSeconds: 30 });
      }
    },
    validateLangWatchQL: () => ({ parameters: [], appFunctions: [] }),
    hydrateLangWatchQLTextPage: async ({ project: caller, sql, traceIds }) => {
      pageSizes.push(traceIds.length);
      if (failPages > 0) {
        failPages -= 1;
        throw new Error("ClickHouse is down");
      }
      if (resultCap !== undefined && traceIds.length > resultCap) {
        throw new LangWatchQLResultTooLargeError(8_000_000);
      }
      if (keyCap !== undefined && traceIds.length > keyCap) {
        throw new LangWatchQLAppFunctionKeyCapError({
          keyKind: "thread",
          cap: keyCap,
          distinct: traceIds.length,
          functions: ["conversation"],
        });
      }
      const result = await inDatabase.query({
        query:
          `SELECT * FROM (${sql}) AS q WHERE q.TraceId IN {trace_ids:Array(String)} ` +
          `AND q.TraceId IN (SELECT TraceId FROM traces WHERE TenantId = {tenant:String})`,
        format: "JSONEachRow",
        query_params: { trace_ids: [...traceIds], tenant: caller.id },
      });
      const rows = (await result.json()) as Record<string, unknown>[];
      return rowCeiling !== undefined && rows.length > rowCeiling
        ? { rows: rows.slice(0, rowCeiling), isComplete: false }
        : { rows, isComplete: true };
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

  function runnerOver(input: {
    monitors: MonitorWithEvaluator[];
    /** `unreadable` makes the flag read throw. */
    flagOn?: boolean | "unreadable";
    now?: () => number;
    /** Whether anybody in the project's organization stands; true when absent, and may throw. */
    stands?: () => boolean;
  }) {
    const sent: ExecuteEvaluationCommandData[] = [];
    const byId = new Map(input.monitors.map((monitor) => [monitor.id, monitor]));
    const runner = EvaluationMicrobatchRunService.create({
      queue,
      flag: {
        isOnStrictly: async () => {
          if (input.flagOn === "unreadable") throw new Error("The flag store is down");
          return input.flagOn ?? true;
        },
      },
      monitors: createApiFixture<MonitorApi>({ findById: async ({ id }) => byId.get(id) }),
      projects: createApiFixture<ProjectApi>({ findOrganizationId: async () => "organization-1" }),
      authz: createApiFixture<AuthzApi>({
        getStanding: async () => ({ person: true, organization: input.stands?.() ?? true }),
      }),
      analytics,
      traces,
      lifecycle: { monitorQueryRefused: async () => undefined },
      dispatch: async (data) => {
        if (failSends > 0) {
          failSends -= 1;
          throw new Error("The queue refused the send");
        }
        sent.push(data);
      },
      now: input.now ?? (() => 1_000),
    });
    return { runner, sent };
  }

  const queued = async (monitorId: string) =>
    queue.takeDue({ projectId: project, monitorId, now: Number.MAX_SAFE_INTEGER, limit: 5_000 });

  beforeAll(async () => {
    client = createClient({ url: clickHouseUrl });
    await client.command({ query: `CREATE DATABASE IF NOT EXISTS ${DATABASE}` });
    await client.command({
      query:
        `CREATE TABLE ${DATABASE}.traces (TenantId String, TraceId String, CapturedInput String) ` +
        "ENGINE = MergeTree ORDER BY TraceId",
    });
    await client.command({
      query:
        `CREATE TABLE ${DATABASE}.evaluations (TenantId String, TraceId String, EvaluatorId String, ` +
        "EvaluationId String, Status String) ENGINE = MergeTree ORDER BY TraceId",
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
    project = `project_microbatch_${generate("test").toString().toLowerCase()}`;
    pageSizes = [];
    failPages = 0;
    keyCap = undefined;
    rowCeiling = undefined;
    failSends = 0;
    resultCap = undefined;
    rateLimited = 0;
  });

  afterAll(async () => {
    const keys = await redis?.keys("evaluation:microbatch:{project_microbatch_*");
    if (keys?.length) await redis.del(...keys);
    await redis?.quit();
    await inDatabase?.close();
    await client?.command({ query: `DROP DATABASE IF EXISTS ${DATABASE}` });
    await client?.close();
  });

  describe("given the Redis queue", () => {
    /** @scenario "A trace queued twice keeps its first entry" */
    it("holds a trace queued twice once, with its first entry", async () => {
      const first = queuedTraceOf({
        tenantId: project,
        traceId: "t1",
        evaluationId: "evaluation-first",
        evaluatorId: "m1",
        evaluatorType: "langevals/llm_boolean",
        occurredAt: OCCURRED_AT,
      });
      const second = { ...first, data: { ...first.data, evaluationId: "evaluation-second" } };
      const key = { projectId: project, monitorId: "m1", slot: "t1", now: 0, maxQueued: 10 };

      expect(await queue.enqueue({ ...key, entry: first })).toBe("queued");
      expect(await queue.enqueue({ ...key, entry: second })).toBe("present");

      const held = await queued("m1");
      expect(held).toHaveLength(1);
      expect(held[0]!.entry?.data.evaluationId).toBe("evaluation-first");
    });

    /** @scenario "A monitor's queue is bounded" */
    it("queues nothing past the most traces a queue keeps", async () => {
      const entry = (traceId: string) =>
        queuedTraceOf({
          tenantId: project,
          traceId,
          evaluationId: `evaluation-${traceId}`,
          evaluatorId: "m1",
          evaluatorType: "langevals/llm_boolean",
          occurredAt: OCCURRED_AT,
        });
      const key = { projectId: project, monitorId: "m1", now: 0, maxQueued: 2 };

      await queue.enqueue({ ...key, slot: "t1", entry: entry("t1") });
      await queue.enqueue({ ...key, slot: "t2", entry: entry("t2") });

      expect(await queue.enqueue({ ...key, slot: "t3", entry: entry("t3") })).toBe("full");
      expect((await queued("m1")).map((one) => one.slot)).toEqual(["t1", "t2"]);
    });

    /** @scenario "A trace queued again lists its project again" */
    it("lists the project again when a queued trace is queued again", async () => {
      await enqueue("m1", ["t1"]);
      await redis.zrem("evaluation:microbatch:projects", project);

      await enqueue("m1", ["t1"]);

      expect(await queue.findProjects({ limit: 100_000 })).toContain(project);
      expect((await queued("m1")).map((one) => one.slot)).toEqual(["t1"]);
    });

    /** @scenario "A retried trace that left the queue is not written back" */
    it("writes back no entry for a trace that left the queue", async () => {
      await enqueue("m1", ["t1"]);
      const [taken] = await queued("m1");
      await queue.remove({ projectId: project, monitorId: "m1", slots: ["t1"] });

      await queue.retry({
        projectId: project,
        monitorId: "m1",
        traces: [{ slot: "t1", entry: taken!.entry! }],
        dueAt: 5,
      });

      expect(await queued("m1")).toEqual([]);
      expect(await redis.hlen(`evaluation:microbatch:{${project}}:entries:m1`)).toBe(0);
    });

    it("keeps a project listed while one of its monitors holds a trace, listing it again", async () => {
      await enqueue("m1", ["t1"]);
      await redis.zrem("evaluation:microbatch:projects", project);

      await queue.settleProject({ projectId: project, now: 10 });

      expect(await queue.findProjects({ limit: 100_000 })).toContain(project);
    });
  });

  /** @scenario "A matched trace is judged with the variables the statement selected" */
  it("judges a matched trace with the variables the statement selected", async () => {
    await insertTraces([{ traceId: "t-match", input: "Where is my refund?" }]);
    await enqueue("m1", ["t-match"]);
    const { runner, sent } = runnerOver({ monitors: [monitorOf({ id: "m1" })] });

    await runner.runProject({ projectId: project });

    expect(pageSizes).toEqual([1]);
    expect(sent).toEqual([
      expect.objectContaining({
        traceId: "t-match",
        evaluationId: "evaluation-t-match",
        microbatch: {
          variables: { question: "Where is my refund?" },
          evaluator: null,
          parameters: {},
        },
      }),
    ]);
    expect(await queued("m1")).toEqual([]);
    expect(await queue.findMonitors({ projectId: project })).toEqual([]);
    expect(await queue.findProjects({ limit: 100_000 })).not.toContain(project);
  });

  /** @scenario "A matched trace carries the evaluator version its monitor ran at the read" */
  it("sends a match naming the evaluator and the version its monitor ran at the read", async () => {
    await insertTraces([{ traceId: "t-version", input: "refund, please" }]);
    await enqueue("m-version", ["t-version"]);
    const monitor = monitorOf({
      id: "m-version",
      evaluator: {
        id: "evaluator-versioned",
        version: 1,
        type: "evaluator",
        config: { evaluatorType: "langevals/llm_boolean", settings: { prompt: "v1" } },
      },
    });
    const { runner, sent } = runnerOver({ monitors: [monitor] });

    await runner.runProject({ projectId: project });

    expect(sent).toEqual([
      expect.objectContaining({
        traceId: "t-version",
        microbatch: {
          variables: { question: "refund, please" },
          evaluator: { id: "evaluator-versioned", version: 1 },
          parameters: {},
        },
      }),
    ]);
  });

  /** @scenario "A matched trace's deterministic result is reported from the page pass" */
  it("sends every row of a deterministic evaluation with its column, even on a streaming plan", async () => {
    await insertTraces([
      { traceId: "t-det-yes", input: "refund please" },
      { traceId: "t-det-no", input: "opening hours?" },
    ]);
    await enqueue("m-det", ["t-det-yes", "t-det-no"]);
    const { runner, sent } = runnerOver({ monitors: [deterministicMonitorOf({ id: "m-det" })] });

    await runner.runProject({ projectId: project });

    expect(pageSizes).toEqual([2]);
    const byTrace = Object.fromEntries(sent.map((one) => [one.traceId, one.microbatch]));
    expect(byTrace).toEqual({
      "t-det-yes": { variables: { matched: 1 }, evaluator: UNVERSIONED, parameters: {} },
      "t-det-no": { variables: { matched: 0 }, evaluator: UNVERSIONED, parameters: {} },
    });
    expect(await queued("m-det")).toEqual([]);
  });

  /** @scenario "A trace that exists but does not match leaves the queue without a run" */
  it("lets go of a projected trace the statement does not match", async () => {
    await insertTraces([{ traceId: "t-other", input: "What are your opening hours?" }]);
    await enqueue("m1", ["t-other"]);
    const { runner, sent } = runnerOver({ monitors: [monitorOf({ id: "m1" })] });

    await runner.runProject({ projectId: project });

    expect(sent).toEqual([]);
    expect(await queued("m1")).toEqual([]);
  });

  /** @scenario "A trace not projected yet is checked again on the next ticks" */
  it("keeps a trace not projected yet, and judges it once it is", async () => {
    await enqueue("m1", ["t-late"]);
    let now = 1_000;
    const { runner, sent } = runnerOver({ monitors: [monitorOf({ id: "m1" })], now: () => now });

    await runner.runProject({ projectId: project });

    expect(sent).toEqual([]);
    expect((await queued("m1")).map((one) => one.entry?.ticks)).toEqual([1]);

    await insertTraces([{ traceId: "t-late", input: "refund please" }]);
    now += MICROBATCH_TICK_MS;
    await runner.runProject({ projectId: project });

    expect(sent.map((one) => one.traceId)).toEqual(["t-late"]);
    expect(await queued("m1")).toEqual([]);
  });

  /** @scenario "A trace not projected after 3 ticks leaves the queue" */
  it("lets go of a trace never projected after its last tick", async () => {
    await enqueue("m1", ["t-never"]);
    let now = 1_000;
    const { runner, sent } = runnerOver({ monitors: [monitorOf({ id: "m1" })], now: () => now });

    for (let tick = 0; tick < MICROBATCH_MAX_TICKS; tick++) {
      await runner.runProject({ projectId: project });
      now += MICROBATCH_TICK_MS;
    }

    expect(sent).toEqual([]);
    expect(await queued("m1")).toEqual([]);
  });

  /** @scenario "A plan that reads another evaluation's result waits for it" */
  it("keeps a projected trace whose plan reads another evaluation, up to the last tick", async () => {
    await insertTraces([{ traceId: "t-waits", input: "no match yet" }]);
    await enqueue("m1", ["t-waits"]);
    let now = 1_000;
    const { runner } = runnerOver({
      monitors: [monitorOf({ id: "m1", plan: planOf({ dependsOn: ["m-other"] }) })],
      now: () => now,
    });

    await runner.runProject({ projectId: project });
    expect((await queued("m1")).map((one) => one.entry?.ticks)).toEqual([1]);

    now += MICROBATCH_TICK_MS;
    await runner.runProject({ projectId: project });
    now += MICROBATCH_TICK_MS;
    await runner.runProject({ projectId: project });
    expect(await queued("m1")).toEqual([]);
  });

  /** @scenario "A dependent run waits for the result it follows before its ticks count" */
  it("keeps a dependent run uncounted while its upstream result is unreadable, then judges it", async () => {
    await insertTraces([{ traceId: "t-dep", input: "no match yet" }]);
    await insertUpstreamResult({
      traceId: "t-dep",
      evaluatorId: "m-other",
      evaluationId: "an-older-result",
    });
    await enqueueDependent({ monitorId: "m1", upstream: "m-other", traceId: "t-dep" });
    let now = 1_000;
    const { runner, sent } = runnerOver({
      monitors: [monitorOf({ id: "m1", plan: planOf({ dependsOn: ["m-other"] }) })],
      now: () => now,
    });

    for (let tick = 0; tick < MICROBATCH_MAX_TICKS + 2; tick++) {
      await runner.runProject({ projectId: project });
      now += MICROBATCH_TICK_MS;
    }
    const waiting = await queued("m1");
    expect(waiting.map((one) => [one.entry?.ticks, one.entry?.waits])).toEqual([
      [0, MICROBATCH_MAX_TICKS + 2],
    ]);
    expect(sent).toEqual([]);

    await insertUpstreamResult({ traceId: "t-dep", evaluatorId: "m-other" });
    await insertTraces([{ traceId: "t-dep", input: "refund now" }]);
    await runner.runProject({ projectId: project });

    expect(sent.map((one) => one.traceId)).toEqual(["t-dep"]);
    expect(await queued("m1")).toEqual([]);
  });

  /** @scenario "A dependent run waits for the result it follows before its ticks count" */
  it("never judges a dependent run on another result while the one it follows is unreadable", async () => {
    await insertTraces([{ traceId: "t-early", input: "refund now" }]);
    await insertUpstreamResult({
      traceId: "t-early",
      evaluatorId: "m-other",
      evaluationId: "another-result",
    });
    await enqueueDependent({ monitorId: "m1", upstream: "m-other", traceId: "t-early" });
    let now = 1_000;
    const { runner, sent } = runnerOver({
      monitors: [monitorOf({ id: "m1", plan: planOf({ dependsOn: ["m-other"] }) })],
      now: () => now,
    });

    await runner.runProject({ projectId: project });
    expect(sent).toEqual([]);
    expect((await queued("m1")).map((one) => one.entry?.waits)).toEqual([1]);

    await insertUpstreamResult({ traceId: "t-early", evaluatorId: "m-other" });
    now += MICROBATCH_TICK_MS;
    await runner.runProject({ projectId: project });

    expect(sent.map((one) => one.dependency?.evaluationId)).toEqual(["evaluation-t-early-m-other"]);
  });

  /** @scenario "A dependent run waits for the result it follows before its ticks count" */
  it("lets go of a dependent run whose upstream result is readable but does not match", async () => {
    await insertTraces([{ traceId: "t-nomatch", input: "no match" }]);
    await insertUpstreamResult({ traceId: "t-nomatch", evaluatorId: "m-other" });
    await enqueueDependent({ monitorId: "m1", upstream: "m-other", traceId: "t-nomatch" });
    let now = 1_000;
    const { runner, sent } = runnerOver({
      monitors: [monitorOf({ id: "m1", plan: planOf({ dependsOn: ["m-other"] }) })],
      now: () => now,
    });

    for (let tick = 0; tick < MICROBATCH_MAX_TICKS; tick++) {
      await runner.runProject({ projectId: project });
      now += MICROBATCH_TICK_MS;
    }

    expect(sent).toEqual([]);
    expect(await queued("m1")).toEqual([]);
  });

  /** @scenario "A pass that fails counts a tick against its traces" */
  it("counts a tick on a failed pass's traces and still runs the other monitors", async () => {
    await insertTraces([
      { traceId: "t-a", input: "refund a" },
      { traceId: "t-b", input: "refund b" },
    ]);
    await enqueue("m1", ["t-a"]);
    await enqueue("m2", ["t-b"]);
    failPages = 1;
    const { runner, sent } = runnerOver({
      monitors: [monitorOf({ id: "m1" }), monitorOf({ id: "m2" })],
    });

    await runner.runProject({ projectId: project });

    expect(sent).toHaveLength(1);
    const failed = sent[0]!.evaluatorId === "m1" ? "m2" : "m1";
    expect((await queued(failed)).map((one) => one.entry?.ticks)).toEqual([1]);
  });

  /** @scenario "A monitor that no longer runs on the micro-batch has its queue cleared" */
  it("clears the queues of monitors turned off, deleted or saved with a streaming plan", async () => {
    await insertTraces([{ traceId: "t-1", input: "refund" }]);
    for (const id of ["m-off", "m-gone", "m-streaming"]) await enqueue(id, ["t-1"]);
    const { runner, sent } = runnerOver({
      monitors: [
        monitorOf({ id: "m-off", enabled: false }),
        monitorOf({ id: "m-streaming", plan: { ...planOf(), mode: "streaming" } }),
      ],
    });

    await runner.runProject({ projectId: project });

    expect(sent).toEqual([]);
    expect(await queue.findMonitors({ projectId: project })).toEqual([]);
    expect(pageSizes).toEqual([]);
  });

  /** @scenario "A suspended organization's micro-batch judges nothing until the suspension is lifted" */
  it("judges nothing and keeps the queue while nobody in the organization stands", async () => {
    await insertTraces([{ traceId: "t-suspended", input: "refund" }]);
    await enqueue("m1", ["t-suspended"]);
    let stands = false;
    const { runner, sent } = runnerOver({
      monitors: [monitorOf({ id: "m1" })],
      stands: () => stands,
    });

    await runner.runProject({ projectId: project });

    expect(sent).toEqual([]);
    expect(pageSizes).toEqual([]);
    expect((await queued("m1")).map((one) => one.slot)).toEqual(["t-suspended"]);

    stands = true;
    await runner.runProject({ projectId: project });

    expect(sent.map((item) => item.traceId)).toEqual(["t-suspended"]);
  });

  /** @scenario "Turning the editor flag off stops the project's micro-batch" */
  it("judges nothing and leaves the queues to expire when the editor flag is off", async () => {
    await insertTraces([{ traceId: "t-1", input: "refund" }]);
    await enqueue("m1", ["t-1"]);
    const { runner, sent } = runnerOver({ monitors: [monitorOf({ id: "m1" })], flagOn: false });

    await runner.runProject({ projectId: project });

    expect(sent).toEqual([]);
    expect(pageSizes).toEqual([]);
    expect((await queued("m1")).map((one) => one.slot)).toEqual(["t-1"]);
    expect(await redis.pttl(`evaluation:microbatch:{${project}}:queue:m1`)).toBeGreaterThan(0);

    const keys = await redis.keys(`evaluation:microbatch:{${project}}:*`);
    await redis.del(...keys);
    await runner.runProject({ projectId: project });
    expect(await queue.findProjects({ limit: 100_000 })).not.toContain(project);
  });

  /** @scenario "A pass refused for too many conversations is read again in smaller passes" */
  it("reads a pass past the conversation cap again in passes sized to the cap", async () => {
    const ids = Array.from({ length: 300 }, (_, index) => `t-cap-${index}`);
    await insertTraces(ids.map((traceId) => ({ traceId, input: `refund ${traceId}` })));
    await enqueue("m1", ids);
    keyCap = 200;
    const { runner, sent } = runnerOver({ monitors: [monitorOf({ id: "m1" })] });

    await runner.runProject({ projectId: project });

    expect(pageSizes).toEqual([300, 200, 100]);
    expect(new Set(sent.map((one) => one.traceId)).size).toBe(300);
    expect(await queued("m1")).toEqual([]);
  });

  /** @scenario "A pass cut at the hydrated byte ceiling is read again in halves" */
  it("reads a cut pass again in halves and judges every trace", async () => {
    const ids = Array.from({ length: 10 }, (_, index) => `t-cut-${index}`);
    await insertTraces(ids.map((traceId) => ({ traceId, input: `refund ${traceId}` })));
    await enqueue("m1", ids);
    rowCeiling = 4;
    const { runner, sent } = runnerOver({ monitors: [monitorOf({ id: "m1" })] });

    await runner.runProject({ projectId: project });

    expect(pageSizes).toEqual([10, 5, 3, 2, 5, 3, 2]);
    expect(sent.map((one) => one.traceId).toSorted()).toEqual(ids.toSorted());
    expect(await queued("m1")).toEqual([]);
  });

  /** @scenario "A matched trace that could not be sent is sent on the next tick without a tick counted" */
  it("keeps a matched trace whose send failed with its ticks, and sends it next tick", async () => {
    await insertTraces([{ traceId: "t-send", input: "refund" }]);
    await enqueue("m1", ["t-send"]);
    failSends = 1;
    let now = 1_000;
    const { runner, sent } = runnerOver({ monitors: [monitorOf({ id: "m1" })], now: () => now });

    await runner.runProject({ projectId: project });

    expect(sent).toEqual([]);
    expect((await queued("m1")).map((one) => one.entry?.ticks)).toEqual([0]);

    now += MICROBATCH_TICK_MS;
    await runner.runProject({ projectId: project });

    expect(sent).toEqual([
      expect.objectContaining({
        traceId: "t-send",
        microbatch: { variables: { question: "refund" }, evaluator: null, parameters: {} },
      }),
    ]);
    expect(pageSizes).toEqual([1]);
    expect(await queued("m1")).toEqual([]);
  });

  /** @scenario "A pass refused for too large a result is read again in halves" */
  it("reads a pass whose raw result is too large again in halves", async () => {
    const ids = Array.from({ length: 4 }, (_, index) => `t-big-${index}`);
    await insertTraces(ids.map((traceId) => ({ traceId, input: `refund ${traceId}` })));
    await enqueue("m1", ids);
    resultCap = 2;
    const { runner, sent } = runnerOver({ monitors: [monitorOf({ id: "m1" })] });

    await runner.runProject({ projectId: project });

    expect(pageSizes).toEqual([4, 2, 2]);
    expect(sent.map((one) => one.traceId).toSorted()).toEqual(ids.toSorted());
  });

  /** @scenario "A project past its LangWatchQL limit stops its run without counting a tick" */
  it("stops the run at the rate limit, keeping every trace due with no tick counted", async () => {
    await insertTraces([
      { traceId: "t-rl-a", input: "refund a" },
      { traceId: "t-rl-b", input: "refund b" },
    ]);
    await enqueue("m1", ["t-rl-a"]);
    await enqueue("m2", ["t-rl-b"]);
    rateLimited = 1;
    const { runner, sent } = runnerOver({
      monitors: [monitorOf({ id: "m1" }), monitorOf({ id: "m2" })],
    });

    await runner.runProject({ projectId: project });

    expect(sent).toEqual([]);
    expect(pageSizes).toEqual([]);
    for (const monitorId of ["m1", "m2"]) {
      expect((await queued(monitorId)).map((one) => one.entry?.ticks)).toEqual([0]);
    }
    expect(await queue.findProjects({ limit: 100_000 })).toContain(project);

    await runner.runProject({ projectId: project });
    expect(sent.map((one) => one.traceId).toSorted()).toEqual(["t-rl-a", "t-rl-b"]);
  });

  /** @scenario "An unreadable flag keeps the project's queues" */
  it("keeps every queue and the project listed when the flag cannot be read", async () => {
    await insertTraces([{ traceId: "t-1", input: "refund" }]);
    await enqueue("m1", ["t-1"]);
    const { runner, sent } = runnerOver({
      monitors: [monitorOf({ id: "m1" })],
      flagOn: "unreadable",
    });

    await runner.runProject({ projectId: project });

    expect(sent).toEqual([]);
    expect((await queued("m1")).map((one) => one.slot)).toEqual(["t-1"]);
    expect(await queue.findProjects({ limit: 100_000 })).toContain(project);
  });

  /** @scenario "A pass reads at most 1,000 traces and a run drains up to 10 passes" */
  it("reads 1,500 queued traces in passes of 1,000 and 500 and judges them all", async () => {
    const ids = Array.from({ length: 1_500 }, (_, index) => `t-${String(index).padStart(4, "0")}`);
    await insertTraces(ids.map((traceId) => ({ traceId, input: `refund ${traceId}` })));
    await enqueue("m1", ids);
    const { runner, sent } = runnerOver({ monitors: [monitorOf({ id: "m1" })] });

    await runner.runProject({ projectId: project });

    expect(pageSizes).toEqual([1_000, 500]);
    expect(new Set(sent.map((one) => one.traceId)).size).toBe(1_500);
    expect(await queued("m1")).toEqual([]);
  }, 120_000);
});
