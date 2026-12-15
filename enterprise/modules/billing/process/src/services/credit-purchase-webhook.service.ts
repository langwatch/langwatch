// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import type { HandleEventResult } from "@langwatch/enterprise-billing-contract";
import { createLogger } from "@langwatch/observability";
import { type Instant, nowInstant } from "@langwatch/time";
import type Stripe from "stripe";

import type { StripePaymentsChannel } from "../channels/stripe-payments.channel.ts";
import type {
  CreditPurchaseRecord,
  CreditPurchaseRepository,
} from "../repositories/credit-purchase.repository.ts";
import { autoTopUpInvoiceOf } from "../rules/credit-auto-top-up.rules.ts";
import {
  CREDIT_CHECKOUT_PURPOSE,
  creditAlertAmountOf,
  type CreditCheckoutMetadata,
  creditCheckoutOf,
  creditExpiryOf,
} from "../rules/credit-checkout.rules.ts";
import {
  creditStandingOf,
  disputeStopsCredit,
  disputeWasWon,
} from "../rules/credit-dispute.rules.ts";
import type { BillingLifecycleAnnouncerService } from "./billing-lifecycle-announcer.service.ts";
import type { CreditsPaymentAlert, NotificationService } from "./billing-usage-notice.service.ts";
import type { AutoTopUpRecordInput, CreditAutoTopUpService } from "./credit-auto-top-up.service.ts";
import type { CreditPaymentFailedNoticeService } from "./credit-payment-failed-notice.service.ts";

const logger = createLogger("langwatch:billing:creditPurchaseWebhook");

/** Whether an event was a credits purchase's, and the answer for Stripe when it was. */
export type CreditWebhookRouting =
  | Readonly<{ outcome: "handled"; result: HandleEventResult }>
  | Readonly<{ outcome: "not_credits" }>;

type CreditPurchaseWebhookOptions = Readonly<{
  purchases: Pick<
    CreditPurchaseRepository,
    "recordPaid" | "markDisputed" | "markKept" | "markRefunded" | "findByPaymentIntent"
  >;
  /** Stripe's word on the payment when it is recorded: a refund or chargeback may come first. */
  payments: Pick<StripePaymentsChannel, "getPaymentStanding">;
  /** Tells ops in Slack; absent where none is composed. A failed post never fails the webhook. */
  alerts?: Pick<NotificationService, "sendSlackCreditsPayment">;
  /** Emails the buyer when a bank payment fails after checkout; absent, nobody is emailed. */
  failedPayments?: Pick<CreditPaymentFailedNoticeService, "noticeFailed">;
  /** Records the paid purchase's fact for nurturing; absent where none is composed. */
  announcer?: Pick<BillingLifecycleAnnouncerService, "creditsPurchased">;
  /** Our clock: a purchase starts when we record it, never at Stripe's event time. */
  now?: () => Instant;
  /** Auto top-up (ADR-253), bound once composed; absent, no agreement or top-up is handled. */
  autoTopUp?: () =>
    | Pick<CreditAutoTopUpService, "agreementPaid" | "topUpInvoicePaid" | "purchaseReversed">
    | undefined;
}>;

/** The fields a purchase is recorded from, whether a checkout or a top-up invoice paid it. */
type PaidPurchase = Readonly<{
  eventId: string;
  organizationId: string;
  amountUsdCents: number;
  chargedAmountMinor: number;
  chargedCurrency: CreditCheckoutMetadata["chargedCurrency"];
  /** The checkout session, or a top-up's invoice: one purchase per key. */
  key: string;
  paymentIntentId: string | null;
  invoiceId: string | null;
  purchasedByUserId: string | null;
}>;

/** Every invoice event of an auto top-up is ours: its charge is driven by billing, not by these. */
const TOP_UP_INVOICE_EVENTS: ReadonlySet<string> = new Set([
  "invoice.created",
  "invoice.finalized",
  "invoice.payment_failed",
  "invoice.payment_action_required",
  "invoice.payment_succeeded",
  "invoice.voided",
  "invoice.updated",
  "invoice.deleted",
]);

const HANDLED: CreditWebhookRouting = { outcome: "handled", result: { status: "ok" } };

const STAMP_ALERTS = {
  markDisputed: "dispute_opened",
  markKept: "dispute_won",
  markRefunded: "refunded",
} as const satisfies Record<string, CreditsPaymentAlert["event"]>;

