import { createRecordingMeterProvider } from "@langwatch/observability/metrics/testing";
import { createTestLogger } from "@langwatch/test-harness";
import IORedis, { type Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { NonRetryableGroupQueueError } from "../errors.ts";
import { GroupQueueProcessor } from "../groupQueue.ts";
import { GroupQueueMetricsCollector } from "../metricsCollector.ts";
import { BLOCKED_WITHOUT_MESSAGE, GroupStagingScripts } from "../scripts.ts";

type TestPayload = {
  id: string;
  groupId: string;
  __pipelineName: string;
  __jobType: string;
  __jobName: string;
};

const ROUTING = {
  pipeline_name: "trace_processing",
  job_type: "projection",
  job_name: "traceSummary",
};
const GROUP_ID = "tenant-a/map/traceSummary/trace:1";

/**
 * Drives a real queue into a blocked group and reads how long it has been blocked: the
 * blocked time on the group's error record and the gauge an alert pages on
 * (specs/blocked-group-age.feature).
 */
describe("GroupQueueProcessor — blocked group age", () => {
  const meter = createRecordingMeterProvider();
  let redis: Redis;
  const queues: GroupQueueProcessor<TestPayload>[] = [];
  const collectors: GroupQueueMetricsCollector[] = [];

  beforeAll(() => {
    meter.install();
    redis = new IORedis(
      process.env.LANGWATCH_TEST_REDIS_URL ?? process.env.REDIS_URL ?? "redis://localhost:6379",
      {
        maxRetriesPerRequest: 0,
      },
    );
  });

  afterEach(async () => {
    for (const collector of collectors.splice(0)) collector.stop();
    await Promise.all(queues.splice(0).map((q) => q.close().catch(() => {})));
    const keys = await redis.keys("{test/gqblockedage/*");
    if (keys.length > 0) await redis.del(...keys);
  });

  afterAll(async () => {
    meter.uninstall();
    await redis.quit();
  });

  /** A queue whose every job fails with `error`, its group blocked once the job is spent. */
  async function blockOneGroup({ error }: { error: Error }) {
    const name = `{test/gqblockedage/${crypto.randomUUID().slice(0, 8)}}`;
    const { logger } = createTestLogger();
    const queue = new GroupQueueProcessor<TestPayload>(
      {
        name,
        groupKey: (p) => p.groupId,
        identify: (p) => p.id,
        process: async () => {
          throw error;
        },
      },
      redis,
      { logger },
    );
    queues.push(queue);
    await queue.waitUntilReady();
    const scripts = new GroupStagingScripts(redis, name);
    const errorKey = `${scripts.getKeyPrefix()}group:${GROUP_ID}:error`;

    const sentAtMs = Date.now();
    await queue.send({
      id: "job-1",
      groupId: GROUP_ID,
      __pipelineName: ROUTING.pipeline_name,
      __jobType: ROUTING.job_type,
      __jobName: ROUTING.job_name,
    });
    await vi.waitFor(
      async () => {
        expect(await redis.sismember(`${scripts.getKeyPrefix()}blocked`, GROUP_ID)).toBe(1);
      },
      { timeout: 15_000, interval: 50 },
    );
    return { name, scripts, logger, errorKey, sentAtMs };
  }

  function startCollector({
    name,
    scripts,
    logger,
  }: {
    name: string;
    scripts: GroupStagingScripts;
    logger: ReturnType<typeof createTestLogger>["logger"];
  }) {
    const collector = new GroupQueueMetricsCollector({
      scripts,
      processingQueue: { length: () => 0 } as never,
      redisConnection: redis,
      queueName: name,
      activeJobCountFn: () => 0,
      metricsIntervalMs: 100,
      logger,
    });
    collectors.push(collector);
    collector.start();
  }

  const agesOf = (name: string) =>
    meter.valuesOf("gq_oldest_blocked_age_milliseconds", { queue_name: name, ...ROUTING });

  describe("given a handler that throws a non-retryable error", () => {
    describe("when the job fails and its group is blocked", () => {
      /** @scenario "A blocked group's age grows from when it was blocked" */
      it("records when it was blocked and reports a growing age under the job's labels", async () => {
        const { name, scripts, logger, errorKey, sentAtMs } = await blockOneGroup({
          error: new NonRetryableGroupQueueError("bad payload"),
        });

        const blockedAtMs = Number(await redis.hget(errorKey, "blockedAt"));
        expect(blockedAtMs).toBeGreaterThanOrEqual(sentAtMs - 1_000);
        expect(blockedAtMs).toBeLessThanOrEqual(Date.now() + 1_000);

        startCollector({ name, scripts, logger });
        const ages = () => agesOf(name);
        await vi.waitFor(() => expect(ages().at(-1)).toBeGreaterThan(0), {
          timeout: 15_000,
          interval: 50,
        });
        const first = ages().at(-1)!;
        await vi.waitFor(() => expect(ages().at(-1)).toBeGreaterThanOrEqual(first + 300), {
          timeout: 15_000,
          interval: 50,
        });
        expect(ages().at(-1)).toBeLessThanOrEqual(Date.now() - blockedAtMs + 1_000);
      });
    });
  });

  describe("given a group blocked before the blocked time was recorded", () => {
    describe("when the collector reads it", () => {
      it("ages it from the blocked job's time, else from its head job's score", async () => {
        const DAY = 24 * 60 * 60 * 1_000;
        const { name, scripts, logger, errorKey } = await blockOneGroup({
          error: new NonRetryableGroupQueueError("bad payload"),
        });
        await redis.hdel(errorKey, "blockedAt");
        await redis.hset(errorKey, "timestamp", String(Date.now() - DAY));

        startCollector({ name, scripts, logger });
        await vi.waitFor(() => expect(agesOf(name).at(-1)).toBeGreaterThanOrEqual(DAY), {
          timeout: 15_000,
          interval: 50,
        });
        expect(agesOf(name).at(-1)).toBeLessThan(DAY + 10_000);

        const jobsKey = `${scripts.getKeyPrefix()}group:${GROUP_ID}:jobs`;
        const [head] = await redis.zrange(jobsKey, 0, 0);
        await redis.zadd(jobsKey, "XX", String(Date.now() - 2 * DAY), head!);
        await redis.del(errorKey);
        await vi.waitFor(() => expect(agesOf(name).at(-1)).toBeGreaterThanOrEqual(2 * DAY), {
          timeout: 15_000,
          interval: 50,
        });
        expect(agesOf(name).at(-1)).toBeLessThan(2 * DAY + 10_000);
      });
    });
  });

  describe("given a job that fails with an error whose message is empty", () => {
    describe("when its group is blocked", () => {
      /** @scenario "A block whose error carries no message still records when it was blocked" */
      it("records the blocked time and a fixed sentence for the missing message", async () => {
        const { errorKey } = await blockOneGroup({ error: new NonRetryableGroupQueueError("") });

        const record = await redis.hgetall(errorKey);
        expect(Number(record.blockedAt)).toBeGreaterThan(0);
        expect(record.message).toBe(BLOCKED_WITHOUT_MESSAGE);
      });
    });
  });
});
