// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * How the Credits box words its money, plan and purchases (ADR-250).
 * Spec: enterprise/modules/billing/specs/credits.feature.
 */
import {
  type CreditPlanLabel,
  type CreditsApiRead,
  type CreditsSummary,
  type CreditPurchaseView,
  NANO_USD_PER_CENT,
} from "@langwatch/enterprise-billing-contract";

import type { CreditPurchaseRecord } from "../repositories/credit-purchase.repository.ts";

/** Dollars to two decimals, rounded down: what is left or spent is never overstated. */
export const creditUsdOf = (nanoUsd: number): number =>
  Math.floor(Math.max(nanoUsd, 0) / NANO_USD_PER_CENT) / 100;

export function creditPlanLabelOf({
  usageBilled,
  free,
}: {
  usageBilled: boolean;
  free: boolean;
}): CreditPlanLabel {
  if (usageBilled) return "pay_as_you_go";
  return free ? "free" : "other";
}

export function creditPurchaseViewOf({
  record,
  remainingNanoUsd,
  status,
}: {
  record: CreditPurchaseRecord;
  remainingNanoUsd: number;
  status: CreditPurchaseView["status"];
}): CreditPurchaseView {
  return {
    id: record.id,
    amountUsd: record.amountUsdCents / 100,
    chargedAmountMinor: record.chargedAmountMinor,
    chargedCurrency: record.chargedCurrency,
    purchasedAt: record.purchasedAt.epochMilliseconds,
    expiresAt: record.expiresAt.epochMilliseconds,
    remainingUsd: creditUsdOf(remainingNanoUsd),
    status,
    checkoutSessionId: record.stripeCheckoutSessionId,
    // An auto top-up is keyed by its invoice, a bought purchase by its checkout (ADR-253 decision 12).
    source: record.stripeCheckoutSessionId.startsWith("in_") ? "auto_top_up" : "purchase",
  };
}

/** The Credits box as an API key reads it (ADR-250 d. 19): no card, purchases or payment link. */
export function creditsApiReadOf({ summary }: { summary: CreditsSummary }): CreditsApiRead {
  const { autoTopUp } = summary;
  return {
    available: summary.available,
    balanceUsd: summary.balanceUsd,
    runningLow: summary.runningLow,
    payer: summary.payer,
    spentFromCreditsThisMonthUsd: summary.spentFromCreditsThisMonthUsd,
    autoTopUp: {
      status: autoTopUp.status,
      amountUsd: autoTopUp.amountUsd,
      thresholdUsd: autoTopUp.thresholdUsd,
      monthlyLimitUsd: autoTopUp.monthlyLimitUsd,
      chargedThisMonthUsd: autoTopUp.chargedThisMonthUsd,
      limitReached: autoTopUp.limitReached,
    },
  };
}
