import {
  memoryRedisDouble,
  memoryRedisStore,
  redisDouble,
} from "@langwatch/test-harness/client-doubles/redis";
import { describe, expect, it, vi } from "vitest";

import type { AuthzRoleWrite } from "../../authz-role-write.repository.ts";
import { RedisAuthzRoleWriteRepository } from "../redis.authz-role-write.repository.ts";

const ROLE = { organizationId: "org_acme", roleId: "role_support" };
const KEY = "authz:role-writes:org_acme:role_support";
const GIFT: AuthzRoleWrite = { ...ROLE, kind: "give", id: "grant_1", occurredAtMs: 1_000 };
const SWAP: AuthzRoleWrite = { ...GIFT, kind: "swap" };
const EDIT: AuthzRoleWrite = { ...ROLE, kind: "edit", id: ROLE.roleId, occurredAtMs: 2_000 };

function overMemory() {
  const store = memoryRedisStore();
  const redis = memoryRedisDouble({
    store,
    script: {
      hdel: async (key: unknown, field: unknown) =>
        Number(store.hashes.get(String(key))?.delete(String(field)) ?? false),
    },
  });
  return { store, repository: RedisAuthzRoleWriteRepository.create({ redis }) };
}

describe("RedisAuthzRoleWriteRepository", () => {
  /** @scenario "PP28j A role on its way to somebody counts as held" */
  it("keeps a role's writes under its own key until each is deleted", async () => {
    const { repository, store } = overMemory();

    await repository.record({ writes: [GIFT, SWAP, EDIT, GIFT] });
    expect([...store.hashes.keys()]).toEqual([KEY]);
    expect(await repository.findByRole(ROLE)).toEqual([GIFT, SWAP, EDIT]);

    await repository.delete({ writes: [GIFT] });
    expect(await repository.findByRole(ROLE)).toEqual([SWAP, EDIT]);
    expect(await repository.findByRole({ ...ROLE, roleId: "role_other" })).toEqual([]);
  });

  /** @scenario "PP28j A role on its way to somebody counts as held" */
  it("passes on a failure to read, so the asker refuses", async () => {
    const redis = redisDouble({ hgetall: vi.fn().mockRejectedValue(new Error("unavailable")) });
    const repository = RedisAuthzRoleWriteRepository.create({ redis });

    await expect(repository.findByRole(ROLE)).rejects.toThrow("unavailable");
  });
});
