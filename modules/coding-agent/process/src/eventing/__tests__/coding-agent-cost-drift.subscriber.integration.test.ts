/**
 * @vitest-environment node
 * The cost-drift subscriber on the real group queue over Redis, staged by the eventing runtime from
 * the subscriber's own options: a dropped dedup option fails here, not only in a unit test.
 * @see specs/trace-processing/coding-agent-cost.feature
 */
import { randomUUID } from "node:crypto";

import {
  type CodingAgentProcessingEvent,
  logFactsContributedEventSchema,
  metricFactsContributedEventSchema,
  SPAN_FACTS_CONTRIBUTED_EVENT_TYPE,
  SPAN_FACTS_CONTRIBUTED_EVENT_VERSION_LATEST,
  spanFactsContributedEventSchema,
} from "@langwatch/coding-agent-contract";
import {
  createEventingGroupQueueFactory,
  createTenantId,
  defineAggregate,
  definePipeline,
  EventSourcing,
  InMemoryProcessStore,
} from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import { longestRetryChainMs } from "@langwatch/group-queue";
import { createRecordingMeterProvider } from "@langwatch/observability/metrics/testing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { RedisContainer, type StartedRedisContainer } from "@testcontainers/redis";
import Redis from "ioredis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { ClaudeAnswersTraceCanonicalisation } from "../../__tests__/fixtures/trace-canonicalisation.fixture.ts";
import { OtelCodingAgentCostMetricsService } from "../../services/coding-agent-cost-metrics.service.ts";
import type { CodingAgentCostEstimator } from "../../services/model-catalog-cost-estimator.service.ts";
import { createCodingAgentCostDriftSubscriber } from "../coding-agent-cost-drift.subscriber.ts";

const QUEUE_PREFIX = "test/cost-drift-dedup";
const TENANT_ID = "project-cost-drift";
const TRACE_ID = "c0ffee00c0ffee00c0ffee00c0ffee00";
const MODEL = "claude-opus-4-7";
/** A second call on the same session, queued last: once it is counted, every earlier job ran. */
const SENTINEL_MODEL = "claude-sonnet-4-5";
const PRICE_USD = 0.002;
const WAIT = { timeout: 15_000, interval: 50 };

let redis: Redis;
let redisContainer: StartedRedisContainer | null = null;
let metricsHarness: ReturnType<typeof createRecordingMeterProvider>;
let runtimes: EventSourcing[] = [];
let connections: Redis[] = [];

/** The pipeline's events with only the real cost-drift subscriber mounted, named as production. */
function costDriftPipeline() {
  return definePipeline({
    name: "coding_agent_processing",
    aggregate: defineAggregate({ type: "coding_agent_session" }),
  })
    .withEvents([
      spanFactsContributedEventSchema,
      logFactsContributedEventSchema,
      metricFactsContributedEventSchema,
    ])
    .withEventSubscriber(
      "codingAgentCostDrift",
      createCodingAgentCostDriftSubscriber({
        metrics: OtelCodingAgentCostMetricsService.create(),
        modelProviders: createApiFixture<CodingAgentCostEstimator>({
          estimateCost: () => PRICE_USD,
        }),
        traceCanonicalisation: ClaudeAnswersTraceCanonicalisation.create(),
      }),
    )
    .build();
}

/** One worker process: its own Redis connection, event store, counters and seen-set. */
async function workerProcess({ connection, queueName }: { connection: Redis; queueName: string }) {
  const eventing = new EventSourcing({
    eventStore: EventStoreMemory.createForTesting(),
    processStore: InMemoryProcessStore.createForTesting(),
    executionTarget: "worker",
    consumersEnabled: true,
    queueFactory: createEventingGroupQueueFactory({ dependencies: { redis: connection } }),
    queueName,
  });
  runtimes.push(eventing);
  const registered = eventing.register(costDriftPipeline());
  await eventing.globalQueue?.waitUntilReady();
  return {
    eventing,
    append: (event: CodingAgentProcessingEvent) =>
      registered.service.storeEvents([event], { tenantId: createTenantId(TENANT_ID) }),
  };
}

/** One append of a pi model call's span: a fresh event id, the fold's stable idempotency key. */
function spanAppend({
  id,
  spanId,
  model,
  at,
}: {
  id: string;
  spanId: string;
  model: string;
  at: number;
}): CodingAgentProcessingEvent {
  return spanFactsContributedEventSchema.parse({
    id,
    aggregateId: "pi-session-1",
    aggregateType: "coding_agent_session",
    tenantId: TENANT_ID,
    createdAt: at,
    occurredAt: at,
    type: SPAN_FACTS_CONTRIBUTED_EVENT_TYPE,
    version: SPAN_FACTS_CONTRIBUTED_EVENT_VERSION_LATEST,
    idempotencyKey: `${TENANT_ID}:${TRACE_ID}:${spanId}`,
    data: {
      tenantId: TENANT_ID,
      sessionId: "pi-session-1",
      sessionKeySource: "provider",
      agent: "pi",
      occurredAt: at,
      traceId: TRACE_ID,
      spanId,
      name: "pi.ai.request",
      startTimeUnixMs: at,
      endTimeUnixMs: at + 1_500,
      statusCode: 0,
      scopeName: null,
      facts: {
        "pi.session.id": "pi-session-1",
        "gen_ai.request.model": model,
        "gen_ai.usage.input_tokens": 120,
        "gen_ai.usage.output_tokens": 30,
      },
    },
  });
}

