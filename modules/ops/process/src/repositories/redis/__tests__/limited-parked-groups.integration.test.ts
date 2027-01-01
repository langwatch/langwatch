/**
 * A project's waiting evaluations on the ops queue pages, against real Redis.
 * @see packages/group-queue/specs/limited-groups.feature
 */
import { randomUUID } from "node:crypto";

import { dueOfLimitedScore } from "@langwatch/group-queue/operational";
import IORedis, { type Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it, onTestFinished } from "vitest";

import { QueueRedisRepository } from "../queue.repository.ts";

const redisUrl =
  process.env.LANGWATCH_TEST_REDIS_URL ?? process.env.REDIS_URL ?? process.env.CI_REDIS_URL;

describe.skipIf(!redisUrl)("given a project with waiting traces and waiting evaluations", () => {
  const queueName = `limited-parked-${randomUUID().slice(0, 8)}`;
  const prefix = `${queueName}:gq:`;
  const project = "project_a";
  const followUp = `${project}/fold/evaluationRun/evaluation:0`;
  const waiting = [
    { groupId: `${project}/fold/trace:1`, score: 20, entry: project },
    { groupId: `${project}/fold/trace:2`, score: 40, entry: project },
    { groupId: `${project}/command/evaluation:1`, score: 10, entry: `${project}~limited` },
    { groupId: `${project}/command/evaluation:2`, score: 30, entry: `${project}~limited` },
    { groupId: `${project}/command/evaluation:3`, score: 50, entry: `${project}~limited` },
    // A job an evaluation left behind waits ahead of the evaluations, due at 60.
    { groupId: followUp, score: 60 - dueOfLimitedScore(-1) - 1, entry: `${project}~limited` },
  ];
  let redis: Redis;
  let repository: QueueRedisRepository;

  beforeAll(async () => {
    redis = new IORedis(redisUrl!);
    repository = QueueRedisRepository.create({ redis });
    for (const { groupId, score, entry } of waiting) {
      await redis.sadd(`${prefix}parked-tenants`, entry);
      await redis.zadd(`${prefix}parked:${entry}`, score, groupId);
      await redis.zadd(
        `${prefix}group:${groupId}:jobs`,
        1_000 + dueOfLimitedScore(score),
        `${groupId}#job`,
      );
      await redis.hset(`${prefix}group:${groupId}:data`, `${groupId}#job`, "{}");
    }
  });

  afterAll(async () => {
    const keys = await redis.keys(`${prefix}*`);
    if (keys.length > 0) await redis.del(...keys);
    await redis.quit();
  });

  describe("when an operator opens the parked projects, the project's groups and its counts", () => {
    /** @scenario "The Queues page counts a project's waiting evaluations with the rest" */
    it("lists the project once with both kinds, its groups in the order they leave", async () => {
      const parked = await repository.enumerateParkedTenants({
        queueNames: [queueName],
        maxTenants: 10,
      });
      expect(parked.total).toBe(1);
      expect(parked.tenants).toEqual([
        expect.objectContaining({ tenantId: project, groupCount: 6, oldestParkedMs: 1_010 }),
      ]);

      const pages = await Promise.all(
        [1, 2, 3].map((page) =>
          repository.listParkedGroups({ queueName, tenantId: project, page, pageSize: 2 }),
        ),
      );
      expect(pages.map(({ total }) => total)).toEqual([6, 6, 6]);
      expect(pages.map(({ groups }) => groups.map(({ groupId }) => groupId))).toEqual([
        [followUp, `${project}/command/evaluation:1`],
        [`${project}/fold/trace:1`, `${project}/command/evaluation:2`],
        [`${project}/fold/trace:2`, `${project}/command/evaluation:3`],
      ]);
      expect(pages[0]!.groups[0]!.score).toBe(60);

      const counts = await repository.countTenantGroups({
        queueNames: [queueName],
        tenantIds: [project],
        scanBudget: 1_000,
        jobReadBudget: 100,
      });
      expect(counts).toEqual([
        expect.objectContaining({ parkedGroups: 6, pendingJobs: 6, oldestPendingAt: 1_010 }),
      ]);
    });
  });

  describe("when an operator opens a queue whose follow-up job is next in line", () => {
    /** @scenario "The Queues page shows when a follow-up job that goes first was due" */
    it("shows the time the job was due", async () => {
      const readyQueue = `${queueName}-ready`;
      const readyKey = `${readyQueue}:gq:ready`;
      onTestFinished(async () => {
        await redis.del(readyKey);
      });
      const score = waiting.find(({ groupId }) => groupId === followUp)!.score;
      await redis.zadd(readyKey, score, followUp);

      const [queue] = await repository.scanQueues({ queueNames: [readyQueue] });

      expect(queue?.groups).toEqual([expect.objectContaining({ groupId: followUp, score: 60 })]);
    });
  });
});
