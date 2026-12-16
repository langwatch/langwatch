import { nowInstant } from "@langwatch/time";

import { PlusAddressDecisionClaimRepository } from "../plus-address-decision-claim.repository.ts";

const KEEP_MS = 10 * 60 * 1000;

/** In-memory `PlusAddressDecisionClaimRepository`, for tests and a memory-backed boot. */
export class MemoryPlusAddressDecisionClaimRepository extends PlusAddressDecisionClaimRepository {
  private readonly claimedUntil = new Map<string, number>();

  private constructor() {
    super();
  }

  static create(): MemoryPlusAddressDecisionClaimRepository {
    return new MemoryPlusAddressDecisionClaimRepository();
  }

  async claim({ nonce }: { nonce: string }): Promise<boolean> {
    const now = nowInstant().epochMilliseconds;
    if ((this.claimedUntil.get(nonce) ?? 0) > now) return false;
    this.claimedUntil.set(nonce, now + KEEP_MS);
    return true;
  }
}