/**
 * The Stripe events of a prepaid credits purchase (ADR-250): a paid one-off checkout is
 * recorded once, keyed by its session; a chargeback stops the purchase paying (an inquiry does
 * not), a won dispute restores it from then on, and a refund stops it for good. Every stamp is
 * our own clock.
 */
export class CreditPurchaseWebhookService {
  private readonly now: () => Instant;

  private constructor(private readonly options: CreditPurchaseWebhookOptions) {
    this.now = options.now ?? nowInstant;
  }

  static create(options: CreditPurchaseWebhookOptions): CreditPurchaseWebhookService {
    return new CreditPurchaseWebhookService(options);
  }

  async route(event: Stripe.Event): Promise<CreditWebhookRouting> {
    switch (event.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded":
        return this.checkoutPaid({ eventId: event.id, session: event.data.object });
      case "checkout.session.async_payment_failed":
        return this.checkoutFailed({ eventId: event.id, session: event.data.object });
      case "payment_intent.payment_failed":
        return this.paymentFailed({ eventId: event.id, intent: event.data.object });
      case "charge.dispute.created":
      case "charge.dispute.updated":
      case "charge.dispute.funds_withdrawn": {
        const dispute = event.data.object;
        // An inquiry stops nothing until it turns into a chargeback (decision 11).
        if (!disputeStopsCredit(dispute.status)) return HANDLED;
        const stamped = await this.stamp({ event, mark: "markDisputed", paymentIntent: dispute });
        await this.alertEach({
          purchases: stamped,
          event: "dispute_opened",
          reason: dispute.reason,
        });
        await this.options
          .autoTopUp?.()
          ?.purchaseReversed({ purchases: stamped, reason: "disputed" });
        return HANDLED;
      }
      case "charge.dispute.closed":
        return this.disputeClosed({ event, dispute: event.data.object });
      case "invoice.paid":
        return this.topUpInvoicePaid({ eventId: event.id, invoice: event.data.object });
      case "charge.refunded": {
        const stamped = await this.stamp({
          event,
          mark: "markRefunded",
          paymentIntent: event.data.object,
        });
        await this.alertEach({ purchases: stamped, event: "refunded" });
        await this.options
          .autoTopUp?.()
          ?.purchaseReversed({ purchases: stamped, reason: "refunded" });
        return HANDLED;
      }
      default:
        if (TOP_UP_INVOICE_EVENTS.has(event.type)) {
          const invoice = event.data.object as Stripe.Invoice;
          return isTopUpInvoice(invoice) ? HANDLED : { outcome: "not_credits" };
        }
        return { outcome: "not_credits" };
    }
  }

  /** A paid auto top-up, from its own charge: the same recording as a paid checkout. */
  async recordAutoTopUp(input: AutoTopUpRecordInput): Promise<void> {
    await this.recordPurchase({
      eventId: input.eventId,
      organizationId: input.organizationId,
      amountUsdCents: input.amountUsdCents,
      chargedAmountMinor: input.chargedAmountMinor,
      chargedCurrency: input.chargedCurrency,
      key: input.stripeInvoiceId,
      paymentIntentId: input.stripePaymentIntentId,
      invoiceId: input.stripeInvoiceId,
      purchasedByUserId: null,
    });
  }

  private async topUpInvoicePaid({
    eventId,
    invoice,
  }: {
    eventId: string;
    invoice: Stripe.Invoice;
  }): Promise<CreditWebhookRouting> {
    const autoTopUp = this.options.autoTopUp?.();
    if (!autoTopUp || !isTopUpInvoice(invoice)) return { outcome: "not_credits" };
    const intent = (invoice as { payment_intent?: string | { id: string } | null }).payment_intent;
    await autoTopUp.topUpInvoicePaid({
      eventId,
      invoiceId: invoice.id,
      paymentIntentId: typeof intent === "string" ? intent : (intent?.id ?? null),
      metadata: invoice.metadata,
    });
    return HANDLED;
  }

