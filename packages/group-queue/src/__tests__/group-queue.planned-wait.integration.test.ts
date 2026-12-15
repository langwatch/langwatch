/** A job waiting on work still running elsewhere spends no attempt; specs/planned-wait.feature. */

import { createRecordingMeterProvider } from "@langwatch/observability/metrics/testing";
import { nowEpochMs } from "@langwatch/time";
import IORedis, { type Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it, vi } from "vitest";

import type { GroupQueueRuntimeDefinition, JobDelivery } from "../contracts.ts";
import { GroupQueueError } from "../errors.ts";
import { GroupQueueProcessor, JOB_RETRY_CONFIG } from "../groupQueue.ts";

type TestPayload = { id: string; groupId: string };
type Run = { id: string; attempt: number; at: number };

/** The first `waits` runs of job `waits` throw what `failure` builds; every other run succeeds. */
function startQueue({
  redis,
  onTestFinished,
  waits,
  failure,
}: {
  redis: Redis;
  onTestFinished: (fn: () => Promise<void>) => void;
  waits: number;
  failure: (name: string) => Error;
}) {
  const name = `{test/gqwait/${crypto.randomUUID().slice(0, 8)}}`;
  const runs: Run[] = [];
  let left = waits;
  const stagedAt = nowEpochMs();
  const definition: GroupQueueRuntimeDefinition<TestPayload> = {
    name,
    groupKey: (payload) => payload.groupId,
    identify: (payload) => payload.id,
    // Staged in this order, whatever millisecond each send lands in.
    score: (payload) => stagedAt + (payload.id === "waits" ? 0 : 1),
    process: async (payload, delivery?: JobDelivery) => {
      runs.push({ id: payload.id, attempt: delivery?.attempt ?? 0, at: nowEpochMs() });
      if (payload.id !== "waits" || left === 0) return;
      left -= 1;
      throw failure(name);
    },
  };
  const queue = new GroupQueueProcessor<TestPayload>(definition, redis);
  onTestFinished(async () => {
    await queue.close().catch(() => {});
    const keys = await redis.keys(`${name}*`);
    if (keys.length > 0) await redis.del(...keys);
  });
  const labelled = (run: Run) => `${run.id}@${run.attempt}`;
  return { queue, name, keyPrefix: `${name}:gq:`, runs, labelled };
}

const waitFor = ({ queueName, retryAfterMs }: { queueName: string; retryAfterMs: number }) =>
  new GroupQueueError({
    queueName,
    operation: "process",
    message: "the work this job waits on is still running",
    waiting: true,
    retryAfterMs,
  });

