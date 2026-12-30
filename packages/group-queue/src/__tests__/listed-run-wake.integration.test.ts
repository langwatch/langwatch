/**
 * A job sent onto an open list wakes the listed consumer at once, instead of after its idle poll.
 * Spec: specs/listed-run-wake.feature.
 */
import { AsyncLocalStorage } from "node:async_hooks";

import IORedis, { type Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { GroupQueueContext, GroupQueueContextMetadata } from "../contracts.ts";
import { GROUP_QUEUE_CONFIG, GroupQueueProcessor } from "../groupQueue.ts";

type TestPayload = { id: string; groupId: string };

/** The process's log context, as the worker carries it onto a job and back. */
class TestQueueContext implements GroupQueueContext {
  readonly storage = new AsyncLocalStorage<GroupQueueContextMetadata>();

  capture(): GroupQueueContextMetadata | undefined {
    return this.storage.getStore();
  }

  run<T>(metadata: GroupQueueContextMetadata | undefined, operation: () => Promise<T>): Promise<T> {
    return this.storage.run(metadata ?? {}, operation);
  }
}

describe("GroupQueueProcessor - a job sent onto an open list", () => {
  let redis: Redis;
  const queues: GroupQueueProcessor<TestPayload>[] = [];
  const queueName = `{test/gqlistwake/${crypto.randomUUID().slice(0, 8)}}`;
  const ranAt = new Map<string, number>();

  beforeAll(() => {
    redis = new IORedis(
      process.env.LANGWATCH_TEST_REDIS_URL ?? process.env.REDIS_URL ?? "redis://localhost:6379",
      { maxRetriesPerRequest: 0 },
    );
  });

  afterAll(async () => {
    await Promise.all(queues.map((queue) => queue.close().catch(() => {})));
    // Scoped to this suite's own queue, never flushdb().
    const keys = await redis.keys(`${queueName}*`);
    if (keys.length > 0) await redis.del(...keys);
    await redis.quit();
  });

  function createQueue({ listed }: { listed: boolean }): GroupQueueProcessor<TestPayload> {
    const queue = new GroupQueueProcessor<TestPayload>(
      {
        name: queueName,
        process: async (payload) => {
          ranAt.set(payload.id, Date.now());
        },
        groupKey: (payload) => payload.groupId,
        identify: (payload) => payload.id,
        score: () => Date.now(),
      },
      redis,
      {
        consumerEnabled: listed,
        context: new TestQueueContext(),
        ...(listed ? { dispatchListed: true } : {}),
      },
    );
    queues.push(queue);
    return queue;
  }

  describe("given a listed run and an idle listed consumer", () => {
    describe("when the run sends one job after another", () => {
      /** @scenario "A job sent onto an open list runs without waiting out the idle poll" */
      it("runs each job well within the consumer's idle poll", async () => {
        const sender = createQueue({ listed: false });
        await sender.waitUntilReady();
        await createQueue({ listed: true }).waitUntilReady();
        const idlePollMs = GROUP_QUEUE_CONFIG.signalTimeoutSec * 1000;
        const waits: number[] = [];

        await sender.runListedWork({
          name: "upgrade-step:wake:run-1",
          timeoutMs: 30_000,
          work: async (list) => {
            for (const id of ["first", "second", "third"]) {
              // Idle long enough that the consumer is waiting for its next poll.
              await new Promise((resolve) => setTimeout(resolve, 300));
              const sentAt = Date.now();
              await sender.send({ id, groupId: `tenant-1/command/${id}` });
              await list?.waitForRoom({ maxOutstanding: 0 });
              waits.push(ranAt.get(id)! - sentAt);
            }
          },
        });

        expect(waits).toHaveLength(3);
        for (const waited of waits) expect(waited).toBeLessThan(idlePollMs / 2);
      }, 60_000);
    });
  });
});