  private async checkoutPaid({
    eventId,
    session,
  }: {
    eventId: string;
    session: Stripe.Checkout.Session;
  }): Promise<CreditWebhookRouting> {
    if (session.mode !== "payment") return { outcome: "not_credits" };
    const reading = creditCheckoutOf(session.metadata);
    if (reading.kind === "other") {
      if (session.metadata?.purpose !== CREDIT_CHECKOUT_PURPOSE) return { outcome: "not_credits" };
      logger.error({ eventId, sessionId: session.id }, "Credits checkout metadata is unreadable");
      return HANDLED;
    }
    const { checkout } = reading;
    // A delayed payment method completes unpaid; its async_payment_succeeded records it.
    if (session.payment_status !== "paid") {
      logger.info({ eventId, sessionId: session.id }, "Credits checkout completed unpaid");
      return HANDLED;
    }
    const paidAsAsked =
      session.currency === checkout.chargedCurrency.toLowerCase() &&
      session.amount_subtotal === checkout.chargedAmountMinor;
    if (!paidAsAsked) return this.paidOtherAmount({ eventId, session, checkout });
    return this.record({ eventId, session, checkout });
  }

  /** Stripe took another amount or currency than the checkout asked: no credit, ops told. */
  private async paidOtherAmount({
    eventId,
    session,
    checkout,
  }: {
    eventId: string;
    session: Stripe.Checkout.Session;
    checkout: CreditCheckoutMetadata;
  }): Promise<CreditWebhookRouting> {
    logger.error(
      {
        eventId,
        sessionId: session.id,
        organizationId: checkout.organizationId,
        currency: session.currency,
        amountSubtotal: session.amount_subtotal,
        chargedAmountMinor: checkout.chargedAmountMinor,
      },
      "Credits checkout was paid a different amount than it asked; no credit recorded",
    );
    await this.alert({
      event: "amount_mismatch",
      organizationId: checkout.organizationId,
      amount: `${creditAlertAmountOf(checkout)}; Stripe took ${session.amount_subtotal ?? "?"} ${session.currency ?? "?"} (minor units)`,
      stripeId:
        (typeof session.payment_intent === "string"
          ? session.payment_intent
          : (session.payment_intent?.id ?? null)) ?? session.id,
    });
    return HANDLED;
  }

  /** Records the paid purchase once, after reading the payment's standing at Stripe. */
  private async record({
    eventId,
    session,
    checkout,
  }: {
    eventId: string;
    session: Stripe.Checkout.Session;
    checkout: CreditCheckoutMetadata;
  }): Promise<CreditWebhookRouting> {
    const { payment_intent: intent, invoice, customer } = session;
    const paymentIntentId = typeof intent === "string" ? intent : (intent?.id ?? null);
    await this.recordPurchase({
      eventId,
      organizationId: checkout.organizationId,
      amountUsdCents: checkout.amountUsdCents,
      chargedAmountMinor: checkout.chargedAmountMinor,
      chargedCurrency: checkout.chargedCurrency,
      key: session.id,
      paymentIntentId,
      invoiceId: typeof invoice === "string" ? invoice : (invoice?.id ?? null),
      purchasedByUserId: checkout.purchasedByUserId ?? null,
    });
    // Ticked auto top-up: the agreement, once, after the purchase it came with (ADR-253).
    await this.options.autoTopUp?.()?.agreementPaid({
      checkout,
      checkoutSessionId: session.id,
      paymentIntentId,
      customerId: typeof customer === "string" ? customer : (customer?.id ?? null),
    });
    return HANDLED;
  }

