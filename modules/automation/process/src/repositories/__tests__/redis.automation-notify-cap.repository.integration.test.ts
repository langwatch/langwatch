/**
 * @vitest-environment node
 * The notify ceiling's Redis counter, against `LANGWATCH_TEST_REDIS_URL`.
 * @see modules/automation/specs/trigger-follow-up-lifecycle.feature
 */
import { generate } from "@langwatch/ksuid";
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { Temporal } from "@langwatch/time";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { RedisAutomationPersistCapRepository } from "../redis/redis.automation-persist-cap.repository.ts";

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;
const NOW = Temporal.Instant.from("2026-08-09T12:00:00.000Z");

describe.skipIf(!redisUrl)("given the Redis notify ceiling", () => {
  let redis: RedisConnection;
  const projectId = `project_notifycap_${generate("test").toString().toLowerCase()}`;

  beforeAll(() => {
    redis = new RedisConnectionService().connect({
      url: redisUrl,
      clusterEndpoints: undefined,
      dbIndex: undefined,
    })!;
  });

  afterAll(async () => {
    const keys = await redis.keys(`notify-cap*{${projectId}:*`);
    if (keys.length > 0) await redis.del(...keys);
    await redis.quit();
  });

  /** @scenario "The Redis notify ceiling keeps each match's first admission" */
  it("answers a retried claim with the count it was first admitted at", async () => {
    const caps = RedisAutomationPersistCapRepository.create({
      connection: redis,
      namespace: "notify-cap",
    });
    const consume = (dedupKey: string) =>
      caps.consumeSlot({ projectId, triggerId: "trigger-1", now: NOW, dedupKey });

    const first = await consume("trace-a");
    const second = await consume("trace-b");
    const retried = await consume("trace-a");

    expect([first.count, second.count, retried.count]).toEqual([1, 2, 1]);
    expect(await caps.findCounts({ projectId, triggerIds: ["trigger-1"], now: NOW })).toEqual([
      { triggerId: "trigger-1", count: 2 },
    ]);
  });
});
