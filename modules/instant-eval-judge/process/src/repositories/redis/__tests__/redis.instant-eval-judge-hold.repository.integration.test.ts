/**
 * The judge calls' hold script on a real Redis, beside a run's hold laid out as the Instant Evals
 * runs write it: a burst never holds past the room, and released or lapsed holds make room.
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */

import { randomUUID } from "node:crypto";

import IORedis, { type Redis } from "ioredis";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  type InstantEvalJudgePosted,
  InstantEvalJudgePostedTotalLostError,
} from "../../instant-eval-judge-hold.repository.ts";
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

  describe("given a call admitted before another call's spend row landed", () => {
    /** @scenario "Judge calls and runs share one hold store on a real Redis" */
    it("counts the landed charge in the call's next hold, though the row released its hold", async () => {
      const { organizationId } = await organizationWithRunHold({ runNanoUsd: 0 });
      const take = (holdId: string, nanoUsd: number, postedSince?: InstantEvalJudgePosted) =>
        repository.reserve({
          organizationId,
          holdId,
          nanoUsd,
          limitNanoUsd: 1_000,
          ttlMs: MINUTE,
          postedSince,
        });
      expect((await take("single:other", 500)).isReserved).toBe(true);
      const since = await repository.getPosted({ organizationId });
      expect((await take("single:out", 400, since)).isReserved).toBe(true);

      await repository.post({ organizationId, nanoUsd: 500, holdId: "single:other" });

      expect((await take("single:out", 600, since)).isReserved).toBe(false);
      expect((await take("single:out", 500, since)).isReserved).toBe(true);
      // A call admitted after the row read it in its spend, so counts nothing posted before.
      const later = await repository.getPosted({ organizationId });
      expect(later.nanoUsd - since.nanoUsd).toBe(500);
    });

    /** @scenario "Judge calls and runs share one hold store on a real Redis" */
    it("releases a run's hold, laid out as the runs write it, when the run's row lands", async () => {
      const { organizationId, index, prefix } = await organizationWithRunHold({ runNanoUsd: 250 });

      await repository.post({ organizationId, nanoUsd: 240, holdId: "run_a" });

      expect(await redis.get(`${prefix}run_a`)).toBeNull();
      expect(await redis.sismember(index, "run_a")).toBe(0);
      expect((await repository.getPosted({ organizationId })).nanoUsd).toBe(240);
    });

    /** @scenario "Judge calls and runs share one hold store on a real Redis" */
    it("writes a held-only settle when the hold stands, and nothing once its row released it", async () => {
      const { organizationId } = await organizationWithRunHold({ runNanoUsd: 0 });
      const base = { organizationId, holdId: "single:s", limitNanoUsd: 1_000, ttlMs: MINUTE };
      await repository.reserve({ ...base, nanoUsd: 300 });
      expect(
        (await repository.reserve({ ...base, nanoUsd: 120, isHeldOnly: true })).isReserved,
      ).toBe(true);

      await repository.post({ organizationId, nanoUsd: 120, holdId: "single:s" });

      expect(
        (await repository.reserve({ ...base, nanoUsd: 120, isHeldOnly: true })).isReserved,
      ).toBe(false);
      const after = await repository.reserve({ ...base, holdId: "single:probe", nanoUsd: 1_000 });
      expect(after.isReserved).toBe(true);
    });

    /** @scenario "Judge calls and runs share one hold store on a real Redis" */
    it("refuses a checked hold once the posted total was lost, never an unchecked one", async () => {
      const { organizationId } = await organizationWithRunHold({ runNanoUsd: 0 });
      await repository.post({ organizationId, nanoUsd: 100 });
      const since = await repository.getPosted({ organizationId });
      await redis.del(`langwatch:{instant-evals:free-budget:${organizationId}}:posted`);
      const base = { organizationId, holdId: "single:x", nanoUsd: 1, ttlMs: MINUTE };

      await expect(
        repository.reserve({ ...base, limitNanoUsd: 1_000, postedSince: since }),
      ).rejects.toBeInstanceOf(InstantEvalJudgePostedTotalLostError);
      expect(
        (await repository.reserve({ ...base, limitNanoUsd: Number.MAX_SAFE_INTEGER })).isReserved,
      ).toBe(true);
    });

    /** @scenario "A posted total the store lost refuses the calls admitted before the loss" */
    it("refuses a call admitted before anything was posted, once a landed row's total was lost", async () => {
      const { organizationId } = await organizationWithRunHold({ runNanoUsd: 0 });
      const since = await repository.getPosted({ organizationId });
      await repository.reserve({
        organizationId,
        holdId: "single:other",
        nanoUsd: 500,
        limitNanoUsd: 1_000,
        ttlMs: MINUTE,
      });
      await repository.post({ organizationId, nanoUsd: 500, holdId: "single:other" });
      await redis.del(`langwatch:{instant-evals:free-budget:${organizationId}}:posted`);

      const held = repository.reserve({
        organizationId,
        holdId: "single:out",
        nanoUsd: 600,
        limitNanoUsd: 1_000,
        ttlMs: MINUTE,
        postedSince: since,
      });

      await expect(held).rejects.toBeInstanceOf(InstantEvalJudgePostedTotalLostError);
    });

    /** @scenario "A posted total the store lost refuses the calls admitted before the loss" */
    it("refuses a call admitted before the loss though a later row posted past its reading", async () => {
      const { organizationId } = await organizationWithRunHold({ runNanoUsd: 0 });
      await repository.post({ organizationId, nanoUsd: 100 });
      const since = await repository.getPosted({ organizationId });
      await redis.del(`langwatch:{instant-evals:free-budget:${organizationId}}:posted`);
      await repository.post({ organizationId, nanoUsd: 150 });

      const held = repository.reserve({
        organizationId,
        holdId: "single:out",
        nanoUsd: 900,
        limitNanoUsd: 1_000,
        ttlMs: MINUTE,
        postedSince: since,
      });

      await expect(held).rejects.toBeInstanceOf(InstantEvalJudgePostedTotalLostError);
    });

    /** @scenario "A posted total the store lost refuses the calls admitted before the loss" */
    it("admits a call that read the total after the loss, counting what posted since", async () => {
      const { organizationId } = await organizationWithRunHold({ runNanoUsd: 0 });
      await repository.post({ organizationId, nanoUsd: 100 });
      await redis.del(`langwatch:{instant-evals:free-budget:${organizationId}}:posted`);
      const since = await repository.getPosted({ organizationId });
      await repository.post({ organizationId, nanoUsd: 150 });
      const take = (nanoUsd: number) =>
        repository.reserve({
          organizationId,
          holdId: "single:after",
          nanoUsd,
          limitNanoUsd: 1_000,
          ttlMs: MINUTE,
          postedSince: since,
        });

      expect((await take(900)).isReserved).toBe(false);
      expect((await take(850)).isReserved).toBe(true);
    });
  });

  describe("given a call's hold whose lifetime has passed", () => {
    /** @scenario "A judge call's hold lapses when its process dies" */
    it("no longer counts it, and counts one still within its lifetime", async () => {
      const lapsing = await organizationWithRunHold({ runNanoUsd: 0 });
      const living = await organizationWithRunHold({ runNanoUsd: 0 });
      const take = (organizationId: string, holdId: string, ttlMs: number) =>
        repository.reserve({ organizationId, holdId, nanoUsd: 600, limitNanoUsd: 1_000, ttlMs });
      expect((await take(lapsing.organizationId, "single:dies", 1_000)).isReserved).toBe(true);
      expect((await take(living.organizationId, "single:lives", MINUTE)).isReserved).toBe(true);

      await vi.waitFor(
        async () => expect(await redis.exists(`${lapsing.prefix}single:dies`)).toBe(0),
        { timeout: 10_000, interval: 50 },
      );

      expect((await take(lapsing.organizationId, "single:later", MINUTE)).isReserved).toBe(true);
      expect((await take(living.organizationId, "single:later", MINUTE)).isReserved).toBe(false);
    }, 15_000);
  });
});
