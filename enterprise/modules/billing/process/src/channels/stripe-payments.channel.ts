// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

/**
 * The one-off payments subject of billing's Stripe channels (Q69): a prepaid credits checkout
 * (ADR-250), in billing's own shapes; the http tier maps it to the SDK's.
 */

/** A one-off checkout of one line, paid once, that leaves an invoice as the VAT receipt. */
export type BillingPaymentCheckoutRequest = Readonly<{
  customerId: string;
  /** Lower-case ISO code the checkout is charged in. */
  currency: string;
  /** The one line sold: its name on the receipt and its price in the currency's minor unit. */
  line: Readonly<{ name: string; unitAmountMinor: number }>;
  /** Kept on the session, its payment and its invoice, so the paid webhook can read it back. */
  metadata: Readonly<Record<string, string>>;
  successUrl: string;
  cancelUrl: string;
  clientReferenceId: string;
}>;

/** Where a one-off payment stands at Stripe now: refunded at all, and each dispute's status. */
export type BillingPaymentStanding = Readonly<{
  refunded: boolean;
  disputeStatuses: readonly string[];
}>;

export abstract class StripePaymentsChannel {
  /** Opens a one-off checkout (mode payment) for the customer; answers its id and page. */
  abstract createPaymentCheckoutSession(
    request: BillingPaymentCheckoutRequest,
  ): Promise<{ checkoutSessionId: string; url: string | null }>;
  /** The payment's refund and disputes as Stripe holds them now; throws when Stripe cannot say. */
  abstract getPaymentStanding(input: { paymentIntentId: string }): Promise<BillingPaymentStanding>;
}
