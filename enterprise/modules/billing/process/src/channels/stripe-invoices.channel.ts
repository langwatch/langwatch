// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

/**
 * The invoices subject of billing's Stripe channels (Q69): a customer's issued
 * invoices, in billing's own shape; the http tier maps the SDK's.
 */

import type { BillingInvoice } from "../rules/billing-stripe-shapes.rules.ts";
import type { SeatInvoicePurpose } from "../rules/seat-invoice.rules.ts";

/** One invoice, the card its last charge tried when Stripe names one, and the seats it buys. */
export type BillingInvoiceDetail = BillingInvoice &
  Readonly<{
    card: Readonly<{ brand: string; last4: string }> | null;
    seatPurchase: SeatInvoicePurpose | null;
  }>;

/** An auto top-up charge (ADR-253): one invoice, paid off-session with the saved card. */
export type AutoTopUpChargeRequest = Readonly<{
  customerId: string;
  paymentMethodId: string;
  /** Before tax, in the currency's minor unit; tax is added on top. */
  amountMinor: number;
  currency: string;
  description: string;
  metadata: Readonly<Record<string, string>>;
  /** Every call the charge makes derives its idempotency key from this one. */
  idempotencyKey: string;
}>;

/**
 * How an auto top-up charge ended. `needs_confirmation`: the bank wants the cardholder, the
 * invoice stays open on its page; `declined`: refused, the invoice is open and ours to void;
 * `not_taxable`: Stripe could not place the customer for tax; `not_chargeable`: Stripe would
 * charge more than agreed (a balance owed); in both the card was never tried.
 */
export type AutoTopUpChargeResult = Readonly<{
  outcome: "paid" | "needs_confirmation" | "declined" | "not_taxable" | "not_chargeable";
  invoiceId: string;
  paymentIntentId: string | null;
  confirmUrl: string | null;
  failureCode: string | null;
  taxMinor: number | null;
  totalMinor: number;
}>;

export abstract class StripeInvoicesChannel {
  /**
   * Charges an auto top-up: a one-off invoice with automatic tax, none of the customer's pending
   * items, paid at once off-session with the saved card; Stripe never retries it. Throws when
   * Stripe gives no answer, and a second call with the same key replays the first.
   */
  abstract chargeAutoTopUp(request: AutoTopUpChargeRequest): Promise<AutoTopUpChargeResult>;

  /** Throws away an auto top-up invoice still a draft (Stripe could not tax it); voids nothing. */
  abstract deleteDraftInvoice(input: { invoiceId: string }): Promise<void>;

  /** The customer's newest invoices first, at most `limit` of them; drafts included. */
  abstract listInvoices(input: { customerId: string; limit: number }): Promise<BillingInvoice[]>;

  /** The payment intent that paid an invoice, as a one-element list; empty when none has. */
  abstract findPaymentIntentOf(input: { invoiceId: string }): Promise<string[]>;

  /** One invoice by id; throws when Stripe cannot answer it. */
  abstract getInvoice(input: { invoiceId: string }): Promise<BillingInvoiceDetail>;

  /** Voids an open invoice, dropping the subscription change it holds; throws when refused. */
  abstract voidInvoice(input: { invoiceId: string }): Promise<void>;

  /**
   * Bills `amountCents` (before tax) for a seat purchase on an invoice of its own, with none of
   * the customer's pending items, and tries the subscription's card at once. Answers it paid, or
   * open when the card was declined or needs the customer to act.
   */
  abstract chargeSeatInvoice(input: {
    customerId: string;
    purpose: SeatInvoicePurpose;
    amountCents: number;
    currency: string;
    description: string;
  }): Promise<BillingInvoiceDetail>;

  /** Every customer's open seat invoices, so a pass can void the ones past their lifetime. */
  abstract findAllOpenSeatInvoices(): Promise<BillingInvoiceDetail[]>;

  /** The customer's open seat invoices for the subscription, newest first. */
  abstract findOpenSeatInvoices(input: {
    customerId: string;
    subscriptionId: string;
  }): Promise<BillingInvoiceDetail[]>;
}
