// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { Currency } from "@langwatch/enterprise-billing-contract";
import type { Instant } from "@langwatch/time";
import { z } from "zod";

/** Where a purchase's payment stands: paid, disputed, a dispute we won, or refunded by Stripe. */
export const creditPurchaseStateSchema = z.enum(["paid", "disputed", "kept", "refunded_by_stripe"]);
export type CreditPurchaseState = z.infer<typeof creditPurchaseStateSchema>;

/** One Stripe dispute on a purchase's payment (ADR-250 decision 18), stamped at our clock. */
export type CreditPurchaseDispute = Readonly<{
  stripeDisputeId: string;
  disputedAt: Instant;
  /** Null while the dispute stops the credit. */
  keptAt: Instant | null;
}>;

/** One prepaid credits purchase (ADR-250). Money in whole US cents; times are our own clock. */
export type CreditPurchaseRecord = Readonly<{
  id: string;
  organizationId: string;
  amountUsdCents: number;
  /** What the card was charged, in the minor unit of `chargedCurrency`. */
  chargedAmountMinor: number;
  chargedCurrency: Currency;
  stripeCheckoutSessionId: string;
  stripePaymentIntentId: string | null;
  stripeInvoiceId: string | null;
  purchasedByUserId: string | null;
  purchasedAt: Instant;
  expiresAt: Instant;
  /** Worked out from the stamps and disputes on every read, never the stored column. */
  state: CreditPurchaseState;
  /** The first dispute's stamps, as the previous release reads them; one more dispute here. */
  disputedAt: Instant | null;
  keptAt: Instant | null;
  refundedAt: Instant | null;
  depletionNoticeSentAt: Instant | null;
  /** Each dispute by Stripe id, oldest opening first. */
  disputes: readonly CreditPurchaseDispute[];
}>;

/** Where Stripe said the payment stood when it was recorded: a refund, chargeback or win came first. */
export type CreditPurchaseStanding = Readonly<{
  state: CreditPurchaseState;
  disputedAt: Instant | null;
  keptAt: Instant | null;
  refundedAt: Instant | null;
  disputes: readonly CreditPurchaseDispute[];
}>;

/** A paid checkout as the webhook records it, with its standing written in the same row. */
export type CreditPurchasePaid = Readonly<{
  standing?: CreditPurchaseStanding;
  organizationId: string;
  amountUsdCents: number;
  chargedAmountMinor: number;
  chargedCurrency: Currency;
  stripeCheckoutSessionId: string;
  stripePaymentIntentId: string | null;
  stripeInvoiceId: string | null;
  purchasedByUserId: string | null;
  purchasedAt: Instant;
  expiresAt: Instant;
}>;

/** One dispute event on a payment, by Stripe's dispute id, stamped at `at`. */
export type CreditDisputeMark = Readonly<{
  stripePaymentIntentId: string;
  stripeDisputeId: string;
  at: Instant;
}>;

/** Several disputes on one payment, written together: `won` false is a chargeback. */
export type CreditDisputesMark = Readonly<{
  stripePaymentIntentId: string;
  disputes: readonly Readonly<{ stripeDisputeId: string; won: boolean }>[];
  at: Instant;
}>;

/**
 * Billing's prepaid credits purchases. One row per paid checkout session: a replayed webhook
 * gets the first row back, `recorded: false`. Each stamp is set once; a second changes nothing.
 * Every mark returns the purchases it stamped now, empty when there were none.
 */
export abstract class CreditPurchaseRepository {
  abstract recordPaid(
    input: CreditPurchasePaid,
  ): Promise<{ purchase: CreditPurchaseRecord; recorded: boolean }>;

  /** The organization's purchases, oldest `purchasedAt` first, ties by id. */
  abstract findByOrganization(input: { organizationId: string }): Promise<CreditPurchaseRecord[]>;

  /** Every purchase a payment intent paid for (one, in practice), oldest first. */
  abstract findByPaymentIntent(input: {
    stripePaymentIntentId: string;
  }): Promise<CreditPurchaseRecord[]>;

  /**
   * Each dispute in one write for the payment, all or none: a chargeback stops the purchase from
   * `at` once; a win restores it from `at`, never before (unseen opening = a dispute of no length).
   */
  abstract markDisputes(input: CreditDisputesMark): Promise<CreditPurchaseRecord[]>;

  /** A chargeback opened (or was lost): that dispute stops the purchase from `at`, once. */
  markDisputeOpened({
    stripeDisputeId,
    ...mark
  }: CreditDisputeMark): Promise<CreditPurchaseRecord[]> {
    return this.markDisputes({ ...mark, disputes: [{ stripeDisputeId, won: false }] });
  }

  /** That dispute was won: the purchase pays again from `at`, never before. */
  markDisputeWon({ stripeDisputeId, ...mark }: CreditDisputeMark): Promise<CreditPurchaseRecord[]> {
    return this.markDisputes({ ...mark, disputes: [{ stripeDisputeId, won: true }] });
  }

  /** Stripe refunded the payment: the purchase stops paying from `at`, for good. */
  abstract markRefunded(input: {
    stripePaymentIntentId: string;
    at: Instant;
  }): Promise<CreditPurchaseRecord[]>;

  /** Claims the one "credits ran out" email for this purchase; false when it went already. */
  abstract markDepletionNoticeSent(input: {
    organizationId: string;
    id: string;
    at: Instant;
  }): Promise<boolean>;
}
