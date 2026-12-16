// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import type Stripe from "stripe";

import type { BillingInvoice } from "../../rules/billing-stripe-shapes.rules.ts";
import { AUTO_TOP_UP_BALANCE_OWED } from "../../rules/credit-auto-top-up.rules.ts";
import {
  SEAT_INVOICE_MARKER_KEY,
  SEAT_INVOICE_MARKER_VALUE,
  SEAT_INVOICE_SUBSCRIPTION_KEY,
  type SeatInvoicePurpose,
  seatInvoiceMetadata,
  readSeatInvoice,
} from "../../rules/seat-invoice.rules.ts";
import {
  StripeInvoicesChannel,
  type AutoTopUpChargeRequest,
  type AutoTopUpChargeResult,
  type BillingInvoiceDetail,
} from "../stripe-invoices.channel.ts";

/** Stripe's invoices over billing's one client. */
export class HttpStripeInvoicesChannel extends StripeInvoicesChannel {
  private constructor(private readonly stripe: Stripe) {
    super();
  }

  static create(input: { stripe: Stripe }): HttpStripeInvoicesChannel {
    return new HttpStripeInvoicesChannel(input.stripe);
  }

  async listInvoices({
    customerId,
    limit,
  }: {
    customerId: string;
    limit: number;
  }): Promise<BillingInvoice[]> {
    const page = await this.stripe.invoices.list({ customer: customerId, limit });
    return page.data.map(invoiceOf);
  }

  async findPaymentIntentOf({ invoiceId }: { invoiceId: string }): Promise<string[]> {
    // Read at the client's pinned API version, which still names the invoice's intent.
    const { paymentIntentId } = answerOf(await this.stripe.invoices.retrieve(invoiceId));
    return paymentIntentId ? [paymentIntentId] : [];
  }

  async getInvoice({ invoiceId }: { invoiceId: string }): Promise<BillingInvoiceDetail> {
    const invoice = await this.stripe.invoices.retrieve(invoiceId, {
      expand: ["payment_intent.payment_method", "payment_intent.last_payment_error.payment_method"],
    });
    return detailOf(invoice);
  }

  async voidInvoice({ invoiceId }: { invoiceId: string }): Promise<void> {
    await this.stripe.invoices.voidInvoice(invoiceId);
  }

  async chargeSeatInvoice({
    customerId,
    purpose,
    amountCents,
    currency,
    description,
  }: {
    customerId: string;
    purpose: SeatInvoicePurpose;
    amountCents: number;
    currency: string;
    description: string;
  }): Promise<BillingInvoiceDetail> {
    const subscription = await this.stripe.subscriptions.retrieve(purpose.subscriptionId);
    const method = subscription.default_payment_method;
    const metadata = seatInvoiceMetadata(purpose);
    // auto_advance off: Stripe neither charges it later nor retries it; billing pays it now.
    const draft = await this.stripe.invoices.create({
      customer: customerId,
      currency,
      collection_method: "charge_automatically",
      auto_advance: false,
      pending_invoice_items_behavior: "exclude",
      automatic_tax: { enabled: subscription.automatic_tax?.enabled ?? false },
      description,
      metadata,
      ...(method
        ? { default_payment_method: typeof method === "string" ? method : method.id }
        : {}),
    });
    await this.stripe.invoiceItems.create({
      customer: customerId,
      invoice: draft.id,
      amount: amountCents,
      currency,
      description,
      metadata,
    });
    const finalized = await this.stripe.invoices.finalizeInvoice(draft.id, { auto_advance: false });
    if (finalized.status !== "open") return this.getInvoice({ invoiceId: draft.id });
    try {
      await this.stripe.invoices.pay(draft.id);
    } catch (error) {
      if (!isCardRefusal(error)) throw error;
    }
    return this.getInvoice({ invoiceId: draft.id });
  }

  async chargeAutoTopUp(request: AutoTopUpChargeRequest): Promise<AutoTopUpChargeResult> {
    const { customerId, currency, description, idempotencyKey: key } = request;
    const metadata = { ...request.metadata };
    // auto_advance off: Stripe neither charges it later nor retries it (ADR-253 decision 8).
    const draft = await this.stripe.invoices.create(
      {
        customer: customerId,
        currency,
        collection_method: "charge_automatically",
        auto_advance: false,
        pending_invoice_items_behavior: "exclude",
        automatic_tax: { enabled: true },
        default_payment_method: request.paymentMethodId,
        payment_settings: { payment_method_types: ["card"] },
        description,
        metadata,
      },
      { idempotencyKey: `${key}:invoice` },
    );
    await this.stripe.invoiceItems.create(
      {
        customer: customerId,
        invoice: draft.id,
        amount: request.amountMinor,
        currency,
        // The agreed amount is before tax: tax goes on top, whatever the account's default.
        tax_behavior: "exclusive",
        description,
        metadata,
      },
      { idempotencyKey: `${key}:item` },
    );
    let finalized: Stripe.Invoice;
    try {
      finalized = await this.stripe.invoices.finalizeInvoice(
        draft.id,
        { auto_advance: false },
        { idempotencyKey: `${key}:finalize` },
      );
    } catch (error) {
      if (stripeCodeOf(error) !== "customer_tax_location_invalid") throw error;
      return {
        ...answerOf(draft),
        outcome: "not_taxable",
        failureCode: "customer_tax_location_invalid",
      };
    }
    // A customer balance owed is added to the next invoice: never charge more than the agreed total.
    if (finalized.amount_due > finalized.total) {
      return {
        ...answerOf(finalized),
        outcome: "not_chargeable",
        failureCode: AUTO_TOP_UP_BALANCE_OWED,
      };
    }
    let failureCode: string | null = null;
    try {
      await this.stripe.invoices.pay(
        draft.id,
        { off_session: true, payment_method: request.paymentMethodId },
        { idempotencyKey: `${key}:pay` },
      );
    } catch (error) {
      if (!isCardRefusal(error)) throw error;
      failureCode = declineCodeOf(error);
    }
    const invoice = await this.stripe.invoices.retrieve(draft.id);
    if (invoice.status === "paid")
      return { ...answerOf(invoice), outcome: "paid", failureCode: null };
    return {
      ...answerOf(invoice),
      outcome: failureCode === "authentication_required" ? "needs_confirmation" : "declined",
      failureCode: failureCode ?? "unknown",
    };
  }

