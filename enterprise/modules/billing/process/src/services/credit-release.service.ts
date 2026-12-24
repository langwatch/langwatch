// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import {
  AUTO_TOP_UP_FLAG,
  MODEL_CREDITS_FLAG,
  STRICT_CREDITS_FLAG,
} from "@langwatch/enterprise-billing-contract";
import { createLogger } from "@langwatch/observability";

import type { ReleaseFlagsChannel } from "../channels/release-flags.channel.ts";

const logger = createLogger("langwatch:billing:creditRelease");

/** `unknown`: a flag could not be read. */
export type CreditRelease = "released" | "not_released" | "unknown";

/**
 * The one read that buying and the Credits box share: released while `release_strict_credits`
 * or `release_model_credits` is on, so nobody is refused for credits they cannot buy (ADR-250,
 * ADR-252). A failed read is not released: nothing is sold and the box shows unavailable.
 */
export class CreditReleaseService {
  private constructor(private readonly deps: { flags: ReleaseFlagsChannel }) {}

  static create(deps: { flags: ReleaseFlagsChannel }): CreditReleaseService {
    return new CreditReleaseService(deps);
  }

  async isReleased({ organizationId }: { organizationId: string }): Promise<boolean> {
    const flags = [STRICT_CREDITS_FLAG, MODEL_CREDITS_FLAG];
    return (await this.#read({ organizationId, flags })) === "released";
  }

  /**
   * Whether credits pay for the PII model: `release_strict_credits` alone, the flag its routing
   * reads, so nobody is let through on credits that routing never checks.
   */
  readStrictRelease({ organizationId }: { organizationId: string }): Promise<CreditRelease> {
    return this.#read({ organizationId, flags: [STRICT_CREDITS_FLAG] });
  }

  async #read({
    organizationId,
    flags,
  }: {
    organizationId: string;
    flags: readonly (typeof STRICT_CREDITS_FLAG | typeof MODEL_CREDITS_FLAG)[];
  }): Promise<CreditRelease> {
    const target = { kind: "organization", organizationId } as const;
    try {
      const released = await Promise.all(
        flags.map((flag) => this.deps.flags.isEnabled(flag, target)),
      );
      return released.some(Boolean) ? "released" : "not_released";
    } catch (error) {
      logger.error({ error, organizationId }, "release flag read failed; credits unavailable");
      return "unknown";
    }
  }

  /** Auto top-up (ADR-253): its own flag, and credits sold at all; a failed read is off. */
  async isAutoTopUpReleased({ organizationId }: { organizationId: string }): Promise<boolean> {
    const target = { kind: "organization", organizationId } as const;
    try {
      const on = await this.deps.flags.isEnabled(AUTO_TOP_UP_FLAG, target);
      return on && (await this.isReleased({ organizationId }));
    } catch (error) {
      logger.error({ error, organizationId }, "auto top-up flag read failed; not offered");
      return false;
    }
  }
}
