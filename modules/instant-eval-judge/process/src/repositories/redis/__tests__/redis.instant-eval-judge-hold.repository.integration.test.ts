/**
 * The judge calls' hold script on a real Redis, beside a run's hold laid out as the Instant Evals
 * runs write it: a burst never holds past the room, and released or lapsed holds make room.
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */

import { randomUUID } from "node:crypto";

import IORedis, { type Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { RedisInstantEvalJudgeHoldRepository } from "../redis.instant-eval-judge-hold.repository.ts";

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;

const BURST = 20;
const HOLD = 100;
const MINUTE = 60_000;

describe.skipIf(!redisUrl)("RedisInstantEvalJudgeHoldRepository on a real Redis", () => {
  let redis: Redis;
  let repository: RedisInstantEvalJudgeHoldRepository;

  beforeAll(() => {
    redis = new IORedis(redisUrl ?? "");
    repository = RedisInstantEvalJudgeHoldRepository.create({ redis });
  });

  afterAll(async () => {
    await redis?.quit();
  });

  /** A fresh organization, with a run's day-long hold of `runNanoUsd` where the runs keep it. */
  async function organizationWithRunHold({ runNanoUsd }: { runNanoUsd: number }) {
    const organizationId = `org_${randomUUID()}`;
    const index = `langwatch:{instant-evals:free-budget:${organizationId}}:reservations`;
    const prefix = `langwatch:{instant-evals:free-budget:${organizationId}}:reservation:`;
    await redis.set(`${prefix}run_a`, String(runNanoUsd), "EX", 86_400);
    await redis.sadd(index, "run_a");
    await redis.expire(index, 86_400);
    return { organizationId, index, prefix };
  }

  function burst({
    organizationId,
    limitNanoUsd,
  }: {
    organizationId: string;
    limitNanoUsd: number;
  }) {
    return Promise.all(
      Array.from({ length: BURST }, (_, at) =>
        repository.reserve({
          organizationId,
          holdId: `single:${at}`,
          nanoUsd: HOLD,
          limitNanoUsd,
          ttlMs: MINUTE,
        }),
      ),
    );
  }

  describe("given a run holding 250 of 1,000 units of room", () => {
    /** @scenario "Judge calls and runs share one hold store on a real Redis" */
    it("holds exactly seven of twenty calls at once, never passing the room", async () => {
      const { organizationId, index, prefix } = await organizationWithRunHold({ runNanoUsd: 250 });

      const outcomes = await burst({ organizationId, limitNanoUsd: 1_000 });

      expect(outcomes.filter((outcome) => outcome.isReserved)).toHaveLength(7);
      const members = await redis.smembers(index);
      const values = await Promise.all(members.map((member) => redis.get(prefix + member)));
      expect(values.reduce((total, value) => total + Number(value), 0)).toBe(950);
      // A short hold never shortens the index the run's day-long hold stands under.
      expect(await redis.ttl(index)).toBeGreaterThan(MINUTE / 1_000);
    });

    /** @scenario "Judge calls and runs share one hold store on a real Redis" */
    it("makes room again once a hold is released", async () => {
      const { organizationId } = await organizationWithRunHold({ runNanoUsd: 250 });
      await burst({ organizationId, limitNanoUsd: 1_000 });

      await repository.release({ organizationId, holdId: "single:0" });

      const again = await repository.reserve({
        organizationId,
        holdId: "single:again",
        nanoUsd: HOLD,
        limitNanoUsd: 1_000,
        ttlMs: MINUTE,
      });
      expect(again.isReserved).toBe(true);
    });
  });

  describe("given a call's hold whose lifetime has passed", () => {
    /** @scenario "A judge call's hold lapses when its process dies" */
    it("no longer counts it", async () => {
      const { organizationId } = await organizationWithRunHold({ runNanoUsd: 0 });
      const take = (holdId: string, ttlMs: number) =>
        repository.reserve({ organizationId, holdId, nanoUsd: 600, limitNanoUsd: 1_000, ttlMs });
      expect((await take("single:dies", 1_000)).isReserved).toBe(true);
      expect((await take("single:blocked", MINUTE)).isReserved).toBe(false);

      await new Promise((resolve) => setTimeout(resolve, 1_200));

      expect((await take("single:later", MINUTE)).isReserved).toBe(true);
    });
  });
});
