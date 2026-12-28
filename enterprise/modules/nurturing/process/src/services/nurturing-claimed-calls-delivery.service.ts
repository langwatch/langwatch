// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { createHash } from "node:crypto";

import type { CioBatchCall } from "@langwatch/enterprise-nurturing-contract";

import type { NurturingClaimRepository } from "../repositories/nurturing-claim.repository.ts";
import { pathOf } from "../rules/nurturing-call-path.rules.ts";
import { type ClaimedSignal, fireClaimedSignal } from "../rules/nurturing-claimed-calls.rules.ts";
import {
  isConfirmedAfterSend,
  UNCONFIRMED_WINDOW_SECONDS,
} from "../rules/nurturing-delivered-window.rules.ts";
import { NurturingClaimReleaseService } from "./nurturing-claim-release.service.ts";
import { NurturingHeldBackService } from "./nurturing-held-back.service.ts";
import { NurturingHoldUnreadError, type NurturingService } from "./nurturing.service.ts";

type ClaimedCallsDeliveryDependencies = Readonly<{
  claims: NurturingClaimRepository;
  /** Rejects when Customer.io did not take the call, so the delivery fails and is retried. */
  customerIo: Pick<NurturingService, "batchOrThrow" | "isHeldOrThrow">;
}>;

/** The recipient as a claim key carries them: a digest, so the claim store holds no person's id. */
function recipientDigestOf(userId: string): string {
  return createHash("sha256").update(userId).digest("hex").slice(0, 16);
}

/**
 * Sends a claimed signal's calls in order, each claimed by type and recipient inside the
 * signal's claim: a retry after the first call went sends the rest alone, or all of them to a new
 * person. A refused call gives back its claims and fails the delivery, to retry; a confirmed
 * signal whose hold is unread is dropped instead. `deliver` is true only when every call went.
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
    windowSeconds,
  }: Readonly<{
    signal: ClaimedSignal;
    deliveredClaim: string;
    /** null: the call is held for good, as a TOTAL budget's warning is. */
    windowSeconds: number | null;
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

  /** True when Customer.io took the call; false when held, claimed elsewhere or dropped. */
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
      // Asked before the claim, so a held person's call is not recorded as sent; its flags are
      // marked for the Accept, and its event is not kept (nurturing.feature says which). Not
      // sent, so a confirmed signal's claim stays unconfirmed and lapses. Asked again once flags
      // are marked: an Accept settled in between replayed without them, so the call goes here.
      const recipient = {
        userId: call.userId,
        organizationId: call.type === "group" ? call.groupId : undefined,
        path: pathOf([call]),
      };
      if (await customerIo.isHeldOrThrow(recipient)) {
        const heldBack = NurturingHeldBackService.create(claims);
        if (!(await heldBack.markCall(call))) return false;
        if (await customerIo.isHeldOrThrow(recipient)) return false;
        await heldBack.clearCall(call);
      }
      const heldSeconds = confirms ? UNCONFIRMED_WINDOW_SECONDS : windowSeconds;
      claimed = await claims.claim(callClaim, heldSeconds);
      if (!claimed) return false;
      await customerIo.batchOrThrow([call]);
    } catch (error) {
      const keys = claimed ? [callClaim, deliveredClaim] : [deliveredClaim];
      const release = NurturingClaimReleaseService.create(claims);
      // A retry would send old spend figures, so only a fresh debit sends it. The unread hold is
      // already logged, and a claim that cannot be given back lapses.
      if (confirms && error instanceof NurturingHoldUnreadError) {
        await release.releasedAll(keys);
        return false;
      }
      await release.rethrowAfterReleasing({ error, keys });
    }
    // Outside the try: a failed confirm must not give back the claim of a call that went.
    if (confirms) await claims.confirm(callClaim, windowSeconds);
    return true;
  }
}
