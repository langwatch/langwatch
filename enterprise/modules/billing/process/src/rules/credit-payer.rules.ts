// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * Who pays for a billable Strict check (ADR-250 decision 2): credits while the balance is above
 * $0, then the monthly bill for a usage-billed organisation (`usage-billed.rules.ts`), else nobody.
 * A failed balance read is never free (decision 8). Spec: enterprise/modules/billing/specs/credits.feature.
 */
import type { CreditPayer } from "@langwatch/enterprise-billing-contract";

/** `balanceNanoUsd` is null when the balance could not be read. */
export function creditPayerOf({
  balanceNanoUsd,
  usageBilled,
}: {
  balanceNanoUsd: number | null;
  usageBilled: boolean;
}): CreditPayer {
  if (balanceNanoUsd !== null && balanceNanoUsd > 0) return "credits";
  if (usageBilled) return "monthly_bill";
  return balanceNanoUsd === null ? "unknown" : "none";
}
