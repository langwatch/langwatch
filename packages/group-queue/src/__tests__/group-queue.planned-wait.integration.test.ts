/** A job waiting on work still running elsewhere spends no attempt; specs/planned-wait.feature. */

import { AsyncLocalStorage } from "node:async_hooks";

import { createRecordingMeterProvider } from "@langwatch/observability/metrics/testing";
import { createTestLogger } from "@langwatch/test-harness";
import { nowEpochMs } from "@langwatch/time";
import IORedis, { type Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it, vi } from "vitest";

import type {
  GroupQueueContext,
  GroupQueueContextMetadata,
  GroupQueueRuntimeDefinition,
  JobDelivery,
} from "../contracts.ts";
import { GroupQueueError } from "../errors.ts";
import { GroupQueueProcessor, JOB_RETRY_CONFIG } from "../groupQueue.ts";
import type * as PlannedWait from "../plannedWait.ts";
import { PLANNED_WAIT_CONFIG } from "../plannedWait.ts";
import { headOfGroupScore } from "../readyScore.ts";

/** The wait rule's clock alone, moved ahead in one test as if hours of waiting had passed. */
const waitClock = vi.hoisted(() => ({ aheadMs: 0 }));

vi.mock("../plannedWait.ts", async (importOriginal) => {
  const real = await importOriginal<typeof PlannedWait>();
  return {
    ...real,
    plannedWaitOf: (args: Parameters<typeof real.plannedWaitOf>[0]) =>
      real.plannedWaitOf({ ...args, nowMs: args.nowMs + waitClock.aheadMs }),
  };
});

type TestPayload = { id: string; groupId: string };
type Run = { id: string; attempt: number; at: number };

/** The process's log context, as the worker carries it onto a job: it names the run's list. */
class TestQueueContext implements GroupQueueContext {
  readonly storage = new AsyncLocalStorage<GroupQueueContextMetadata>();

  capture(): GroupQueueContextMetadata | undefined {
    return this.storage.getStore();
  }

  run<T>(metadata: GroupQueueContextMetadata | undefined, operation: () => Promise<T>): Promise<T> {
    return this.storage.run(metadata ?? {}, operation);
  }
}