describe("GroupQueueProcessor - a job that waits on other work", () => {
  let redis: Redis;
  const meter = createRecordingMeterProvider();
  const labelsOf = (queueName: string) => ({ queue_name: queueName });

  beforeAll(() => {
    redis = new IORedis(
      process.env.LANGWATCH_TEST_REDIS_URL ?? process.env.REDIS_URL ?? "redis://localhost:6379",
      { maxRetriesPerRequest: 0 },
    );
  });

  afterAll(async () => {
    await redis.quit();
  });

  beforeEach(() => meter.install());
  afterEach(() => meter.uninstall());

  describe("given a job whose handler waits once, naming a delay of a second and a half", () => {
    describe("when the worker processes it", () => {
      /** @scenario "A waiting job is re-staged after its delay on the same attempt" */
      it("runs it again after the delay on its first attempt, as a wait and not a retry", async ({
        onTestFinished,
      }) => {
        const { queue, name, keyPrefix, runs, labelled } = startQueue({
          redis,
          onTestFinished,
          waits: 1,
          failure: (queueName) => waitFor({ queueName, retryAfterMs: 1_500 }),
        });
        await queue.waitUntilReady();

        await queue.send({ id: "waits", groupId: "group-a" });

        await vi.waitFor(() => expect(runs).toHaveLength(2), { timeout: 30_000, interval: 50 });
        expect(runs.map(labelled)).toEqual(["waits@1", "waits@1"]);
        expect((runs[1]?.at ?? 0) - (runs[0]?.at ?? 0)).toBeGreaterThanOrEqual(1_500);
        expect(meter.valueOf("gq_jobs_waited_total", labelsOf(name))).toBe(1);
        expect(meter.valueOf("gq_jobs_retried_total", labelsOf(name))).toBe(0);
        expect(await redis.exists(`${keyPrefix}group:group-a:failstreak`)).toBe(0);
      });
    });
  });

  describe("given a group whose retry chain has used every attempt of the budget", () => {
    describe("when a job in it waits once and then succeeds", () => {
      /** @scenario "A job at its attempt budget that waits is re-staged, not blocked" */
      it("runs the job again on the same attempt and never blocks the group", async ({
        onTestFinished,
      }) => {
        const budget = JOB_RETRY_CONFIG.maxOverloadedAttempts;
        const { queue, keyPrefix, runs, labelled } = startQueue({
          redis,
          onTestFinished,
          waits: 1,
          failure: (queueName) => waitFor({ queueName, retryAfterMs: 50 }),
        });
        await queue.waitUntilReady();
        await redis.set(`${keyPrefix}group:group-a:attempt`, String(budget), "EX", 3_600);

        await queue.send({ id: "waits", groupId: "group-a" });

        await vi.waitFor(() => expect(runs).toHaveLength(2), { timeout: 30_000, interval: 50 });
        expect(runs.map(labelled)).toEqual([`waits@${budget}`, `waits@${budget}`]);
        expect(await redis.smembers(`${keyPrefix}blocked`)).toEqual([]);
      });
    });
  });

  describe("given a job whose handler throws a queue error naming a delay but no wait", () => {
    describe("when the worker processes it", () => {
      /** @scenario "A delay without the wait mark still spends an attempt" */
      it("runs it again on its next attempt and counts a retry, not a wait", async ({
        onTestFinished,
      }) => {
        const { queue, name, runs, labelled } = startQueue({
          redis,
          onTestFinished,
          waits: 1,
          failure: (queueName) =>
            new GroupQueueError({
              queueName,
              operation: "process",
              message: "overloaded",
              retryAfterMs: 50,
            }),
        });
        await queue.waitUntilReady();

        await queue.send({ id: "waits", groupId: "group-a" });

        await vi.waitFor(() => expect(runs).toHaveLength(2), { timeout: 30_000, interval: 50 });
        expect(runs.map(labelled)).toEqual(["waits@1", "waits@2"]);
        expect(meter.valueOf("gq_jobs_retried_total", labelsOf(name))).toBe(1);
        expect(meter.valueOf("gq_jobs_waited_total", labelsOf(name))).toBe(0);
      });
    });
  });

  describe("given a group holding a job that waits twice and then succeeds, followed by another job", () => {
    describe("when the worker processes the group", () => {
      /** @scenario "A waiting job lets its group's other jobs run, each on its first attempt" */
      it("runs the other job at once rather than after the delay, every run on its first attempt", async ({
        onTestFinished,
      }) => {
        const { queue, keyPrefix, runs, labelled } = startQueue({
          redis,
          onTestFinished,
          waits: 2,
          failure: (queueName) => waitFor({ queueName, retryAfterMs: 3_000 }),
        });
        await queue.waitUntilReady();

        await queue.send({ id: "waits", groupId: "group-a" });
        await queue.send({ id: "other", groupId: "group-a" });

        await vi.waitFor(() => expect(runs.filter((run) => run.id === "waits")).toHaveLength(3), {
          timeout: 30_000,
          interval: 50,
        });
        expect(runs.map(labelled)).toEqual(["waits@1", "other@1", "waits@1", "waits@1"]);
        // The wait holds nothing: the other job does not sit out the three-second delay.
        expect((runs[1]?.at ?? 0) - (runs[0]?.at ?? 0)).toBeLessThan(2_000);
        expect(await redis.smembers(`${keyPrefix}blocked`)).toEqual([]);
        expect(await redis.exists(`${keyPrefix}group:group-a:failstreak`)).toBe(0);
      });
    });
  });
});
