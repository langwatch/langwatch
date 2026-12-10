/**
 * @vitest-environment node
 * @see specs/trace-processing/coding-agent-cost.feature
 */

import {
  type CodingAgentProcessingEvent,
  SPAN_FACTS_CONTRIBUTED_EVENT_TYPE,
  SPAN_FACTS_CONTRIBUTED_EVENT_VERSION_LATEST,
  spanFactsContributedEventSchema,
} from "@langwatch/coding-agent-contract";
import { GroupStagingScripts } from "@langwatch/group-queue/operational";
import { createRecordingMeterProvider } from "@langwatch/observability/metrics/testing";
import { RedisContainer, type StartedRedisContainer } from "@testcontainers/redis";
import Redis from "ioredis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { TestModelProviderService } from "../../__tests__/fixtures/coding-agent-processing.fixture.ts";
import { ClaudeAnswersTraceCanonicalisation } from "../../__tests__/fixtures/trace-canonicalisation.fixture.ts";
import { OtelCodingAgentCostMetricsService } from "../../services/coding-agent-cost-metrics.service.ts";
import { createCodingAgentCostDriftSubscriber } from "../coding-agent-cost-drift.subscriber.ts";

const QUEUE_NAME = "{test/cost-drift-dedup}";
const TENANT_ID = "project-cost-drift";
const OLD_QUEUE_WINDOW_MS = 60_000;

let redis: Redis;
let redisContainer: StartedRedisContainer | null = null;
let metricsHarness: ReturnType<typeof createRecordingMeterProvider>;

function keyPrefix() {
  return `${QUEUE_NAME}:gq:`;
}

/** One worker process: its own Redis connection, staging scripts, counters and seen-set. */
function workerProcess(connection: Redis) {
  return {
    scripts: new GroupStagingScripts(connection, QUEUE_NAME),
    subscriber: createCodingAgentCostDriftSubscriber({
      metrics: OtelCodingAgentCostMetricsService.create(),
      modelProviders: new TestModelProviderService(() => 0.002),
      traceCanonicalisation: ClaudeAnswersTraceCanonicalisation.create(),
    }),
  };
}

/** One append of the pi model call's span: a fresh event id, the fold's stable idempotency key. */
function spanAppend(id: string): CodingAgentProcessingEvent {
  return spanFactsContributedEventSchema.parse({
    id,
    aggregateId: "pi-session-1",
    aggregateType: "coding_agent_session",
    tenantId: TENANT_ID,
    createdAt: Date.now(),
    occurredAt: Date.now(),
    type: SPAN_FACTS_CONTRIBUTED_EVENT_TYPE,
    version: SPAN_FACTS_CONTRIBUTED_EVENT_VERSION_LATEST,
    idempotencyKey: `${TENANT_ID}:c0ffee00c0ffee00c0ffee00c0ffee00:span-1`,
    data: {
      tenantId: TENANT_ID,
      sessionId: "pi-session-1",
      sessionKeySource: "provider",
      agent: "pi",
      occurredAt: 1_000,
      traceId: "c0ffee00c0ffee00c0ffee00c0ffee00",
      spanId: "span-1",
      name: "pi.ai.request",
      startTimeUnixMs: 1_000,
      endTimeUnixMs: 2_500,
      statusCode: 0,
      scopeName: null,
      facts: {
        "pi.session.id": "pi-session-1",
        "gen_ai.request.model": "claude-opus-4-7",
        "gen_ai.usage.input_tokens": 120,
        "gen_ai.usage.output_tokens": 30,
      },
    },
  });
}

function groupIdFor(event: CodingAgentProcessingEvent): string {
  const domainKey = `${event.aggregateType}:${String(event.aggregateId)}`;
  return `${event.tenantId}/subscriber/codingAgentCostDrift/${domainKey}`;
}

function dedupOf(worker: ReturnType<typeof workerProcess>) {
  const dedup = worker.subscriber.options?.deduplication;
  if (dedup === undefined || dedup === "aggregate") throw new Error("expected a dedup config");
  return dedup;
}

