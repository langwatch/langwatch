// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import { nowInstant } from "@langwatch/time";

import type { BillingInvoice } from "../../rules/billing-stripe-shapes.rules.ts";
import { AUTO_TOP_UP_BALANCE_OWED } from "../../rules/credit-auto-top-up.rules.ts";
import type { SeatInvoicePurpose } from "../../rules/seat-invoice.rules.ts";
import {
  StripeInvoicesChannel,
  type AutoTopUpChargeRequest,
  type AutoTopUpChargeResult,
  type BillingInvoiceDetail,
} from "../stripe-invoices.channel.ts";

/** How the next seat invoice's charge ends: paid, or left open with or without a payment page. */
type SeatChargeOutcome = Readonly<{ status: "paid" | "open"; hostedUrl: string | null }>;

type Operation = keyof StripeInvoicesChannel;

/**
 * Stripe's invoices where no provider is composed: keeps what a test seeds and
 * every listing asked for, and answers a customer's newest first, as Stripe does.
 */
export class MemoryStripeInvoicesChannel extends StripeInvoicesChannel {
  readonly listings: { customerId: string; limit: number }[] = [];
  private readonly held: BillingInvoiceDetail[] = [];
  private readonly refusals = new Map<Operation, Error>();

  private constructor() {
    super();
  }

  static create(): MemoryStripeInvoicesChannel {
    return new MemoryStripeInvoicesChannel();
  }

  /** Puts an invoice at the provider, under the customer it names. */
  seed({
    invoice,
    card = null,
    seatPurchase = null,
  }: {
    invoice: BillingInvoice;
    card?: BillingInvoiceDetail["card"];
    seatPurchase?: SeatInvoicePurpose | null;
  }): void {
    this.held.push({ ...invoice, card, seatPurchase });
  }

  /** The seat invoices billed, in order. */
  readonly seatCharges: { customerId: string; purpose: SeatInvoicePurpose; amountCents: number }[] =
    [];
  private nextSeatCharge: SeatChargeOutcome = { status: "paid", hostedUrl: null };

  /** Makes the next seat invoice end as `outcome`, as a declined or 3-D Secure card would. */
  chargeNextSeatInvoice(outcome: SeatChargeOutcome): void {
    this.nextSeatCharge = outcome;
  }

  /** Moves a seeded invoice to `status`, as a payment or staff action at the provider would. */
  settle({ invoiceId, status }: { invoiceId: string; status: BillingInvoice["status"] }): void {
    const index = this.held.findIndex((each) => each.id === invoiceId);
    const invoice = this.held[index];
    if (!invoice) throw new Error(`No such invoice: ${invoiceId}`);
    this.held[index] = { ...invoice, status };
  }

  /** Makes `operation` throw `error` from now on, as a failing provider would. */
  refuse({ operation, error }: { operation: Operation; error: Error }): void {
    this.refusals.set(operation, error);
  }

  /** Lets `operation` answer again, as a provider back up would. */
  allow({ operation }: { operation: Operation }): void {
    this.refusals.delete(operation);
  }

  async listInvoices({
    customerId,
    limit,
  }: {
    customerId: string;
    limit: number;
  }): Promise<BillingInvoice[]> {
    const refusal = this.refusals.get("listInvoices");
    if (refusal) throw refusal;
    this.listings.push({ customerId, limit });
    return this.held
      .filter((invoice) => invoice.customerId === customerId)
      .toSorted((a, b) => b.created - a.created)
      .slice(0, limit)
      .map(({ card: _card, seatPurchase: _seatPurchase, ...invoice }) => invoice);
  }

  async getInvoice({ invoiceId }: { invoiceId: string }): Promise<BillingInvoiceDetail> {
    const refusal = this.refusals.get("getInvoice");
    if (refusal) throw refusal;
    const invoice = this.held.find((each) => each.id === invoiceId);
    if (!invoice) throw new Error(`No such invoice: ${invoiceId}`);
    return invoice;
  }

  async chargeSeatInvoice({
    customerId,
    purpose,
    amountCents,
    currency,
  }: {
    customerId: string;
    purpose: SeatInvoicePurpose;
    amountCents: number;
    currency: string;
    description: string;
  }): Promise<BillingInvoiceDetail> {
    const refusal = this.refusals.get("chargeSeatInvoice");
    if (refusal) throw refusal;
    this.seatCharges.push({ customerId, purpose, amountCents });
    const { status, hostedUrl } = this.nextSeatCharge;
    this.nextSeatCharge = { status: "paid", hostedUrl: null };
    const invoice: BillingInvoiceDetail = {
      id: `in_seat_${this.seatCharges.length}`,
      customerId,
      number: null,
      created: Math.floor(nowInstant().epochMilliseconds / 1000),
      amountDue: amountCents,
      currency,
      status,
      pdfUrl: null,
      hostedUrl,
      card: null,
      seatPurchase: purpose,
    };
    this.held.push(invoice);
    return invoice;
  }

