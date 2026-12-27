/**
 * The groups an eventing definition limits reach the queue's own claims.
 * Needs Redis at LANGWATCH_TEST_REDIS_URL, else REDIS_URL, else localhost:6379.
 * @see packages/group-queue/specs/limited-groups.feature
 */
import IORedis, { type Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";

import { createEventingGroupQueueFactory } from "../groupQueueFactory.ts";

describe("given a queue built from an eventing definition that names limited groups", () => {
  let redis: Redis;

  beforeAll(() => {
    redis = new IORedis(
      process.env.LANGWATCH_TEST_REDIS_URL ?? process.env.REDIS_URL ?? "redis://localhost:6379",
      { maxRetriesPerRequest: 0 },
    );
  });

  afterAll(async () => {
    await redis.quit();
  });

  describe("when more of them are sent than their share of a cap of 5", () => {
    /** @scenario "The groups a pipeline limits are limited on the queue" */
    it("runs 4 of 10 at once, and a group that is not limited beside them", async () => {
      const name = `test/eqlimited/${crypto.randomUUID().slice(0, 8)}`;
      let release = () => {};
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const started: string[] = [];
      const queue = createEventingGroupQueueFactory({
        dependencies: { redis, policy: { tenantConcurrencyCap: 5 } },
      })({
        name,
        groupKey: ({ group }) => String(group),
        limitedGroups: () => [{ prefix: "command/evaluation:", goesFirst: false }],
        process: async ({ group }) => {
          started.push(String(group));
          await released;
        },
      });
      onTestFinished(async () => {
        release();
        await queue.close();
        const keys = await redis.keys(`{${name}}*`);
        if (keys.length > 0) await redis.del(...keys);
      });
      queue.start?.();
      await queue.waitUntilReady();

      await queue.sendBatch(
        Array.from({ length: 10 }, (_, index) => ({ group: `a/command/evaluation:${index}` })),
      );
      await vi.waitFor(() => expect(started).toHaveLength(4), { timeout: 10_000 });
      await queue.send({ group: "a/fold/traceSummary/trace:1" });
      await vi.waitFor(() => expect(started).toHaveLength(5), { timeout: 10_000 });

      expect(started.at(-1)).toBe("a/fold/traceSummary/trace:1");
    });
  });
});
