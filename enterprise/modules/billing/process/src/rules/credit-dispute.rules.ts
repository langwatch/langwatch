// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * Which Stripe dispute statuses stop a credits purchase (ADR-250 decision 11): only a chargeback,
 * open or lost. An inquiry (`warning_*`), a prevented or a won dispute takes no money back.
 * Spec: enterprise/modules/billing/specs/credits.feature.
 */
import type { Instant } from "@langwatch/time";

import type {
  CreditPurchaseStanding,
  CreditPurchaseState,
} from "../repositories/credit-purchase.repository.ts";

const CHARGEBACK_STATUSES: ReadonlySet<string> = new Set([
  "needs_response",
  "under_review",
  "lost",
]);

/** Whether a dispute in this status stops the purchase's remaining credit. */
export function disputeStopsCredit(status: string | undefined): boolean {
  return status !== undefined && CHARGEBACK_STATUSES.has(status);
}

/** Whether Stripe's word on a payment is a won dispute and no chargeback still open or lost. */
export function disputeWasWon(disputeStatuses: readonly string[]): boolean {
  return disputeStatuses.includes("won") && !disputeStatuses.some(disputeStopsCredit);
}

/**
 * The standing a purchase is recorded with, from Stripe's word on its payment (decisions 13 and
 * 16), stamped at `at`: a win is a dispute of no length, a refund wins over all.
 */
export function creditStandingOf({
  standing,
  at,
}: {
  standing: Readonly<{ refunded: boolean; disputeStatuses: readonly string[] }>;
  at: Instant;
}): CreditPurchaseStanding {
  const disputed = standing.disputeStatuses.some(disputeStopsCredit);
  const won = disputeWasWon(standing.disputeStatuses);
  const states: [boolean, CreditPurchaseState][] = [
    [standing.refunded, "refunded_by_stripe"],
    [disputed, "disputed"],
    [won, "kept"],
  ];
  return {
    state: states.find(([applies]) => applies)?.[1] ?? "paid",
    disputedAt: disputed || won ? at : null,
    keptAt: won ? at : null,
    refundedAt: standing.refunded ? at : null,
  };
}