  async deleteDraftInvoice({ invoiceId }: { invoiceId: string }): Promise<void> {
    await this.stripe.invoices.del(invoiceId);
  }

  async findOpenSeatInvoices({
    customerId,
    subscriptionId,
  }: {
    customerId: string;
    subscriptionId: string;
  }): Promise<BillingInvoiceDetail[]> {
    // A listing, not a search: search lags writes, and a second click comes seconds later.
    const page = await this.stripe.invoices.list({
      customer: customerId,
      status: "open",
      limit: 20,
    });
    return page.data
      .filter((invoice) => invoice.metadata?.[SEAT_INVOICE_SUBSCRIPTION_KEY] === subscriptionId)
      .map(detailOf);
  }

  /** A search, not a listing: other customers' open invoices never crowd out a seat invoice. */
  async findAllOpenSeatInvoices(): Promise<BillingInvoiceDetail[]> {
    const found = await this.stripe.invoices
      .search({ query: OPEN_SEAT_INVOICES_QUERY, limit: 100 })
      .autoPagingToArray({ limit: OPEN_SEAT_INVOICE_SCAN_LIMIT });
    return found.filter((invoice) => readSeatInvoice(invoice.metadata).seatInvoice).map(detailOf);
  }
}

/** Search lags writes by about a minute, which a 15-minute pass over day-old invoices never feels. */
/** Only open seat invoices match, and each voids within a day, so the cap is never near. */
const OPEN_SEAT_INVOICE_SCAN_LIMIT = 10_000;

const OPEN_SEAT_INVOICES_QUERY = `status:'open' AND metadata['${SEAT_INVOICE_MARKER_KEY}']:'${SEAT_INVOICE_MARKER_VALUE}'`;

/** A decline or a payment waiting on the customer: the invoice stays open for them to pay. */
function isCardRefusal(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "type" in error &&
    (error as { type: unknown }).type === "StripeCardError"
  );
}

/** Stripe's error code (`authentication_required`, `card_declined`, a tax refusal), "" without one. */
function stripeCodeOf(error: unknown): string {
  if (typeof error !== "object" || error === null || !("code" in error)) return "";
  return typeof error.code === "string" ? error.code : "";
}

/** Why a card was refused: the bank's decline code when it gave one, else Stripe's code. */
function declineCodeOf(error: unknown): string {
  const decline =
    typeof error === "object" && error !== null && "decline_code" in error
      ? error.decline_code
      : null;
  if (stripeCodeOf(error) === "authentication_required") return "authentication_required";
  return typeof decline === "string" ? decline : stripeCodeOf(error) || "card_declined";
}

function answerOf(invoice: Stripe.Invoice): Omit<AutoTopUpChargeResult, "outcome" | "failureCode"> {
  const intent = invoice.payment_intent;
  return {
    invoiceId: invoice.id,
    paymentIntentId: typeof intent === "string" ? intent : (intent?.id ?? null),
    confirmUrl: invoice.hosted_invoice_url ?? null,
    taxMinor: invoice.tax ?? null,
    totalMinor: invoice.total,
  };
}

function detailOf(invoice: Stripe.Invoice): BillingInvoiceDetail {
  const seat = readSeatInvoice(invoice.metadata);
  return {
    ...invoiceOf(invoice),
    card: cardOf(invoice),
    seatPurchase: seat.seatInvoice ? seat.purpose : null,
  };
}

/** The card the invoice's payment tried: the attached method, else the one its last error names. */
function cardOf(invoice: Stripe.Invoice): BillingInvoiceDetail["card"] {
  const intent = typeof invoice.payment_intent === "object" ? invoice.payment_intent : null;
  const candidates = [intent?.payment_method, intent?.last_payment_error?.payment_method];
  for (const method of candidates) {
    if (method && typeof method === "object" && method.card) {
      return { brand: brandName(method.card.brand), last4: method.card.last4 };
    }
  }
  return null;
}

const BRAND_NAMES: Record<string, string> = {
  amex: "American Express",
  diners: "Diners Club",
  discover: "Discover",
  jcb: "JCB",
  mastercard: "Mastercard",
  unionpay: "UnionPay",
  visa: "Visa",
};

function brandName(brand: string): string {
  return BRAND_NAMES[brand] ?? "card";
}

function invoiceOf(invoice: Stripe.Invoice): BillingInvoice {
  const { customer } = invoice;
  return {
    id: invoice.id,
    customerId: typeof customer === "string" ? customer : (customer?.id ?? null),
    number: invoice.number ?? null,
    created: invoice.created,
    amountDue: invoice.amount_due,
    currency: invoice.currency,
    status: invoice.status ?? null,
    pdfUrl: invoice.invoice_pdf ?? null,
    hostedUrl: invoice.hosted_invoice_url ?? null,
  };
}
