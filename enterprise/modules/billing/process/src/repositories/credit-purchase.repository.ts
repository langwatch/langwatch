// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { Currency } from "@langwatch/enterprise-billing-contract";
import type { Instant } from "@langwatch/time";
import { z } from "zod";

/** Where a purchase's payment stands: paid, disputed, a dispute we won, or refunded by Stripe. */
export const creditPurchaseStateSchema = z.enum(["paid", "disputed", "kept", "refunded_by_stripe"]);
export type CreditPurchaseState = z.infer<typeof creditPurchaseStateSchema>;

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
  /** Whether Strict checks may draw it: release_strict_credits was on at checkout (ADR-252 v3). */
  paysStrict: boolean;
  purchasedAt: Instant;
  expiresAt: Instant;
  state: CreditPurchaseState;
  disputedAt: Instant | null;
  keptAt: Instant | null;
  refundedAt: Instant | null;
  depletionNoticeSentAt: Instant | null;
}>;

/** Where Stripe said the payment stood when it was recorded: a refund, chargeback or win came first. */
export type CreditPurchaseStanding = Readonly<{
  state: CreditPurchaseState;
  disputedAt: Instant | null;
  keptAt: Instant | null;
  refundedAt: Instant | null;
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
  /** Whether Strict checks may draw it: release_strict_credits was on at checkout (ADR-252 v3). */
  paysStrict: boolean;
  purchasedAt: Instant;
  expiresAt: Instant;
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

  /** A dispute was opened on the payment: the purchase stops paying from `at`. */
  abstract markDisputed(input: {
    stripePaymentIntentId: string;
    at: Instant;
  }): Promise<CreditPurchaseRecord[]>;

  /** A disputed payment's dispute was won: the purchase pays again from `at`, never before. */
  abstract markKept(input: {
    stripePaymentIntentId: string;
    at: Instant;
  }): Promise<CreditPurchaseRecord[]>;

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
