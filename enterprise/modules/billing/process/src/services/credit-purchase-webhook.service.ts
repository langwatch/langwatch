// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import type { HandleEventResult } from "@langwatch/enterprise-billing-contract";
import { createLogger } from "@langwatch/observability";
import { type Instant, nowInstant } from "@langwatch/time";
import type Stripe from "stripe";

import type { StripePaymentsChannel } from "../channels/stripe-payments.channel.ts";
import type { CreditPurchaseRepository } from "../repositories/credit-purchase.repository.ts";
import {
  CREDIT_CHECKOUT_PURPOSE,
  creditCheckoutOf,
  creditExpiryOf,
} from "../rules/credit-checkout.rules.ts";
import { disputeStopsCredit } from "../rules/credit-dispute.rules.ts";
import type { BillingLifecycleAnnouncerService } from "./billing-lifecycle-announcer.service.ts";

const logger = createLogger("langwatch:billing:creditPurchaseWebhook");

/** Whether an event was a credits purchase's, and the answer for Stripe when it was. */
export type CreditWebhookRouting =
  | Readonly<{ outcome: "handled"; result: HandleEventResult }>
  | Readonly<{ outcome: "not_credits" }>;

type CreditPurchaseWebhookOptions = Readonly<{
  purchases: Pick<
    CreditPurchaseRepository,
    "recordPaid" | "markDisputed" | "markKept" | "markRefunded"
  >;
  /** Stripe's word on the payment when it is recorded: a refund or chargeback may come first. */
  payments: Pick<StripePaymentsChannel, "getPaymentStanding">;
  /** Records the paid purchase's fact for nurturing; absent where none is composed. */
  announcer?: Pick<BillingLifecycleAnnouncerService, "creditsPurchased">;
  /** Our clock: a purchase starts when we record it, never at Stripe's event time. */
  now?: () => Instant;
}>;

const HANDLED: CreditWebhookRouting = { outcome: "handled", result: { status: "ok" } };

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
      case "charge.dispute.created":
      case "charge.dispute.updated":
      case "charge.dispute.funds_withdrawn":
        // An inquiry stops nothing until it turns into a chargeback (decision 11).
        if (!disputeStopsCredit(event.data.object.status)) return HANDLED;
        return this.stamp({ event, mark: "markDisputed", paymentIntent: event.data.object });
      case "charge.dispute.closed":
        if (event.data.object.status === "won") {
          return this.stamp({ event, mark: "markKept", paymentIntent: event.data.object });
        }
        // Lost stays stopped (stamped now if no earlier event did); warning_closed stops nothing.
        if (!disputeStopsCredit(event.data.object.status)) return HANDLED;
        return this.stamp({ event, mark: "markDisputed", paymentIntent: event.data.object });
      case "charge.refunded":
        return this.stamp({ event, mark: "markRefunded", paymentIntent: event.data.object });
      default:
        return { outcome: "not_credits" };
    }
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
    if (!paidAsAsked) {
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
      return HANDLED;
    }
    const { payment_intent: intent, invoice } = session;
    const purchasedAt = this.now();
    const { purchase, recorded } = await this.options.purchases.recordPaid({
      organizationId: checkout.organizationId,
      amountUsdCents: checkout.amountUsdCents,
      chargedAmountMinor: checkout.chargedAmountMinor,
      chargedCurrency: checkout.chargedCurrency,
      stripeCheckoutSessionId: session.id,
      stripePaymentIntentId: typeof intent === "string" ? intent : (intent?.id ?? null),
      stripeInvoiceId: typeof invoice === "string" ? invoice : (invoice?.id ?? null),
      purchasedByUserId: checkout.purchasedByUserId ?? null,
      purchasedAt,
      expiresAt: creditExpiryOf({ purchasedAt }),
    });
    logger.info(
      { eventId, organizationId: purchase.organizationId, purchaseId: purchase.id, recorded },
      recorded ? "Credits purchase recorded" : "Credits purchase already recorded",
    );
    if (purchase.stripePaymentIntentId) {
      await this.stampStanding({ eventId, stripePaymentIntentId: purchase.stripePaymentIntentId });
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
    return HANDLED;
  }

  /**
   * A refund or chargeback Stripe sent before this purchase was recorded matched nothing then:
   * read the payment now and stamp it at our clock. Run on every delivery, so a failed read
   * answers an error and Stripe's retry stamps it; each stamp is set once.
   */
  private async stampStanding({
    eventId,
    stripePaymentIntentId,
  }: {
    eventId: string;
    stripePaymentIntentId: string;
  }): Promise<void> {
    const standing = await this.options.payments.getPaymentStanding({
      paymentIntentId: stripePaymentIntentId,
    });
    const at = this.now();
    const marks = [
      ...(standing.disputeStatuses.some(disputeStopsCredit) ? ["markDisputed" as const] : []),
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
  }): Promise<CreditWebhookRouting> {
    const intent = paymentIntent.payment_intent;
    const stripePaymentIntentId = typeof intent === "string" ? intent : intent?.id;
    if (!stripePaymentIntentId) return HANDLED;
    const stamped = await this.options.purchases[mark]({ stripePaymentIntentId, at: this.now() });
    for (const purchase of stamped) {
      logger.warn(
        { eventId: event.id, eventType: event.type, organizationId: purchase.organizationId },
        `Credits purchase ${purchase.id} is now ${purchase.state}`,
      );
    }
    return HANDLED;
  }
}