  /** Records a paid purchase once, after reading the payment's standing at Stripe. */
  private async recordPurchase({
    eventId,
    organizationId,
    amountUsdCents,
    chargedAmountMinor,
    chargedCurrency,
    key,
    paymentIntentId,
    invoiceId,
    purchasedByUserId,
  }: PaidPurchase): Promise<void> {
    // Read before recording: a refund or chargeback Stripe already reports is never spendable.
    const standing = paymentIntentId
      ? await this.options.payments.getPaymentStanding({ paymentIntentId })
      : null;
    const purchasedAt = this.now();
    // Written with the row; one landing during the write is stamped by the read after it.
    const initial = standing ? { standing: creditStandingOf({ standing, at: purchasedAt }) } : {};
    const { purchase, recorded } = await this.options.purchases.recordPaid({
      ...initial,
      organizationId,
      amountUsdCents,
      chargedAmountMinor,
      chargedCurrency,
      stripeCheckoutSessionId: key,
      stripePaymentIntentId: paymentIntentId,
      stripeInvoiceId: invoiceId,
      purchasedByUserId,
      purchasedAt,
      expiresAt: creditExpiryOf({ purchasedAt }),
    });
    logger.info(
      { eventId, organizationId: purchase.organizationId, purchaseId: purchase.id, recorded },
      recorded ? "Credits purchase recorded" : "Credits purchase already recorded",
    );
    if (recorded) {
      await this.alert({
        event: "purchase_recorded",
        organizationId: purchase.organizationId,
        amount: creditAlertAmountOf(purchase),
        stripeId: purchase.stripePaymentIntentId ?? key,
      });
      await this.alertStanding({ eventId, purchase });
    }
    // A new row reads again: a reversal that found no row meanwhile is here. A replay's row
    // existed before its one read, so anything after that read finds the row itself.
    if (purchase.stripePaymentIntentId) {
      await this.stampStanding({
        eventId,
        stripePaymentIntentId: purchase.stripePaymentIntentId,
        standing:
          recorded || !standing
            ? await this.options.payments.getPaymentStanding({
                paymentIntentId: purchase.stripePaymentIntentId,
              })
            : standing,
      });
    }
    // Restated on a replay from the stored row, so a fact lost before is sent again, as one.
    await this.options.announcer?.creditsPurchased({
      organizationId: purchase.organizationId,
      purchaseId: purchase.id,
      purchasedAt: purchase.purchasedAt,
      amountUsdCents: purchase.amountUsdCents,
      chargedAmountMinor: purchase.chargedAmountMinor,
      chargedCurrency: purchase.chargedCurrency,
      purchasedByUserId: purchase.purchasedByUserId,
    });
  }

  /**
   * A delayed payment that failed at the bank after checkout: no credit, ops hear of it from the
   * intent, and the buyer and billing managers get one email (ADR-250 decision 14).
   */
  private async checkoutFailed({
    eventId,
    session,
  }: {
    eventId: string;
    session: Stripe.Checkout.Session;
  }): Promise<CreditWebhookRouting> {
    if (session.mode !== "payment" || session.metadata?.purpose !== CREDIT_CHECKOUT_PURPOSE) {
      return { outcome: "not_credits" };
    }
    logger.warn({ eventId, sessionId: session.id }, "Credits delayed payment failed; no credit");
    const reading = creditCheckoutOf(session.metadata);
    if (reading.kind === "other") {
      logger.error({ eventId, sessionId: session.id }, "Credits checkout metadata is unreadable");
      return HANDLED;
    }
    await this.options.failedPayments?.noticeFailed({
      stripeCheckoutSessionId: session.id,
      checkout: reading.checkout,
      amountTotalMinor: session.amount_total ?? null,
      currency: session.currency ?? null,
    });
    return HANDLED;
  }

  /** A declined card, short funds or a delayed payment that failed: nothing to record. */
  private async paymentFailed({
    eventId,
    intent,
  }: {
    eventId: string;
    intent: Stripe.PaymentIntent;
  }): Promise<CreditWebhookRouting> {
    const reading = creditCheckoutOf(intent.metadata);
    if (reading.kind === "other") return { outcome: "not_credits" };
    const failure = intent.last_payment_error;
    const reason = failure?.decline_code ?? failure?.code ?? "unknown";
    logger.warn(
      { eventId, organizationId: reading.checkout.organizationId, reason },
      "Credits payment failed; no credit recorded",
    );
    await this.alert({
      event: "payment_failed",
      organizationId: reading.checkout.organizationId,
      amount: creditAlertAmountOf(reading.checkout),
      stripeId: intent.id,
      reason,
    });
    return HANDLED;
  }

  /** Won restores from now; lost stays stopped (stamped now if no earlier event did). */
  private async disputeClosed({
    event,
    dispute,
  }: {
    event: Stripe.Event;
    dispute: Stripe.Dispute;
  }): Promise<CreditWebhookRouting> {
    if (dispute.status === "won") {
      const kept = await this.stamp({ event, mark: "markKept", paymentIntent: dispute });
      await this.alertEach({ purchases: kept, event: "dispute_won" });
      return HANDLED;
    }
    // warning_closed was an inquiry and never stopped the credit.
    if (!disputeStopsCredit(dispute.status)) return HANDLED;
    await this.stamp({ event, mark: "markDisputed", paymentIntent: dispute });
    const intentId =
      typeof dispute.payment_intent === "string"
        ? dispute.payment_intent
        : (dispute.payment_intent?.id ?? null);
    if (intentId) {
      await this.alertEach({
        purchases: await this.options.purchases.findByPaymentIntent({
          stripePaymentIntentId: intentId,
        }),
        event: "dispute_lost",
        reason: dispute.reason,
      });
    }
    return HANDLED;
  }

