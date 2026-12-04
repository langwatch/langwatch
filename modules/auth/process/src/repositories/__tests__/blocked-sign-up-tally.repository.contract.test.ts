/**
 * The memory tally against the cases the Redis one also answers.
 * @see specs/internal-notices/slack-notices.feature
 */
import { describe } from "vitest";

import { MemoryBlockedSignUpTallyRepository } from "../memory/memory.blocked-sign-up-tally.repository.ts";
import { describeBlockedSignUpTallyContract } from "./blocked-sign-up-tally.repository.contract.ts";

describe("MemoryBlockedSignUpTallyRepository", () => {
  let next = 1_000;
  describeBlockedSignUpTallyContract({
    create: () => MemoryBlockedSignUpTallyRepository.create(),
    minute: () => (next += 2),
  });
});
