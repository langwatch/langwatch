// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { STRICT_CREDITS_FLAG } from "@langwatch/enterprise-billing-contract";
import { createLogger } from "@langwatch/observability";

import type { ReleaseFlagsChannel } from "../channels/release-flags.channel.ts";

const logger = createLogger("langwatch:billing:creditRelease");

/**
 * The one read of `release_strict_credits` that buying and the Credits box share (ADR-250).
 * A failed read is not released: nothing is sold and the box shows unavailable.
 */
export class CreditReleaseService {
  private constructor(private readonly deps: { flags: ReleaseFlagsChannel }) {}

  static create(deps: { flags: ReleaseFlagsChannel }): CreditReleaseService {
    return new CreditReleaseService(deps);
  }

  async isReleased({ organizationId }: { organizationId: string }): Promise<boolean> {
    try {
      return await this.deps.flags.isEnabled(STRICT_CREDITS_FLAG, {
        kind: "organization",
        organizationId,
      });
    } catch (error) {
      logger.error({ error, organizationId }, "release flag read failed; credits unavailable");
      return false;
    }
  }
}
