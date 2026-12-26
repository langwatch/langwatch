// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { NurturingSignal } from "@langwatch/enterprise-nurturing-contract";
import { createLogger } from "@langwatch/observability";

import type { NurturingClaimRepository } from "../repositories/nurturing-claim.repository.ts";
import { fireJoinedOrganization } from "../rules/nurturing-membership-join-service.rules.ts";
import { NurturingClaimReleaseService } from "./nurturing-claim-release.service.ts";
import { NurturingHeldBackService } from "./nurturing-held-back.service.ts";
import { NurturingHoldUnreadError, type NurturingService } from "./nurturing.service.ts";

const nurturingLogger = createLogger("langwatch:nurturing");

/** A person joins an organization once, so this outlives any realistic replay of the join. */
const JOINED_WINDOW_SECONDS = 365 * 24 * 60 * 60;

type JoinedOrganizationDependencies = Readonly<{
  claims: NurturingClaimRepository;
  customerIo: NurturingService;
}>;

/**
 * Lets the one joined_organization event, which starts a campaign, reach a person once per
 * organization however they joined and however often the join is replayed. Its slot, keyed on
 * person and organization, is held only once the track succeeded, so a replay of the same join,
 * the other route or a new join of theirs sends it after a failure.
 */
export class NurturingJoinedOrganizationService {
  static create(dependencies: JoinedOrganizationDependencies): NurturingJoinedOrganizationService {
    return new NurturingJoinedOrganizationService(dependencies);
  }

  private constructor(private readonly dependencies: JoinedOrganizationDependencies) {}

  /**
   * Tracks joined_organization for a join signal. Runs apart from the signal's delivered claim:
   * a replay that claim stops must still reach here. The slot is taken right before the track,
   * and any failure after it gives it back; a failed claim or hold read fails the delivery.
   */
  async deliver(signal: NurturingSignal): Promise<boolean> {
    if (signal.kind !== "invite_accepted" && signal.kind !== "sso_auto_added") return true;
    const { claims, customerIo } = this.dependencies;
    const path = "joined_organization";
    if (await customerIo.isHeldOrThrow({ ...signal, path })) {
      // Read again after the mark: an Accept settled in between replayed without it.
      const heldBack = NurturingHeldBackService.create(claims);
      await heldBack.mark(signal);
      if (await customerIo.isHeldOrThrow({ ...signal, path })) return true;
      await heldBack.clear(signal);
    }
    const [call] = fireJoinedOrganization(signal);
    if (!call) return true;
    const claimKey = `nurturing:joined_organization:${signal.userId}:${signal.organizationId}`;
    if (!(await claims.claim(claimKey, JOINED_WINDOW_SECONDS))) return true;
    try {
      await customerIo.trackEventOrThrow(call);
    } catch (error) {
      const release = NurturingClaimReleaseService.create(claims);
      // The track's own hold read failed: nothing went, so the delivery retries rather than drops.
      if (error instanceof NurturingHoldUnreadError) {
        return release.rethrowAfterReleasing({ error, keys: [claimKey] });
      }
      const released = await release.releasedAll([claimKey]);
      nurturingLogger.warn(
        { error, released },
        "joined_organization could not be delivered; its claim is given back",
      );
      return false;
    }
    return true;
  }
}
