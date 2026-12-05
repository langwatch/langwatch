/**
 * The memory allowlist against the cases the Postgres one also answers.
 * @see modules/organization/specs/plus-address-domains.feature
 */
import { describe } from "vitest";

import { MemoryPlusAddressDomainRepository } from "../memory/memory.plus-address-domain.repository.ts";
import { describePlusAddressDomainRepositoryContract } from "./plus-address-domain.repository.contract.ts";

describe("MemoryPlusAddressDomainRepository", () => {
  let next = 0;
  describePlusAddressDomainRepositoryContract({
    create: () => MemoryPlusAddressDomainRepository.create(),
    domain: () => `contract-${(next += 1)}.example`,
  });
});
