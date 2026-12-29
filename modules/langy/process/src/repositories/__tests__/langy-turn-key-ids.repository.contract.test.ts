/**
 * The keys a turn minted, kept beside each key's binding, run against both tiers: the memory twin
 * and the Redis tier over an in-memory Redis. A held key the mint recovered joins its turn too.
 * @see modules/analytics/specs/analytics-langy-key-queries.feature
 */
import type { ApiKeyApi } from "@langwatch/api-key-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { memoryRedisDouble, memoryRedisStore } from "@langwatch/test-harness/client-doubles/redis";
import { describe, expect, it, vi } from "vitest";

import { LangySessionKeyService } from "../../features/session-key/services/langy-session-key.service.ts";
import type { LangyDeleteConfirmationRepository } from "../langy-delete-confirmation.repository.ts";
import { LangySessionKeyRepository } from "../langy-session-key.repository.ts";
import { LangyDeleteConfirmationMemoryRepository } from "../memory/memory.langy-delete-confirmation.repository.ts";
import { LangyDeleteConfirmationRedisRepository } from "../redis/redis.langy-delete-confirmation.repository.ts";

const TURN = { projectId: "project-1", conversationId: "conv-1", turnId: "turn-1" };
const TTL_SECONDS = 6 * 60 * 60;

const tiers: { name: string; build: () => LangyDeleteConfirmationRepository }[] = [
  { name: "memory", build: () => LangyDeleteConfirmationMemoryRepository.create() },
  {
    name: "redis",
    build: () =>
      LangyDeleteConfirmationRedisRepository.create({
        redis: memoryRedisDouble({ store: memoryRedisStore() }),
      }),
  },
];

class SessionKeyRepository extends LangySessionKeyRepository {
  async getProjectScope() {
    return { teamId: "team-1", organizationId: "organization-1" };
  }

  async getById(): Promise<never> {
    throw new Error("not read here");
  }
}

/** Mints through the held-key path; the second call finds the key the first one wrote. */
function heldMint(bindings: LangyDeleteConfirmationRepository) {
  let isWritten = false;
  const apiKeys: ApiKeyApi = Object.create(null);
  apiKeys.createHeld = async () => {
    const created = !isWritten;
    isWritten = true;
    return { token: "held-token", apiKeyId: "key-held", created };
  };
  const authz = createApiFixture<AuthzApi>();
  authz.effectivePermissions = async () => ["traces:view"];
  const service = LangySessionKeyService.create({
    repository: new SessionKeyRepository(),
    apiKeys,
    authz,
    metrics: { record: () => {} },
    bindings,
  });
  return () =>
    service.mint({
      session: { user: { id: "user-1" } },
      projectId: TURN.projectId,
      organizationId: "organization-1",
      conversation: { id: TURN.conversationId, turnId: TURN.turnId },
      ceiling: "unattended",
      holdKey: "turn-1",
    });
}

describe.each(tiers)("the $name turn key list", ({ build }) => {
  describe("given two keys bound to one turn, one recovered and bound again", () => {
    /** @scenario "A turn lists the Langy keys minted for it, a recovered key included" */
    it("lists both keys once each, and nothing for another project, conversation or turn", async () => {
      const repository = build();
      const mint = heldMint(repository);
      await mint();
      await mint();
      await repository.saveKeyBinding({
        apiKeyId: "key-other",
        binding: TURN,
        ttlSeconds: TTL_SECONDS,
      });

      expect((await repository.findTurnKeyIds(TURN)).toSorted()).toEqual(["key-held", "key-other"]);
      expect(await repository.findTurnKeyIds({ ...TURN, projectId: "project-2" })).toEqual([]);
      expect(await repository.findTurnKeyIds({ ...TURN, conversationId: "conv-2" })).toEqual([]);
      expect(await repository.findTurnKeyIds({ ...TURN, turnId: "turn-2" })).toEqual([]);
    });
  });

  describe("given a key bound to a conversation without a turn", () => {
    it("lists it under no turn", async () => {
      const repository = build();
      await repository.saveKeyBinding({
        apiKeyId: "key-folder",
        binding: { projectId: TURN.projectId, conversationId: TURN.conversationId },
        ttlSeconds: TTL_SECONDS,
      });

      expect(await repository.findTurnKeyIds(TURN)).toEqual([]);
    });
  });
});

describe("the memory turn key list", () => {
  it("lapses with the binding's lifetime", async () => {
    let now = 0;
    const repository = LangyDeleteConfirmationMemoryRepository.create({ now: () => now });
    await repository.saveKeyBinding({ apiKeyId: "key-1", binding: TURN, ttlSeconds: 60 });

    now = 59_000;
    expect(await repository.findTurnKeyIds(TURN)).toEqual(["key-1"]);
    now = 60_000;
    expect(await repository.findTurnKeyIds(TURN)).toEqual([]);
  });
});

/** A store's refusal, whose message quotes what was sent to it. */
function refusal() {
  return Object.assign(new Error("READONLY key-held"), { name: "ReplyError" });
}

describe("the Redis turn key list", () => {
  describe("given a store that refuses only the turn's list", () => {
    /** @scenario "A turn starts when only its list of keys cannot be written" */
    it.each([
      ["the write", { sadd: () => Promise.reject(refusal()) }],
      [
        "the whole transaction",
        {
          multi: () => {
            throw refusal();
          },
        },
      ],
    ])(
      "mints the key, keeps its binding and warns once when it refuses %s",
      async (_name, script) => {
        const warn = vi.fn();
        const repository = LangyDeleteConfirmationRedisRepository.create({
          redis: memoryRedisDouble({ script }),
          logger: { warn },
        });

        expect(await heldMint(repository)()).toMatchObject({ apiKeyId: "key-held" });

        expect(await repository.lookupKeyBinding("key-held")).toEqual({ kind: "hit", value: TURN });
        expect(warn.mock.calls.map(([fields]) => fields)).toEqual([
          { apiKeyId: "key-held", error: "ReplyError" },
        ]);
      },
    );
  });

  describe("given a store that refuses the binding itself", () => {
    /** @scenario "A turn starts when only its list of keys cannot be written" */
    it("fails the mint", async () => {
      const repository = LangyDeleteConfirmationRedisRepository.create({
        redis: memoryRedisDouble({ script: { set: () => Promise.reject(refusal()) } }),
      });

      await expect(heldMint(repository)()).rejects.toThrow("READONLY");
    });
  });

  it("keeps the list for the binding's lifetime", async () => {
    const store = memoryRedisStore();
    const repository = LangyDeleteConfirmationRedisRepository.create({
      redis: memoryRedisDouble({ store }),
    });

    await repository.saveKeyBinding({ apiKeyId: "key-1", binding: TURN, ttlSeconds: 60 });

    expect(store.expiries.get("langy_local:v1:turn_keys:{project-1:conv-1}:turn-1")).toBe(60_000);
  });
});
