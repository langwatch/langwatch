/**
 * The memory nonce claims against the cases the Redis ones also answer.
 * @see modules/organization/specs/plus-address-domains.feature
 */
import { describe } from "vitest";

import { MemoryPlusAddressDecisionClaimRepository } from "../memory/memory.plus-address-decision-claim.repository.ts";
import { describePlusAddressDecisionClaimRepositoryContract } from "./plus-address-decision-claim.repository.contract.ts";

describe("MemoryPlusAddressDecisionClaimRepository", () => {
  const claims = MemoryPlusAddressDecisionClaimRepository.create();
  let next = 0;
  describePlusAddressDecisionClaimRepositoryContract({
    create: () => claims,
    nonce: () => `nonce-${(next += 1)}`,
  });
});
