// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { NurturingSignal } from "@langwatch/enterprise-nurturing-contract";

import type { NurturingClaimRepository } from "../repositories/nurturing-claim.repository.ts";
import { pickCustomerIoDebounce } from "../rules/nurturing-delivery-debounce.rules.ts";

/** Gives claims back when the work they guard failed, so its retry acts. */
export class NurturingClaimReleaseService {
  static create(claims: Pick<NurturingClaimRepository, "release">): NurturingClaimReleaseService {
    return new NurturingClaimReleaseService(claims);
  }

  private constructor(private readonly claims: Pick<NurturingClaimRepository, "release">) {}

  /** Gives every claim back; the reasons a release failed, so the caller's error carries them. */
  async releasedAll(keys: readonly string[]): Promise<unknown[]> {
    const results = await Promise.allSettled(keys.map((key) => this.claims.release(key)));
    return results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []));
  }

  /** Gives back the claims of a step that failed, then fails with its error. */
  async rethrowAfterReleasing({
    error,
    keys,
  }: Readonly<{ error: unknown; keys: readonly string[] }>): Promise<never> {
    await this.releasedAllOrThrow({ error, keys });
    throw error;
  }

  /** Gives every claim back; a failed release fails with the step's error beside it. */
  async releasedAllOrThrow({
    error,
    keys,
  }: Readonly<{ error: unknown; keys: readonly string[] }>): Promise<void> {
    const released = await this.releasedAll(keys);
    if (released.length > 0) {
      throw new AggregateError([error, ...released], "nurturing could not give back every claim");
    }
  }

  /** A failed send gives back this delivery's claims, so the queue's retry acts. */
  rethrowAfterFailedSend({
    error,
    signal,
    deliveredClaim,
  }: Readonly<{
    error: unknown;
    signal: NurturingSignal;
    deliveredClaim: string;
  }>): Promise<never> {
    const debounce = pickCustomerIoDebounce(signal);
    return this.rethrowAfterReleasing({
      error,
      keys: debounce ? [deliveredClaim, debounce.claimKey] : [deliveredClaim],
    });
  }
}
