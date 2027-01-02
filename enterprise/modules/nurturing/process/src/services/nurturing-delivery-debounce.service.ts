// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { NurturingSignal } from "@langwatch/enterprise-nurturing-contract";

import type { NurturingClaimRepository } from "../repositories/nurturing-claim.repository.ts";
import { UNCONFIRMED_WINDOW_SECONDS } from "../rules/nurturing-delivered-window.rules.ts";
import {
  pickCustomerIoDebounce,
  pickOncePerPersonClaim,
} from "../rules/nurturing-delivery-debounce.rules.ts";
import { NurturingClaimReleaseService } from "./nurturing-claim-release.service.ts";
import type { NurturingService } from "./nurturing.service.ts";

type DebounceDependencies = Readonly<{
  claims: Pick<NurturingClaimRepository, "claim" | "release">;
  customerIo: Pick<NurturingService, "isHeldOrThrow"> | undefined;
}>;

/** The window a Customer.io send waits out, or the once-per-person claim it takes. */
export class NurturingDeliveryDebounceService {
  static create(dependencies: DebounceDependencies): NurturingDeliveryDebounceService {
    return new NurturingDeliveryDebounceService(dependencies);
  }

  private constructor(private readonly dependencies: DebounceDependencies) {}

  /**
   * True when this signal's window already sent for its tenant or person, or its person is held.
   * A failed hold read gives back the delivered claim and rejects, so the job's retry sends.
   */
  async within({
    signal,
    deliveredClaim,
  }: Readonly<{ signal: NurturingSignal; deliveredClaim: string }>): Promise<boolean> {
    const debounce = pickCustomerIoDebounce(signal);
    if (!debounce) return false;
    const { claims, customerIo } = this.dependencies;
    const userId = debounce.onceForUserId;
    if (userId && customerIo) {
      const organizationId = "organizationId" in signal ? signal.organizationId : undefined;
      const path = `once-only ${signal.kind}`;
      const held = await customerIo
        .isHeldOrThrow({ userId, organizationId, path })
        .catch((error: unknown) =>
          NurturingClaimReleaseService.create(claims).rethrowAfterReleasing({
            error,
            keys: [deliveredClaim],
          }),
        );
      if (held) return true;
    }
    // Short until the send confirms it, so a later usage_page_viewed still sends after a lost release.
    // saw_langy_first_message is recorded once: a failed send retries, but a worker death mid-send
    // or a failed claim release loses it, as the retry finds a claim held and ends as done.
    const seconds = pickOncePerPersonClaim(signal) ? UNCONFIRMED_WINDOW_SECONDS : debounce.seconds;
    return !(await claims.claim(debounce.claimKey, seconds));
  }
}
