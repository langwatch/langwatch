/**
 * @vitest-environment node
 * Auth's own refusals (ADR-228): a Redis blip while keeping the address does not lose the refusal.
 * @see specs/internal-notices/sign-up-cards.feature
 */
import type { SignUpBlockedEventData } from "@langwatch/auth-contract";
import { describe, expect, it } from "vitest";

import type { BlockedSignUpRecord } from "../../repositories/blocked-sign-up.repository.ts";
import { MemoryBlockedSignUpRepository } from "../../repositories/memory/memory.blocked-sign-up.repository.ts";
import { BlockedSignUpService } from "../blocked-sign-up.service.ts";

/** The memory store, failing its next `failures` writes as Redis would in a blip. */
function flakyStore(failures: number) {
  const store = MemoryBlockedSignUpRepository.create();
  let left = failures;
  const record = (input: BlockedSignUpRecord) => {
    if (left-- > 0) return Promise.reject(new Error("redis down"));
    return store.record(input);
  };
  return { store, blockedSignUps: { record, find: store.find.bind(store) } };
}

const refusal = {
  email: "sam@acme.example",
  reason: "caller_rate_limited",
  door: "email",
  country: null,
} as const;

describe("BlockedSignUpService", () => {
  /** @scenario "A rate limit or a failed human check reaches the person's card" */
  it("keeps the address and records the fact when the first write fails", async () => {
    const facts: SignUpBlockedEventData[] = [];
    const errors: unknown[] = [];
    const { store, blockedSignUps } = flakyStore(1);
    const service = BlockedSignUpService.create({
      blockedSignUps,
      recordFact: (fact) => facts.push(fact),
      logger: { error: (...args: unknown[]) => void errors.push(args) },
      mintBlockId: () => "signupblock_1",
    });

    await service.record(refusal);

    expect(facts).toHaveLength(1);
    expect(await store.find({ blockId: "signupblock_1" })).toHaveLength(1);
    expect(errors).toEqual([]);
  });
});