/** Run n of job `waits` throws what `failures[n]` builds; every other run succeeds. */
function startQueue({
  redis,
  onTestFinished,
  failures,
  keepsPlace,
  onRun,
  isListed = false,
}: {
  redis: Redis;
  onTestFinished: (fn: () => Promise<void>) => void;
  failures: ((name: string) => Error)[];
  keepsPlace?: (payload: TestPayload) => boolean;
  onRun?: (name: string, delivery: JobDelivery | undefined) => Promise<void>;
  /** Consumes only the lists a listed run opens. */
  isListed?: boolean;
}) {
  const name = `{test/gqwait/${crypto.randomUUID().slice(0, 8)}}`;
  const runs: Run[] = [];
  const left = [...failures];
  const { logger, lines } = createTestLogger();
  const stagedAt = nowEpochMs();
  const definition: GroupQueueRuntimeDefinition<TestPayload> = {
    name,
    groupKey: (payload) => payload.groupId,
    identify: (payload) => payload.id,
    // Staged in this order, whatever millisecond each send lands in.
    score: (payload) => stagedAt + (payload.id === "waits" ? 0 : 1),
    keepsPlace,
    process: async (payload, delivery?: JobDelivery) => {
      await onRun?.(name, delivery);
      runs.push({ id: payload.id, attempt: delivery?.attempt ?? 0, at: nowEpochMs() });
      const failure = payload.id === "waits" ? left.shift() : undefined;
      if (failure) throw failure(name);
    },
  };
  const queue = new GroupQueueProcessor<TestPayload>(definition, redis, {
    logger,
    ...(isListed && { context: new TestQueueContext(), dispatchListed: true }),
  });
  onTestFinished(async () => {
    await queue.close().catch(() => {});
    const keys = await redis.keys(`${name}*`);
    if (keys.length > 0) await redis.del(...keys);
  });
  const labelled = (run: Run) => `${run.id}@${run.attempt}`;
  return { queue, name, keyPrefix: `${name}:gq:`, runs, labelled, lines };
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
        const { queue, name, keyPrefix, runs, labelled, lines } = startQueue({
          redis,
          onTestFinished,
          failures: [(queueName) => waitFor({ queueName, retryAfterMs: 1_500 })],
        });
        await queue.waitUntilReady();

        await queue.send({ id: "waits", groupId: "group-a" });

        await vi.waitFor(() => expect(runs).toHaveLength(2), { timeout: 30_000, interval: 50 });
        expect(runs.map(labelled)).toEqual(["waits@1", "waits@1"]);
        expect((runs[1]?.at ?? 0) - (runs[0]?.at ?? 0)).toBeGreaterThanOrEqual(1_500);
        expect(meter.valueOf("gq_jobs_waited_total", labelsOf(name))).toBe(1);
        expect(meter.valueOf("gq_jobs_retried_total", labelsOf(name))).toBe(0);
        expect(meter.valueOf("gq_jobs_long_waits_total", labelsOf(name))).toBe(0);
        expect(lines.findLine("debug", "Job waiting on other work")).toBeDefined();
        expect(lines.findLine("warn", "past the surfacing window")).toBeUndefined();
        expect(await redis.exists(`${keyPrefix}group:group-a:failstreak`)).toBe(0);
      });
    });
  });

  describe("given a job that has been waiting longer than the surfacing window", () => {
    describe("when its handler waits again", () => {
      /** @scenario "A wait longer than the surfacing window logs at warn and counts as a long wait" */
      it("logs the wait at warn with when it started waiting and counts it as a long wait", async ({
        onTestFinished,
      }) => {
        onTestFinished(() => {
          waitClock.aheadMs = 0;
        });
        const wait = (queueName: string) => waitFor({ queueName, retryAfterMs: 50 });
        const { queue, name, keyPrefix, runs, labelled, lines } = startQueue({
          redis,
          onTestFinished,
          failures: [
            wait,
            (queueName) => {
              waitClock.aheadMs = PLANNED_WAIT_CONFIG.surfaceAfterMs + 60_000;
              return wait(queueName);
            },
          ],
        });
        await queue.waitUntilReady();

        await queue.send({ id: "waits", groupId: "group-a" });

        await vi.waitFor(() => expect(runs).toHaveLength(3), { timeout: 30_000, interval: 50 });
        expect(runs.map(labelled)).toEqual(["waits@1", "waits@1", "waits@1"]);
        const started = lines.findLine("debug", "Job waiting on other work");
        const surfaced = lines.findLine("warn", "past the surfacing window");
        expect(surfaced).toMatchObject({
          groupId: "group-a",
          attempt: 1,
          waitingSince: started?.waitingSince,
        });
        expect(meter.valueOf("gq_jobs_long_waits_total", labelsOf(name))).toBe(1);
        expect(meter.valueOf("gq_jobs_waited_total", labelsOf(name))).toBe(2);
        expect(meter.valueOf("gq_jobs_retried_total", labelsOf(name))).toBe(0);
        expect(await redis.smembers(`${keyPrefix}blocked`)).toEqual([]);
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
          failures: [(queueName) => waitFor({ queueName, retryAfterMs: 50 })],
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
          failures: [
            (queueName) =>
              new GroupQueueError({
                queueName,
                operation: "process",
                message: "overloaded",
                retryAfterMs: 50,
              }),
          ],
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
          failures: [
            (queueName) => waitFor({ queueName, retryAfterMs: 3_000 }),
            (queueName) => waitFor({ queueName, retryAfterMs: 3_000 }),
          ],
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

  describe("given a job that keeps its place, followed by another job of its group", () => {
    describe("when it waits, then fails once, then succeeds", () => {
      /** @scenario "A job that keeps its place runs again before its group's other jobs" */
      it("runs the other job only after it succeeded", async ({ onTestFinished }) => {
        const { queue, keyPrefix, runs, labelled } = startQueue({
          redis,
          onTestFinished,
          failures: [
            (queueName) => waitFor({ queueName, retryAfterMs: 1_500 }),
            () => new Error("a transient failure"),
          ],
          keepsPlace: (payload) => payload.id === "waits",
        });
        await queue.waitUntilReady();

        await queue.send({ id: "waits", groupId: "group-a" });
        await queue.send({ id: "other", groupId: "group-a" });

        await vi.waitFor(() => expect(runs).toHaveLength(4), { timeout: 30_000, interval: 50 });
        expect(runs.map(labelled)).toEqual(["waits@1", "waits@1", "waits@2", "other@1"]);
        expect(await redis.smembers(`${keyPrefix}blocked`)).toEqual([]);
      });
    });
  });

  describe("given a job that keeps its place and runs for the first time", () => {
    describe("when its handler starts", () => {
      /** @scenario "A job that keeps its place comes back first after its worker died" */
      it("is recorded at the head of its group already", async ({ onTestFinished }) => {
        const recorded: number[] = [];
        const { queue, runs } = startQueue({
          redis,
          onTestFinished,
          failures: [],
          keepsPlace: () => true,
          onRun: async (queueName, delivery) => {
            const claimed = `${queueName}:gq:group:group-a:claimed`;
            recorded.push(Number(await redis.hget(claimed, `s:${delivery?.jobId}`)));
          },
        });
        await queue.waitUntilReady();

        await queue.send({ id: "waits", groupId: "group-a" });

        await vi.waitFor(() => expect(runs).toHaveLength(1), { timeout: 30_000, interval: 50 });
        expect(recorded[0]).toBeGreaterThan(0);
        expect(recorded[0]).toBeLessThanOrEqual(headOfGroupScore());
      });
    });
  });

  describe("given a listed run whose job only waits", () => {
    describe("when it may only shrink", () => {
      /** @scenario "A listed run that may only shrink ends while its jobs come back to wait" */
      it("stops draining, though the job is claimed and staged again all the time", async ({
        onTestFinished,
      }) => {
        const { queue, runs } = startQueue({
          redis,
          onTestFinished,
          failures: Array.from(
            { length: 200 },
            () => (queueName: string) => waitFor({ queueName, retryAfterMs: 1_000 }),
          ),
          keepsPlace: () => true,
          isListed: true,
        });
        await queue.waitUntilReady();

        await expect(
          queue.runListedWork({
            name: "refold",
            timeoutMs: 4_000,
            mustShrink: true,
            work: () => queue.send({ id: "waits", groupId: "group-a" }),
          }),
        ).rejects.toThrow("stopped draining");

        expect(runs.length).toBeGreaterThan(1);
        expect(runs.length).toBeLessThan(10);
      }, 60_000);
    });
  });

  describe("given a job that waits, then fails once, then waits again", () => {
    describe("when the worker processes it", () => {
      /** @scenario "A wait's start survives a failed attempt in between" */
      it("keeps the start of the first wait on the second", async ({ onTestFinished }) => {
        const wait = (queueName: string) => waitFor({ queueName, retryAfterMs: 50 });
        const { queue, runs, labelled, lines } = startQueue({
          redis,
          onTestFinished,
          failures: [wait, () => new Error("a transient failure"), wait],
        });
        await queue.waitUntilReady();

        await queue.send({ id: "waits", groupId: "group-a" });

        await vi.waitFor(() => expect(runs).toHaveLength(4), { timeout: 30_000, interval: 50 });
        expect(runs.map(labelled)).toEqual(["waits@1", "waits@1", "waits@2", "waits@2"]);
        const starts = lines
          .filter((line) => String(line.msg).startsWith("Job waiting on other work"))
          .map((line) => Reflect.get(line, "waitingSince"));
        expect(starts).toHaveLength(2);
        expect(starts[1]).toBe(starts[0]);
      });
    });
  });
});
