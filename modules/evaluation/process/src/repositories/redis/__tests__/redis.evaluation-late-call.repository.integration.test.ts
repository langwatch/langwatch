/**
 * @vitest-environment node
 * @see modules/evaluation/specs/evaluate-door-failure-modes.feature
 */
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { RedisEvaluationLateCallRepository } from "../redis.evaluation-late-call.repository.ts";

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;
const KEY = `project-${Date.now()}:call-1`;
const BODY = '{"status":"processed","passed":true}';

describe.skipIf(!redisUrl)("the late evaluate call marks over Redis", () => {
  let redis: RedisConnection;

  beforeAll(() => {
    redis = new RedisConnectionService().connect({
      url: redisUrl,
      clusterEndpoints: undefined,
      dbIndex: undefined,
    })!;
  });

  afterAll(async () => {
    await redis?.del(`evaluation:late_call:${KEY}`);
    await redis?.quit();
  });

  describe("when one api pod marks a late judge and another settles and reads it", () => {
    /** @scenario "A plain JSON call sent again after its 504 gets the first judge's answer" */
    it("shares the running mark, then the answer, and lets only its holder change it", async () => {
      const podA = RedisEvaluationLateCallRepository.create({ redis });
      const podB = RedisEvaluationLateCallRepository.create({ redis });

      await expect(podA.mark({ key: KEY, holder: "first", ttlMs: 60_000 })).resolves.toBe(true);
      await expect(podB.mark({ key: KEY, holder: "second", ttlMs: 60_000 })).resolves.toBe(false);
      await expect(podB.read({ key: KEY })).resolves.toEqual({ kind: "running", holder: "first" });

      await podB.settle({ key: KEY, holder: "second", body: BODY, ttlMs: 60_000 });
      await podB.renew({ key: KEY, holder: "second", ttlMs: 1 });
      await expect(podB.read({ key: KEY })).resolves.toEqual({ kind: "running", holder: "first" });

      await podA.renew({ key: KEY, holder: "first", ttlMs: 120_000 });
      expect(await redis.pttl(`evaluation:late_call:${KEY}`)).toBeGreaterThan(60_000);

      await podA.settle({ key: KEY, holder: "first", body: BODY, ttlMs: 60_000 });
      await expect(podB.read({ key: KEY })).resolves.toEqual({
        kind: "answered",
        holder: "first",
        body: BODY,
      });
      await expect(podB.mark({ key: KEY, holder: "second", ttlMs: 60_000 })).resolves.toBe(false);

      await podA.renew({ key: KEY, holder: "first", ttlMs: 1_000 });
      expect(await redis.pttl(`evaluation:late_call:${KEY}`)).toBeGreaterThan(30_000);

      await podA.settle({ key: KEY, holder: "first", body: null, ttlMs: 60_000 });
      await expect(podB.read({ key: KEY })).resolves.toEqual({ kind: "none" });
    });
  });

  describe("when the holder's mark was lost while its judge ran", () => {
    /** @scenario "The marks of late calls failing never stop an evaluation" */
    it("writes it again on renew, stores the verdict on settle, and never over another holder", async () => {
      const lost = `${KEY}:lost`;
      const podA = RedisEvaluationLateCallRepository.create({ redis });
      const podB = RedisEvaluationLateCallRepository.create({ redis });

      await podA.renew({ key: lost, holder: "first", ttlMs: 60_000 });
      await expect(podB.read({ key: lost })).resolves.toEqual({ kind: "running", holder: "first" });
      await podB.renew({ key: lost, holder: "second", ttlMs: 60_000 });
      await expect(podB.read({ key: lost })).resolves.toEqual({ kind: "running", holder: "first" });

      await redis.del(`evaluation:late_call:${lost}`);
      await podA.settle({ key: lost, holder: "first", body: BODY, ttlMs: 60_000 });
      await expect(podB.read({ key: lost })).resolves.toEqual({
        kind: "answered",
        holder: "first",
        body: BODY,
      });
      await redis.del(`evaluation:late_call:${lost}`);
    });
  });
});