function computedCost(model: string): number | undefined {
  return metricsHarness.valueOf("coding_agent_cost_computed_usd_total", { agent: "pi", model });
}

/** Another process's own connection to the same Redis. */
function secondConnection(): Redis {
  const connection = redis.duplicate();
  connections.push(connection);
  return connection;
}

/** The subscriber's dedup keys on this test's queue. */
async function costDriftDedupKeys(queueName: string): Promise<string[]> {
  const keys = await redis.keys(`*${queueName}*:gq:dedup:*`);
  return keys.filter((key) => key.includes("/codingAgentCostDrift/"));
}

describe("codingAgentCostDrift subscriber on the group queue", () => {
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
    await redis.quit();
    await redisContainer?.stop();
  });

  beforeEach(() => {
    metricsHarness = createRecordingMeterProvider();
    metricsHarness.install();
  });

  afterEach(async () => {
    await Promise.all(runtimes.map((runtime) => runtime.close().catch(() => undefined)));
    runtimes = [];
    await Promise.all(connections.map((connection) => connection.quit()));
    connections = [];
    metricsHarness.uninstall();
    // Scoped to this suite's own queues, never flushdb().
    const keys = await redis.keys(`*${QUEUE_PREFIX}/*`);
    if (keys.length > 0) await redis.del(...keys);
  });

  describe("given a span whose cost-drift job already ran before its worker restarted", () => {
    /** @scenario "A span contributed again after the queue window is counted once" */
    it("counts the re-sent span's cost once, on a worker with an empty seen-set", async () => {
      const queueName = `${QUEUE_PREFIX}/${randomUUID().slice(0, 8)}`;
      const base = Date.now();
      const before = await workerProcess({ connection: redis, queueName });
      await before.append(
        spanAppend({ id: "span-append-1", spanId: "span-1", model: MODEL, at: base }),
      );
      await vi.waitFor(() => expect(computedCost(MODEL)).toBe(PRICE_USD), WAIT);
      await before.eventing.close();

      const after = await workerProcess({ connection: secondConnection(), queueName });
      await after.append(
        spanAppend({ id: "span-append-2", spanId: "span-1", model: MODEL, at: base + 1 }),
      );
      await after.append(
        spanAppend({ id: "sentinel", spanId: "span-2", model: SENTINEL_MODEL, at: base + 2 }),
      );
      await vi.waitFor(() => expect(computedCost(SENTINEL_MODEL)).toBe(PRICE_USD), WAIT);

      expect(computedCost(MODEL)).toBe(PRICE_USD);
    }, 60_000);

    it("keeps the fact's short hashed dedup key past the longest retry chain", async () => {
      const queueName = `${QUEUE_PREFIX}/${randomUUID().slice(0, 8)}`;
      const worker = await workerProcess({ connection: redis, queueName });

      await worker.append(
        spanAppend({ id: "span-append-1", spanId: "span-1", model: MODEL, at: Date.now() }),
      );
      await vi.waitFor(() => expect(computedCost(MODEL)).toBe(PRICE_USD), WAIT);

      const keys = await costDriftDedupKeys(queueName);
      expect(keys).toHaveLength(1);
      expect(keys[0]).toMatch(/\/[0-9a-f]{32}$/);
      expect(await redis.pttl(keys[0]!)).toBeGreaterThan(longestRetryChainMs());
    }, 60_000);
  });

  describe("given two worker processes on one shared queue", () => {
    /** @scenario "A span contributed by two processes is counted once" */
    it("counts the span's cost once when each process contributes it", async () => {
      const queueName = `${QUEUE_PREFIX}/${randomUUID().slice(0, 8)}`;
      const base = Date.now();
      const first = await workerProcess({ connection: redis, queueName });
      const second = await workerProcess({ connection: secondConnection(), queueName });

      await Promise.all([
        first.append(spanAppend({ id: "span-append-1", spanId: "span-1", model: MODEL, at: base })),
        second.append(
          spanAppend({ id: "span-append-2", spanId: "span-1", model: MODEL, at: base + 1 }),
        ),
      ]);
      await second.append(
        spanAppend({ id: "sentinel", spanId: "span-2", model: SENTINEL_MODEL, at: base + 2 }),
      );
      await vi.waitFor(() => expect(computedCost(SENTINEL_MODEL)).toBe(PRICE_USD), WAIT);

      expect(computedCost(MODEL)).toBe(PRICE_USD);
    }, 60_000);
  });
});
