/**
 * @vitest-environment node
 * The claim of a page action on real Redis and on its memory twin.
 * Spec: specs/langy/langy-ui-actions.feature
 */
import { type RedisConnection, RedisConnectionService } from "@langwatch/redis-client";
import { RedisContainer, type StartedRedisContainer } from "@testcontainers/redis";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { testRedisUrl } from "../../../__tests__/support/test-redis-url.ts";
import type { LangyUiActionRepository } from "../../langy-ui-action.repository.ts";
import { MemoryLangyRepositories } from "../../memory/memory.langy.repositories.ts";
import {
  RedisLangyUiActionRepository,
  type UiActionRedis,
  uiActionKeys,
} from "../redis.langy-ui-action.repository.ts";

const RUN = `test-${Date.now()}`;
const TTL_SECONDS = 60;
const CONNECTION_LOST = "Connection is closed.";

let redis: RedisConnection;
let redisContainer: StartedRedisContainer | undefined;

beforeAll(async () => {
  const configuredUrl = testRedisUrl();
  if (!configuredUrl) redisContainer = await new RedisContainer("redis:alpine").start();
  redis = new RedisConnectionService().connect({
    url: configuredUrl ?? redisContainer?.getConnectionUrl(),
    clusterEndpoints: undefined,
    dbIndex: undefined,
  })!;
  await redis.ping();
}, 60_000);

afterAll(async () => {
  const keys = await redis?.keys(`langy:ui:*${RUN}*`);
  if (keys && keys.length > 0) await redis.del(...keys);
  await redis?.quit();
  await redisContainer?.stop();
});

const TIERS: { tier: string; open: () => LangyUiActionRepository }[] = [
  { tier: "memory", open: () => MemoryLangyRepositories.create().uiActions },
  { tier: "Redis", open: () => RedisLangyUiActionRepository.create({ redis }) },
];

/** The connection drops as its first command is answered: that one lands, its answer is lost. */
function droppedBeforeFirstAnswer(): UiActionRedis {
  let commands = 0;
  return new Proxy(redis as UiActionRedis, {
    get: (target, name) => {
      const member: unknown = Reflect.get(target, name);
      if (typeof member !== "function") return member;
      return async (...args: unknown[]) => {
        commands += 1;
        if (commands === 1) await Reflect.apply(member, target, args);
        throw new Error(CONNECTION_LOST);
      };
    },
  });
}

describe("the claim of a page action", () => {
  describe.each(TIERS)("given the $tier repository", ({ tier, open }) => {
    const claimOf = (name: string) => ({
      actionId: `${RUN}-${tier}-${name}`,
      claimant: "user-1",
      ttlSeconds: TTL_SECONDS,
    });

    /** @scenario "Asking again wins nothing from another tab" */
    it("confirms the attempt that won and refuses every other", async () => {
      const uiActions = open();
      const claim = claimOf("attempts");

      expect(await uiActions.claim({ ...claim, attemptId: "tab-1" })).toEqual({ isClaimed: true });
      expect(await uiActions.claim({ ...claim, attemptId: "tab-1" })).toEqual({ isClaimed: true });
      expect(await uiActions.claim({ ...claim, attemptId: "tab-2" })).toEqual({ isClaimed: false });
      expect(await uiActions.claim(claim)).toEqual({ isClaimed: false });
      expect(await uiActions.claim({ ...claim, claimant: "user-2", attemptId: "tab-1" })).toEqual({
        isClaimed: false,
      });
      expect(await uiActions.isClaimedBy(claim)).toBe(true);
    });

    /** @scenario "Asking again after the backend took the action is refused" */
    it("refuses every attempt once a claim without one holds the action", async () => {
      const uiActions = open();
      const claim = claimOf("backend");

      expect(await uiActions.claim({ ...claim, claimant: "langy:backend" })).toEqual({
        isClaimed: true,
      });
      expect(await uiActions.claim({ ...claim, attemptId: "tab-1" })).toEqual({ isClaimed: false });
      expect(await uiActions.claim({ ...claim, attemptId: "tab-1" })).toEqual({ isClaimed: false });
    });
  });

  describe("when the claim is written and its answer is lost", () => {
    /** @scenario "A claim whose answer is lost is asked once more" */
    it("still knows the attempt that won, under a claim that names the claimant alone", async () => {
      const claim = {
        actionId: `${RUN}-dropped`,
        claimant: "user-1",
        attemptId: "tab-1",
        ttlSeconds: TTL_SECONDS,
      };
      const dropped = RedisLangyUiActionRepository.create({ redis: droppedBeforeFirstAnswer() });
      await expect(dropped.claim(claim)).rejects.toThrow(CONNECTION_LOST);

      const uiActions = RedisLangyUiActionRepository.create({ redis });
      expect(await uiActions.claim({ ...claim, attemptId: "tab-2" })).toEqual({ isClaimed: false });
      expect(await uiActions.claim(claim)).toEqual({ isClaimed: true });
      expect(await redis.get(uiActionKeys.claim(claim.actionId))).toBe("user-1");
      for (const key of [
        uiActionKeys.claim(claim.actionId),
        uiActionKeys.attempt(claim.actionId),
      ]) {
        expect(await redis.ttl(key)).toBeGreaterThan(0);
      }
    });
  });
});
