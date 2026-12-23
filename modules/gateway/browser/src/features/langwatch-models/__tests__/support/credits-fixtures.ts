/** Billing's credits summary as the Playground tests read it, parsed by billing's own schema. */
import {
  type CreditPurchaseView,
  type CreditsSummary,
  creditsSummarySchema,
} from "@langwatch/enterprise-billing-contract";

/** One paid purchase of 25 USD, still paying. */
export const A_PURCHASE: CreditPurchaseView = {
  id: "purchase-1",
  amountUsd: 25,
  chargedAmountMinor: 2500,
  chargedCurrency: "USD",
  purchasedAt: 1_766_400_000_000,
  expiresAt: 1_797_936_000_000,
  remainingUsd: 4.82,
  status: "active",
  checkoutSessionId: "cs_1",
  source: "purchase",
};

export function creditsSummaryFixture({
  balanceUsd,
  purchases = [A_PURCHASE],
}: {
  balanceUsd: number;
  purchases?: readonly CreditPurchaseView[];
}): CreditsSummary {
  return creditsSummarySchema.parse({
    available: true,
    balanceUsd,
    runningLow: false,
    payer: balanceUsd > 0 ? "credits" : "none",
    planLabel: "free",
    currency: "USD",
    spentFromCreditsThisMonthUsd: 0,
    expiringIn30DaysUsd: 0,
    purchases,
    autoTopUp: {
      offered: false,
      status: "never",
      amountUsd: null,
      charge: null,
      thresholdUsd: null,
      monthlyLimitUsd: null,
      chargedThisMonthUsd: 0,
      limitReached: false,
      limitResetsAt: null,
      card: null,
      endReason: null,
      endedAt: null,
      confirmUrl: null,
    },
  });
}
