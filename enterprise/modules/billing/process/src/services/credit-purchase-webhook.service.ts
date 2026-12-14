// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import type { HandleEventResult } from "@langwatch/enterprise-billing-contract";
import { createLogger } from "@langwatch/observability";
import { type Instant, nowInstant } from "@langwatch/time";
import type Stripe from "stripe";

import type { CreditPurchaseRepository } from "../repositories/credit-purchase.repository.ts";
import {
  CREDIT_CHECKOUT_PURPOSE,
  creditCheckoutOf,
  creditExpiryOf,
} from "../rules/credit-checkout.rules.ts";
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
  /** Records the paid purchase's fact for nurturing; absent where none is composed. */
  announcer?: Pick<BillingLifecycleAnnouncerService, "creditsPurchased">;
  /** Our clock: a purchase starts when we record it, never at Stripe's event time. */
  now?: () => Instant;
}>;

const HANDLED: CreditWebhookRouting = { outcome: "handled", result: { status: "ok" } };

/**
 * The Stripe events of a prepaid credits purchase (ADR-250): a paid one-off checkout is
 * recorded once, keyed by its session; a dispute stops the purchase paying, a won dispute
 * restores it from then on, and a refund stops it for good. Every stamp is our own clock.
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
        return this.stamp({ event, mark: "markDisputed", paymentIntent: event.data.object });
      case "charge.dispute.closed":
        // A lost dispute keeps the purchase stopped; only a win restores it.
        if (event.data.object.status !== "won") return HANDLED;
        return this.stamp({ event, mark: "markKept", paymentIntent: event.data.object });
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
