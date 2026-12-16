/**
 * @vitest-environment node
 */
import { memoryRedisDouble, memoryRedisStore } from "@langwatch/test-harness/client-doubles/redis";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  LANGY_TURN_SENDER_TTL_SECONDS,
  type LangyTurnHandoff,
} from "../repositories/langy-live-turn.repository.ts";
import { LangyTurnAccessRedisRepository } from "../repositories/redis/redis.langy-turn-access.repository.ts";

function fakeRedis(options?: Parameters<typeof memoryRedisDouble>[0]) {
  return memoryRedisDouble(options);
}

/** The turn access over this Redis, its turn's handoff lapsed. */
function accessOver(redis = fakeRedis()) {
  return LangyTurnAccessRedisRepository.create({
    redis,
    handoffs: { read: async () => ({ kind: "miss" }) },
  });
}

const ACCESS = {
  projectId: "p1",
  conversationId: "conv-1",
  turnId: "turn-1",
  userId: "alice",
};

describe("LangyTurnAccessRedisRepository", () => {
  describe("given the user who started the turn", () => {
    it("confirms them immediately — no fold to wait for", async () => {
      const redis = fakeRedis();
      const store = accessOver(redis);
      await store.grant(ACCESS);

      expect(await store.isTurnActor(ACCESS)).toBe(true);
    });
  });

  describe("given a different user", () => {
    let store: LangyTurnAccessRedisRepository;

    beforeEach(async () => {
      store = accessOver();
      await store.grant(ACCESS);
    });

    it("does not confirm them — access is per-actor", async () => {
      expect(await store.isTurnActor({ ...ACCESS, userId: "mallory" })).toBe(false);
    });

    it("does not confirm across projects, even for the same user", async () => {
      expect(await store.isTurnActor({ ...ACCESS, projectId: "p2" })).toBe(false);
    });
  });

  describe("given a turn nobody granted access to", () => {
    it("returns false, so the caller falls back to the visibility rule", async () => {
      // `false` is NOT a denial — it means "no fast answer". A shared-conversation
      // viewer has no record here and must fall through to the fold, which is
      // exactly what enforces sharing.
      const store = accessOver();
      expect(await store.isTurnActor(ACCESS)).toBe(false);
    });
  });

  describe("given a corrupt record", () => {
    it("fails closed", async () => {
      const redis = fakeRedis();
      await redis.set("langy:turn-access:{conv-1}:turn-1", "not json");
      const store = accessOver(redis);
      expect(await store.isTurnActor(ACCESS)).toBe(false);
    });

    it("fails closed when valid JSON has the wrong shape", async () => {
      const redis = fakeRedis();
      await redis.set(
        "langy:turn-access:{conv-1}:turn-1",
        JSON.stringify({ ...ACCESS, userId: 123 }),
      );
      const store = accessOver(redis);
      expect(await store.isTurnActor(ACCESS)).toBe(false);
    });
  });

  describe("when a card is raised and the turn's sender record is rewritten", () => {
    const SENDER_KEY = "langy:turn-sender:{conv-1}:p1:turn-1";
    const TURN = { projectId: "p1", conversationId: "conv-1", turnId: "turn-1" };
    const writes = () => ({ set: vi.fn(async () => "OK"), del: vi.fn(async () => 1) });

    describe("given the turn's handoff has lapsed", () => {
      it("neither writes nor clears the sender key", async () => {
        const store = memoryRedisStore();
        const redis = fakeRedis({ store });
        await accessOver(redis).grant(ACCESS);
        const spies = writes();
        const watched = accessOver(fakeRedis({ store, script: spies }));

        await watched.refreshTurnSender(TURN);

        expect(spies.set).not.toHaveBeenCalled();
        expect(spies.del).not.toHaveBeenCalled();
        expect(await redis.get(SENDER_KEY)).toBe("alice");
      });
    });

    describe("given the turn's handoff is live in the same project", () => {
      it("sets the sender key to the handoff's actor for a fresh lifetime", async () => {
        const spies = writes();
        const handoff = { ...TURN, actorUserId: "bob" } as LangyTurnHandoff;
        const store = LangyTurnAccessRedisRepository.create({
          redis: fakeRedis({ script: spies }),
          handoffs: { read: async () => ({ kind: "hit", handoff }) },
        });

        await store.refreshTurnSender(TURN);

        expect(spies.set).toHaveBeenCalledWith(
          SENDER_KEY,
          "bob",
          "EX",
          LANGY_TURN_SENDER_TTL_SECONDS,
        );
        expect(spies.del).not.toHaveBeenCalled();
      });
    });

    describe("given the turn's handoff belongs to another project", () => {
      it("neither writes nor clears the sender key", async () => {
        const store = memoryRedisStore();
        const redis = fakeRedis({ store });
        await accessOver(redis).grant(ACCESS);
        const spies = writes();
        const handoff = { ...TURN, projectId: "proj_2", actorUserId: "bob" } as LangyTurnHandoff;
        const watched = LangyTurnAccessRedisRepository.create({
          redis: fakeRedis({ store, script: spies }),
          handoffs: { read: async () => ({ kind: "hit", handoff }) },
        });

        await watched.refreshTurnSender(TURN);

        expect(spies.set).not.toHaveBeenCalled();
        expect(spies.del).not.toHaveBeenCalled();
        expect(await redis.get(SENDER_KEY)).toBe("alice");
      });
    });
  });
});
