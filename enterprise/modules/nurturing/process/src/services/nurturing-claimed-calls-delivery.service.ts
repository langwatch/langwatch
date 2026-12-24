// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { createHash } from "node:crypto";

import type { CioBatchCall } from "@langwatch/enterprise-nurturing-contract";

import type { NurturingClaimRepository } from "../repositories/nurturing-claim.repository.ts";
import { type ClaimedSignal, fireClaimedSignal } from "../rules/nurturing-claimed-calls.rules.ts";
import {
  isConfirmedAfterSend,
  UNCONFIRMED_WINDOW_SECONDS,
} from "../rules/nurturing-delivered-window.rules.ts";
import { NurturingClaimReleaseService } from "./nurturing-claim-release.service.ts";
import type { NurturingService } from "./nurturing.service.ts";

type ClaimedCallsDeliveryDependencies = Readonly<{
  claims: NurturingClaimRepository;
  /** Rejects when Customer.io did not take the call, so the delivery fails and is retried. */
  customerIo: Pick<NurturingService, "batchOrThrow">;
  /** How long a sent call is remembered when the signal names no window of its own. */
  windowSeconds: number;
}>;

/** The recipient as a claim key carries them: a digest, so the claim store holds no person's id. */
function recipientDigestOf(userId: string): string {
  return createHash("sha256").update(userId).digest("hex").slice(0, 16);
}

/**
 * Sends a claimed signal's calls in order, each claimed by type and recipient inside the
 * signal's claim: a retry after the first call went sends the rest alone, or all of them to a new
 * person. A refused call gives back its claim and the signal's, then fails the delivery so its
 * job retries. `deliver` is true only when every call went this attempt.
 */
export class NurturingClaimedCallsDeliveryService {
  static create(
    dependencies: ClaimedCallsDeliveryDependencies,
  ): NurturingClaimedCallsDeliveryService {
    return new NurturingClaimedCallsDeliveryService(dependencies);
  }

  private constructor(private readonly dependencies: ClaimedCallsDeliveryDependencies) {}

  /** `windowSeconds` is the signal's delivered window, so a call is held as long as the signal. */
  async deliver({
    signal,
    deliveredClaim,
    windowSeconds = this.dependencies.windowSeconds,
  }: Readonly<{
    signal: ClaimedSignal;
    deliveredClaim: string;
    windowSeconds?: number | null;
  }>): Promise<boolean> {
    let allSent = true;
    for (const call of fireClaimedSignal(signal)) {
      const sent = await this.sendOnce({
        call,
        deliveredClaim,
        confirms: isConfirmedAfterSend(signal),
        windowSeconds,
      });
      allSent &&= sent;
    }
    return allSent;
  }

  /** True when Customer.io took the call; false when another attempt still holds its claim. */
  private async sendOnce({
    call,
    deliveredClaim,
    confirms,
    windowSeconds,
  }: Readonly<{
    call: CioBatchCall;
    deliveredClaim: string;
    confirms: boolean;
    windowSeconds: number | null;
  }>): Promise<boolean> {
    const { claims, customerIo } = this.dependencies;
    const callClaim = `${deliveredClaim}:${call.type}:${recipientDigestOf(call.userId)}`;
    let claimed = false;
    try {
      const heldSeconds = confirms ? UNCONFIRMED_WINDOW_SECONDS : windowSeconds;
      claimed = await claims.claim(callClaim, heldSeconds);
      if (!claimed) return false;
      await customerIo.batchOrThrow([call]);
    } catch (error) {
      await NurturingClaimReleaseService.create(claims).rethrowAfterReleasing({
        error,
        keys: claimed ? [callClaim, deliveredClaim] : [deliveredClaim],
      });
    }
    // Outside the try: a failed confirm must not give back the claim of a call that went.
    if (confirms) await claims.confirm(callClaim, windowSeconds);
    return true;
  }
}
