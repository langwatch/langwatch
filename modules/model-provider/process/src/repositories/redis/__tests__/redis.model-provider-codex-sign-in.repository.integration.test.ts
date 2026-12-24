/**
 * @vitest-environment node
 * @see modules/model-provider/adrs/002-codex-sign-in-binding.md
 */
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { RedisModelProviderCodexSignInRepository } from "../redis.model-provider-codex-sign-in.repository.ts";

const redisUrl = process.env.LANGWATCH_TEST_REDIS_URL;
const PROJECT = `codex-sign-in-${Date.now()}`;
const KEY = `model-provider:codex-sign-in:${PROJECT}`;

describe.skipIf(!redisUrl)("the live Codex sign-in over the process's Redis", () => {
  let redis: RedisConnection;

  beforeAll(() => {
    redis = new RedisConnectionService().connect({
      url: redisUrl,
      clusterEndpoints: undefined,
      dbIndex: undefined,
    })!;
  });

  afterAll(async () => {
    await redis?.del(KEY, `model-provider:codex-sign-in-claim:${PROJECT}`);
    await redis?.quit();
  });

  describe("when two replicas spend the same approved code at once", () => {
    it("lets exactly one of them spend it", async () => {
      const replicaA = RedisModelProviderCodexSignInRepository.create(redis);
      const replicaB = RedisModelProviderCodexSignInRepository.create(redis);
      await replicaA.save({
        projectId: PROJECT,
        deviceAuthId: "dev-1",
        userCode: "CODE-1",
        startedBy: "user-1",
        ttlSeconds: 60,
      });

      const spent = await Promise.all([
        replicaA.spend({ projectId: PROJECT, deviceAuthId: "dev-1" }),
        replicaB.spend({ projectId: PROJECT, deviceAuthId: "dev-1" }),
      ]);

      expect(spent.toSorted()).toEqual([false, true]);
      await expect(replicaB.findPending({ projectId: PROJECT })).resolves.toEqual([]);
    });
  });

  describe("when an older code is spent after a newer one replaced it", () => {
    it("keeps the newer code", async () => {
      const store = RedisModelProviderCodexSignInRepository.create(redis);
      const newer = {
        projectId: PROJECT,
        deviceAuthId: "dev-2",
        userCode: "CODE-2",
        startedBy: "user-1",
      };
      await store.save({ ...newer, deviceAuthId: "dev-1", userCode: "CODE-1", ttlSeconds: 60 });
      await store.save({ ...newer, ttlSeconds: 60 });

      const spent = await store.spend({ projectId: PROJECT, deviceAuthId: "dev-1" });

      expect(spent).toBe(false);
      await expect(store.findPending({ projectId: PROJECT })).resolves.toEqual([newer]);
    });
  });

  describe("when two replicas claim the same project's completion", () => {
    it("gives it to one holder until that holder releases it", async () => {
      const replicaA = RedisModelProviderCodexSignInRepository.create(redis);
      const replicaB = RedisModelProviderCodexSignInRepository.create(redis);
      const claim = (holder: string) => ({ projectId: PROJECT, holder, ttlSeconds: 60 });

      const taken = await Promise.all([
        replicaA.claimCompletion(claim("holder-a")),
        replicaB.claimCompletion(claim("holder-b")),
      ]);
      const winner = taken[0] ? "holder-a" : "holder-b";
      const loser = taken[0] ? "holder-b" : "holder-a";
      await replicaA.releaseCompletion({ projectId: PROJECT, holder: loser });

      expect(taken.toSorted()).toEqual([false, true]);
      await expect(replicaB.holdsCompletion({ projectId: PROJECT, holder: winner })).resolves.toBe(
        true,
      );
      await expect(replicaB.holdsCompletion({ projectId: PROJECT, holder: loser })).resolves.toBe(
        false,
      );
      await replicaA.releaseCompletion({ projectId: PROJECT, holder: winner });
      await expect(replicaB.claimCompletion(claim(loser))).resolves.toBe(true);
    });
  });

  describe("when the stored value is not JSON", () => {
    it("reads as no live sign-in", async () => {
      await redis.set(KEY, "not json", "EX", 60);

      await expect(
        RedisModelProviderCodexSignInRepository.create(redis).findPending({ projectId: PROJECT }),
      ).resolves.toEqual([]);
    });
  });
});
