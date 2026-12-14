/**
 * A free organisation's first $1.00 of Strict on Cloud (ADR 002): folds billing's usage-billed
 * fact, and answers whether a priced call may still run and what the settings page shows.
 * Spec: modules/data-privacy/specs/pii-strict-free-allowance.feature
 */
import type { PiiStrictFreeAllowanceShown } from "@langwatch/data-privacy-contract";
import { PII_STRICT_FREE_ALLOWANCE_NANO_USD } from "@langwatch/data-privacy-contract/pii-redaction-spend";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";

import type { PiiRedactionSpendTotalRepository } from "../repositories/pii-redaction-spend-total.repository.ts";
import type { PiiRedactionUsageBillingRepository } from "../repositories/pii-redaction-usage-billing.repository.ts";
import {
  PII_REDACTION_MODEL_FREE_FLAG,
  PII_STRICT_FREE_ALLOWANCE_FLAG,
} from "../rules/pii-redaction-model.rules.ts";
import {
  type PiiStrictFreeAllowance,
  piiStrictFreeAllowanceOf,
} from "../rules/pii-strict-free-allowance.rules.ts";

type PiiStrictFreeAllowanceDependencies = Readonly<{
  usageBilling: PiiRedactionUsageBillingRepository;
  spendTotals: Pick<PiiRedactionSpendTotalRepository, "findTotal">;
  featureFlags: Pick<FeatureFlagApi, "isEnabled">;
  /** Self-hosted, the model comes with the licence and nothing is priced or capped. */
  selfHosted: boolean;
}>;

/** Whether a priced Strict call may run: no cap, the allowance not yet used, or used. */
export type PiiStrictFreeAllowanceCap = "uncapped" | "allowance_left" | "allowance_used";

export class PiiStrictFreeAllowanceService {
  static create(input: PiiStrictFreeAllowanceDependencies): PiiStrictFreeAllowanceService {
    return new PiiStrictFreeAllowanceService(input);
  }

  private constructor(private readonly deps: PiiStrictFreeAllowanceDependencies) {}

  /** Billing's usage-billed fact, real or catch-up; the newest stamp wins. */
  usageBillingChanged(input: {
    organizationId: string;
    usageBilled: boolean;
    paidPlan: boolean;
    occurredAt: number;
    fromCatchUp: boolean;
  }): Promise<void> {
    const { occurredAt, ...fact } = input;
    return this.deps.usageBilling.upsert({ ...fact, occurredAtMs: occurredAt });
  }

  /**
   * For a priced call already routed past the free list: uncapped off Cloud, with the flag off or
   * for an organisation that pays; used when nothing is left or `priceNanoUsd` does not fit.
   */
  async capOf({
    organizationId,
    priceNanoUsd = 0,
  }: {
    organizationId: string;
    /** The price of the call about to run, when it is known before it runs (the gateway). */
    priceNanoUsd?: number;
  }): Promise<PiiStrictFreeAllowanceCap> {
    if (this.deps.selfHosted) return "uncapped";
    if (!(await this.#flagOn({ organizationId }))) return "uncapped";
    const allowance = await this.#allowanceOf({ organizationId });
    if (allowance.kind !== "free") return "uncapped";
    return allowance.leftNanoUsd > 0 && priceNanoUsd <= allowance.leftNanoUsd
      ? "allowance_left"
      : "allowance_used";
  }

  /** What the settings page shows: the allowance where it applies, `none` everywhere else. */
  async shownAllowanceOf({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<PiiStrictFreeAllowanceShown> {
    if (this.deps.selfHosted) return { kind: "none" };
    const [flagOn, freeListed] = await Promise.all([
      this.#flagOn({ organizationId }),
      this.deps.featureFlags.isEnabled(PII_REDACTION_MODEL_FREE_FLAG, {
        kind: "organization",
        organizationId,
      }),
    ]);
    if (!flagOn || freeListed) return { kind: "none" };
    const allowance = await this.#allowanceOf({ organizationId });
    if (allowance.kind !== "free") return { kind: "none" };
    return {
      kind: "free",
      allowanceNanoUsd: PII_STRICT_FREE_ALLOWANCE_NANO_USD,
      leftNanoUsd: allowance.leftNanoUsd,
    };
  }

  #flagOn({ organizationId }: { organizationId: string }): Promise<boolean> {
    return this.deps.featureFlags.isEnabled(PII_STRICT_FREE_ALLOWANCE_FLAG, {
      kind: "organization",
      organizationId,
    });
  }

  async #allowanceOf({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<PiiStrictFreeAllowance> {
    // Billing first: a paying organization never waits on, or fails with, the spend read.
    const usageBilling = await this.deps.usageBilling.getUsageBilling({ organizationId });
    const exempt = piiStrictFreeAllowanceOf({ usageBilling, spentNanoUsd: 0 });
    if (exempt.kind !== "free") return exempt;
    const { spentNanoUsd } = await this.deps.spendTotals.findTotal({ organizationId });
    return piiStrictFreeAllowanceOf({ usageBilling, spentNanoUsd });
  }
}
