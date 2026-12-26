// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { NurturingSignal } from "@langwatch/enterprise-nurturing-contract";

import type { NurturingClaimRepository } from "../repositories/nurturing-claim.repository.ts";
import { preReleaseKeyBudgetSourceEventIdOf } from "../rules/nurturing-gateway-facts.rules.ts";

/**
 * Reads whether v3.37.0 already warned for this budget crossing; remove once every pre-release
 * claim has expired.
 */
export class NurturingPreReleaseBudgetWarningService {
  static create(
    claims: Pick<NurturingClaimRepository, "exists">,
  ): NurturingPreReleaseBudgetWarningService {
    return new NurturingPreReleaseBudgetWarningService(claims);
  }

  private constructor(private readonly claims: Pick<NurturingClaimRepository, "exists">) {}

  /** A budget warning whose v3.37.0 claim, keyed without the limit, still holds; only read. */
  async warned(signal: NurturingSignal): Promise<boolean> {
    if (signal.kind !== "key_budget_threshold") return false;
    const preReleaseId = preReleaseKeyBudgetSourceEventIdOf(signal);
    return this.claims.exists(`nurturing:${signal.kind}:${preReleaseId}`);
  }
}
