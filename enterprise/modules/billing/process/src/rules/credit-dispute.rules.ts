// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * Which Stripe dispute statuses stop a credits purchase (ADR-250 decisions 11 and 18): only a
 * chargeback, open or lost. An inquiry (`warning_*`), a prevented or a won dispute takes no money back.
 * Spec: enterprise/modules/billing/specs/credits.feature.
 */
import type { Instant } from "@langwatch/time";

import type {
  CreditPurchaseDispute,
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

/** What one dispute's status means for a purchase: it stops the credit, it was won, or neither. */
export type DisputeOutcome = "stops" | "won" | "none";

export function disputeOutcomeOf(status: string): DisputeOutcome {
  if (disputeStopsCredit(status)) return "stops";
  return status === "won" ? "won" : "none";
}

/**
 * The standing a purchase is recorded with, from Stripe's word on its payment (decisions 13, 16
 * and 18), stamped at `at`: each chargeback open, each win a dispute of no length, a refund over all.
 */
export function creditStandingOf({
  standing,
  at,
}: {
  standing: Readonly<{ refunded: boolean; disputes: readonly { id: string; status: string }[] }>;
  at: Instant;
}): CreditPurchaseStanding {
  const disputes: CreditPurchaseDispute[] = standing.disputes.flatMap(({ id, status }) => {
    const outcome = disputeOutcomeOf(status);
    if (outcome === "none") return [];
    return [{ stripeDisputeId: id, disputedAt: at, keptAt: outcome === "won" ? at : null }];
  });
  const disputed = disputes.some(({ keptAt }) => keptAt === null);
  const won = disputes.length > 0 && !disputed;
  return {
    state: creditPurchaseStateOf({
      refundedAt: standing.refunded ? at : null,
      disputedAt: disputed || won ? at : null,
      keptAt: won ? at : null,
      disputes,
    }),
    disputedAt: disputed || won ? at : null,
    keptAt: won ? at : null,
    refundedAt: standing.refunded ? at : null,
    disputes,
  };
}

/**
 * A purchase's state, worked out from its stamps (decision 18): refunded over all, then disputed
 * while any dispute is open (its first-dispute stamps count as one), kept once any was won.
 */
export function creditPurchaseStateOf({
  refundedAt,
  disputedAt,
  keptAt,
  disputes,
}: {
  refundedAt: Instant | null;
  disputedAt: Instant | null;
  keptAt: Instant | null;
  disputes: readonly CreditPurchaseDispute[];
}): CreditPurchaseState {
  if (refundedAt !== null) return "refunded_by_stripe";
  const open =
    (disputedAt !== null && keptAt === null) || disputes.some((each) => each.keptAt === null);
  if (open) return "disputed";
  return disputedAt !== null || disputes.length > 0 ? "kept" : "paid";
}

/**
 * When a dispute's win counts from: our clock now, or the win the previous release already recorded
 * on the purchase for a dispute opened before it, so spend it paid stays paid (ADR-250 decision 18).
 */
export function disputeWonAt({
  disputedAt,
  purchaseKeptAt,
  at,
}: {
  disputedAt: Instant;
  purchaseKeptAt: Instant | null;
  at: Instant;
}): Instant {
  return purchaseKeptAt && disputedAt.epochMilliseconds <= purchaseKeptAt.epochMilliseconds
    ? purchaseKeptAt
    : at;
}