  /** A purchase recorded already refunded or charged back: ops hear of each, as a stamp would say. */
  private async alertStanding({
    eventId,
    purchase,
  }: {
    eventId: string;
    purchase: CreditPurchaseRecord;
  }): Promise<void> {
    const dispute = purchase.keptAt ? ("dispute_won" as const) : ("dispute_opened" as const);
    const events = [
      ...(purchase.disputedAt ? [dispute] : []),
      ...(purchase.refundedAt ? ["refunded" as const] : []),
    ];
    for (const event of events) {
      logger.warn(
        { eventId, organizationId: purchase.organizationId },
        `Credits purchase ${purchase.id} was already ${purchase.state} at Stripe when recorded`,
      );
      await this.alertEach({ purchases: [purchase], event });
    }
  }

  /**
   * What Stripe reports once the purchase is written, stamped at our clock: a reversal that landed
   * during the write, or one after a first delivery. Each stamp is set once (ADR-250 decision 16).
   */
  private async stampStanding({
    eventId,
    stripePaymentIntentId,
    standing,
  }: {
    eventId: string;
    stripePaymentIntentId: string;
    standing: { refunded: boolean; disputeStatuses: readonly string[] };
  }): Promise<void> {
    const at = this.now();
    const marks = [
      ...(standing.disputeStatuses.some(disputeStopsCredit) ? ["markDisputed" as const] : []),
      ...(disputeWasWon(standing.disputeStatuses) ? ["markKept" as const] : []),
      ...(standing.refunded ? ["markRefunded" as const] : []),
    ];
    for (const mark of marks) {
      const stamped = await this.options.purchases[mark]({ stripePaymentIntentId, at });
      for (const purchase of stamped) {
        logger.warn(
          { eventId, organizationId: purchase.organizationId },
          `Credits purchase ${purchase.id} was already ${purchase.state} at Stripe when recorded`,
        );
      }
      await this.alertEach({ purchases: stamped, event: STAMP_ALERTS[mark] });
    }
  }

  private async alertEach({
    purchases,
    event,
    reason,
  }: {
    purchases: readonly CreditPurchaseRecord[];
    event: CreditsPaymentAlert["event"];
    reason?: string | null;
  }): Promise<void> {
    for (const purchase of purchases) {
      await this.alert({
        event,
        organizationId: purchase.organizationId,
        amount: creditAlertAmountOf(purchase),
        stripeId: purchase.stripePaymentIntentId ?? purchase.stripeCheckoutSessionId,
        ...(reason ? { reason } : {}),
      });
    }
  }

  private async alert(alert: CreditsPaymentAlert): Promise<void> {
    try {
      await this.options.alerts?.sendSlackCreditsPayment(alert);
    } catch (error) {
      logger.error({ error, organizationId: alert.organizationId }, "Credits alert not posted");
    }
  }

  private async stamp({
    event,
    mark,
    paymentIntent,
  }: {
    event: Stripe.Event;
    mark: "markDisputed" | "markKept" | "markRefunded";
    paymentIntent: Pick<Stripe.Dispute | Stripe.Charge, "payment_intent">;
  }): Promise<CreditPurchaseRecord[]> {
    const stripePaymentIntentId =
      typeof paymentIntent.payment_intent === "string"
        ? paymentIntent.payment_intent
        : (paymentIntent.payment_intent?.id ?? null);
    if (!stripePaymentIntentId) return [];
    const stamped = await this.options.purchases[mark]({ stripePaymentIntentId, at: this.now() });
    for (const purchase of stamped) {
      logger.warn(
        { eventId: event.id, eventType: event.type, organizationId: purchase.organizationId },
        `Credits purchase ${purchase.id} is now ${purchase.state}`,
      );
    }
    return stamped;
  }
}

function isTopUpInvoice(invoice: Pick<Stripe.Invoice, "metadata">): boolean {
  return autoTopUpInvoiceOf(invoice.metadata).kind !== "other";
}
