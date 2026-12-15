// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * Which Stripe dispute statuses stop a credits purchase (ADR-250 decision 11): only a chargeback,
 * open or lost. An inquiry (`warning_*`), a prevented or a won dispute takes no money back.
 * Spec: enterprise/modules/billing/specs/credits.feature.
 */
import type { Instant } from "@langwatch/time";

import type { CreditPurchaseStanding } from "../repositories/credit-purchase.repository.ts";

const CHARGEBACK_STATUSES: ReadonlySet<string> = new Set([
  "needs_response",
  "under_review",
  "lost",
]);

/** Whether a dispute in this status stops the purchase's remaining credit. */
export function disputeStopsCredit(status: string | undefined): boolean {
  return status !== undefined && CHARGEBACK_STATUSES.has(status);
}

/**
 * The standing a purchase is recorded with, from Stripe's word on its payment (decision 16): a
 * refund or chargeback that came first is stamped at `at`, a refund over a chargeback.
 */
export function creditStandingOf({
  standing,
  at,
}: {
  standing: Readonly<{ refunded: boolean; disputeStatuses: readonly string[] }>;
  at: Instant;
}): CreditPurchaseStanding {
  const disputed = standing.disputeStatuses.some(disputeStopsCredit);
  const unrefunded = disputed ? "disputed" : "paid";
  return {
    state: standing.refunded ? "refunded_by_stripe" : unrefunded,
    disputedAt: disputed ? at : null,
    refundedAt: standing.refunded ? at : null,
  };
}
