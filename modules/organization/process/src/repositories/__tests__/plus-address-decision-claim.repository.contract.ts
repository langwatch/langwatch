/** The cases every store of claimed Ops nonces answers alike, in memory and in Redis (ADR-221). */
import { expect, it } from "vitest";

import type { PlusAddressDecisionClaimRepository } from "../plus-address-decision-claim.repository.ts";

export function describePlusAddressDecisionClaimRepositoryContract({
  create,
  nonce,
}: {
  create: () => PlusAddressDecisionClaimRepository;
  /** A nonce no other case or run uses. */
  nonce: () => string;
}): void {
  it("claims a nonce the first time only, even from another instance over the same store", async () => {
    const used = nonce();

    await expect(create().claim({ nonce: used })).resolves.toBe(true);
    await expect(create().claim({ nonce: used })).resolves.toBe(false);
  });

  it("claims each nonce on its own", async () => {
    const claims = create();

    await expect(claims.claim({ nonce: nonce() })).resolves.toBe(true);
    await expect(claims.claim({ nonce: nonce() })).resolves.toBe(true);
  });

  it("lets exactly one of two claims running together win", async () => {
    const used = nonce();

    const won = await Promise.all([
      create().claim({ nonce: used }),
      create().claim({ nonce: used }),
    ]);

    expect(won.toSorted()).toEqual([false, true]);
  });
}
