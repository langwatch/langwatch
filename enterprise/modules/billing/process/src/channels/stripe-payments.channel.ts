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
  /** Ticked auto top-up (ADR-253): cards only, saved for off-session use, the terms above Pay. */
  saveCardForAutoTopUp?: Readonly<{ termsText: string }>;
}>;

/** The card a paid checkout saved for later, with what the screens show of it. */
export type BillingSavedCard = Readonly<{ paymentMethodId: string; brand: string; last4: string }>;

/** Where a one-off payment stands at Stripe now: refunded at all, and each dispute by id. */
export type BillingPaymentStanding = Readonly<{
  refunded: boolean;
  disputes: readonly Readonly<{ id: string; status: string }>[];
}>;

export abstract class StripePaymentsChannel {
  /** Opens a one-off checkout (mode payment) for the customer; answers its id and page. */
  abstract createPaymentCheckoutSession(
    request: BillingPaymentCheckoutRequest,
  ): Promise<{ checkoutSessionId: string; url: string | null }>;
  /** The payment's refund and disputes as Stripe holds them now; throws when Stripe cannot say. */
  abstract getPaymentStanding(input: { paymentIntentId: string }): Promise<BillingPaymentStanding>;
  /** The card the payment saved for off-session use; empty when it saved none. */
  abstract findSavedCards(input: { paymentIntentId: string }): Promise<BillingSavedCard[]>;
  /** Detaches a saved card from its customer; a card already detached is not an error. */
  abstract detachCard(input: { paymentMethodId: string }): Promise<void>;
}
