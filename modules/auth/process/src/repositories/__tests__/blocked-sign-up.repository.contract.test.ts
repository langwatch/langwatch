/**
 * The memory store against the cases the Redis one also answers, and its 24-hour expiry.
 * @see dev/docs/adr/228-one-sign-up-card-per-person-edited-in-place.md
 */
import { describe, expect, it } from "vitest";

import { BLOCKED_SIGN_UP_TTL_MS } from "../blocked-sign-up.repository.ts";
import { MemoryBlockedSignUpRepository } from "../memory/memory.blocked-sign-up.repository.ts";
import { describeBlockedSignUpContract } from "./blocked-sign-up.repository.contract.ts";

describe("MemoryBlockedSignUpRepository", () => {
  let next = 0;
  describeBlockedSignUpContract({
    create: () => MemoryBlockedSignUpRepository.create(),
    blockId: () => `signupblock_${(next += 1)}`,
  });

  it("forgets a refused address once its 24 hours have passed", async () => {
    let now = 1_765_000_000_000;
    const store = MemoryBlockedSignUpRepository.create({ now: () => now });
    await store.record({
      blockId: "signupblock_old",
      email: "riley@acme.com",
      reason: "caller_rate_limited",
      door: "email",
      country: null,
      at: now,
    });

    now += BLOCKED_SIGN_UP_TTL_MS - 1;
    await expect(store.find({ blockId: "signupblock_old" })).resolves.toHaveLength(1);
    now += 1;
    await expect(store.find({ blockId: "signupblock_old" })).resolves.toEqual([]);
  });

  it("lets an expired address go on the next write, even one nobody reads again", async () => {
    let now = 1_765_000_000_000;
    const store = MemoryBlockedSignUpRepository.create({ now: () => now });
    const refusal = {
      email: "riley@acme.example",
      reason: "caller_rate_limited",
      door: "email",
      country: null,
    } as const;
    await store.record({ ...refusal, blockId: "signupblock_unread", at: now });
    now += BLOCKED_SIGN_UP_TTL_MS;
    await store.record({ ...refusal, blockId: "signupblock_next", at: now });
    expect(store.held).toBe(1);
  });
});