/** Stage one append's cost-drift job exactly as the subscriber lane would. */
async function stageCostJob(
  worker: ReturnType<typeof workerProcess>,
  event: CodingAgentProcessingEvent,
) {
  const dedup = dedupOf(worker);
  return worker.scripts.stage({
    stagedJobId: event.id,
    groupId: groupIdFor(event),
    dispatchAfterMs: event.createdAt,
    dedupId: dedup.makeId(event),
    dedupTtlMs: dedup.ttlMs ?? 0,
    jobDataJson: JSON.stringify({ stagedJobId: event.id }),
    shouldExtend: dedup.extend ?? true,
    shouldReplace: dedup.replace ?? true,
    shouldSurviveDispatch: dedup.shouldSurviveDispatch ?? false,
  });
}

/** Stage the append and, when a job was staged, run it on that worker as dispatch would. */
async function contribute(
  worker: ReturnType<typeof workerProcess>,
  event: CodingAgentProcessingEvent,
) {
  const staged = await stageCostJob(worker, event);
  if (staged.isNew) {
    await redis.zrem(`${keyPrefix()}group:${groupIdFor(event)}:jobs`, event.id);
    await worker.subscriber.handle(event, {
      tenantId: TENANT_ID,
      aggregateId: String(event.aggregateId),
    });
  }
  return staged;
}

function computedCost(): number | undefined {
  return metricsHarness.valueOf("coding_agent_cost_computed_usd_total", {
    agent: "pi",
    model: "claude-opus-4-7",
  });
}

describe("codingAgentCostDrift subscriber across processes", () => {
  beforeAll(async () => {
    const configuredUrl = process.env.LANGWATCH_TEST_REDIS_URL ?? process.env.REDIS_URL;
    if (configuredUrl) {
      redis = new Redis(configuredUrl);
    } else {
      redisContainer = await new RedisContainer("redis:alpine").start();
      redis = new Redis(redisContainer.getConnectionUrl());
    }
  }, 120_000);

  afterAll(async () => {
    if (!redis) return;
    const keys = await redis.keys(`${keyPrefix()}*`);
    if (keys.length > 0) await redis.del(...keys);
    await redis.quit();
    await redisContainer?.stop();
  });

  beforeEach(async () => {
    const keys = await redis.keys(`${keyPrefix()}*`);
    if (keys.length > 0) await redis.del(...keys);
    metricsHarness = createRecordingMeterProvider();
    metricsHarness.install();
  });

  afterEach(() => {
    metricsHarness.uninstall();
  });

  describe("given a span whose cost-drift job has already run", () => {
    /** @scenario "A span contributed again after the queue window is counted once" */
    it("stages no second job for the re-sent span", async () => {
      const worker = workerProcess(redis);

      await contribute(worker, spanAppend("span-append-1"));
      const resent = await stageCostJob(worker, spanAppend("span-append-2"));

      expect(resent.isNew).toBe(false);
    });

    it("keeps the span's dedup key alive past the old one-minute queue window", async () => {
      const worker = workerProcess(redis);
      const first = spanAppend("span-append-1");

      await contribute(worker, first);

      const dedupKey = `${keyPrefix()}dedup:${dedupOf(worker).makeId(first)}`;
      expect(await redis.pttl(dedupKey)).toBeGreaterThan(OLD_QUEUE_WINDOW_MS);
    });
  });

  describe("given two worker processes staging onto one shared queue", () => {
    let secondConnection: Redis;

    beforeEach(() => {
      secondConnection = redis.duplicate();
    });

    afterEach(async () => {
      await secondConnection.quit();
    });

    /** @scenario "A span contributed by two processes is counted once" */
    it("counts the span's computed cost once", async () => {
      const first = workerProcess(redis);
      const second = workerProcess(secondConnection);

      await contribute(first, spanAppend("span-append-1"));
      await contribute(second, spanAppend("span-append-2"));

      expect(computedCost()).toBe(0.002);
    });

    it("counts it once while the first process's job is still pending", async () => {
      const first = workerProcess(redis);
      const second = workerProcess(secondConnection);

      const staged = [
        await stageCostJob(first, spanAppend("span-append-1")),
        await stageCostJob(second, spanAppend("span-append-2")),
      ];

      expect(staged.map((result) => result.isNew)).toEqual([true, false]);
    });
  });
});