  async findOpenSeatInvoices({
    customerId,
    subscriptionId,
  }: {
    customerId: string;
    subscriptionId: string;
  }): Promise<BillingInvoiceDetail[]> {
    return this.held
      .filter(
        (invoice) =>
          invoice.customerId === customerId &&
          invoice.status === "open" &&
          invoice.seatPurchase?.subscriptionId === subscriptionId,
      )
      .toSorted((a, b) => b.created - a.created);
  }

  async findAllOpenSeatInvoices(): Promise<BillingInvoiceDetail[]> {
    const refusal = this.refusals.get("findAllOpenSeatInvoices");
    if (refusal) throw refusal;
    return this.held.filter(
      (invoice) => invoice.status === "open" && invoice.seatPurchase !== null,
    );
  }

  /** The invoices voided, in order. */
  readonly voided: string[] = [];

  async voidInvoice({ invoiceId }: { invoiceId: string }): Promise<void> {
    const refusal = this.refusals.get("voidInvoice");
    if (refusal) throw refusal;
    this.voided.push(invoiceId);
    const index = this.held.findIndex((each) => each.id === invoiceId);
    const invoice = this.held[index];
    if (invoice) this.held[index] = { ...invoice, status: "void" };
  }

  /** Every auto top-up charge asked for, replays included, in order. */
  readonly autoTopUpCharges: AutoTopUpChargeRequest[] = [];
  /** The drafts thrown away, in order. */
  readonly deletedDrafts: string[] = [];
  /** Tax added on top of each charge, as a share of its amount: 21% by default, as NL. */
  taxRate = 0.21;
  private nextAutoTopUp: AutoTopUpChargeResult["outcome"] | "no_answer" = "paid";
  private readonly autoTopUpAnswers = new Map<string, AutoTopUpChargeResult>();

  /** The next new auto top-up ends as `outcome`; `no_answer` throws, as a lost connection would. */
  chargeNextAutoTopUp(outcome: AutoTopUpChargeResult["outcome"] | "no_answer"): void {
    this.nextAutoTopUp = outcome;
  }

  /** The charges Stripe answered, by idempotency key: a replay answers the first. */
  async chargeAutoTopUp(request: AutoTopUpChargeRequest): Promise<AutoTopUpChargeResult> {
    this.autoTopUpCharges.push(request);
    const replay = this.autoTopUpAnswers.get(request.idempotencyKey);
    if (replay) return replay;
    const outcome = this.nextAutoTopUp;
    this.nextAutoTopUp = "paid";
    if (outcome === "no_answer") throw new Error("Stripe gave no answer");
    const invoiceId = `in_memory_topup_${this.autoTopUpAnswers.size + 1}`;
    const taxMinor =
      outcome === "not_taxable" ? null : Math.round(request.amountMinor * this.taxRate);
    const cardTried = outcome !== "not_taxable" && outcome !== "not_chargeable";
    const answer: AutoTopUpChargeResult = {
      outcome,
      invoiceId,
      paymentIntentId: cardTried ? `pi_memory_topup_${this.autoTopUpAnswers.size + 1}` : null,
      confirmUrl: `https://invoice.memory.test/${invoiceId}`,
      failureCode: FAILURE_CODES[outcome],
      taxMinor,
      totalMinor: request.amountMinor + (taxMinor ?? 0),
    };
    this.autoTopUpAnswers.set(request.idempotencyKey, answer);
    return answer;
  }

  async deleteDraftInvoice({ invoiceId }: { invoiceId: string }): Promise<void> {
    this.deletedDrafts.push(invoiceId);
  }

  async findPaymentIntentOf({ invoiceId }: { invoiceId: string }): Promise<string[]> {
    const answer = [...this.autoTopUpAnswers.values()].find((each) => each.invoiceId === invoiceId);
    return answer?.paymentIntentId ? [answer.paymentIntentId] : [];
  }
}

const FAILURE_CODES: Record<AutoTopUpChargeResult["outcome"], string | null> = {
  paid: null,
  needs_confirmation: "authentication_required",
  declined: "insufficient_funds",
  not_taxable: "customer_tax_location_invalid",
  not_chargeable: AUTO_TOP_UP_BALANCE_OWED,
};
