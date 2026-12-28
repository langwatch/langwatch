// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import type Stripe from "stripe";

import {
  StripePaymentsChannel,
  type BillingPaymentCheckoutRequest,
  type BillingPaymentStanding,
  type BillingSavedCard,
} from "../stripe-payments.channel.ts";

/**
 * Stripe's one-off checkout over billing's one client: taxed and addressed as the seat checkout
 * is, tax added on top of the price, and an invoice created so the buyer gets a VAT receipt.
 */
export class HttpStripePaymentsChannel extends StripePaymentsChannel {
  private constructor(private readonly stripe: Stripe) {
    super();
  }

  static create(input: { stripe: Stripe }): HttpStripePaymentsChannel {
    return new HttpStripePaymentsChannel(input.stripe);
  }

  async createPaymentCheckoutSession(
    request: BillingPaymentCheckoutRequest,
  ): Promise<{ checkoutSessionId: string; url: string | null }> {
    const metadata = { ...request.metadata };
    const autoTopUp = request.saveCardForAutoTopUp;
    const session = await this.stripe.checkout.sessions.create({
      mode: "payment",
      currency: request.currency,
      // The SDK's types predate adaptive pricing; the API takes it.
      ...({ adaptive_pricing: { enabled: false } } as Record<string, unknown>),
      customer: request.customerId,
      customer_update: { address: "auto", name: "auto" },
      automatic_tax: { enabled: true },
      billing_address_collection: "required",
      tax_id_collection: { enabled: true },
      line_items: [
        {
          quantity: 1,
          price_data: {
            currency: request.currency,
            unit_amount: request.line.unitAmountMinor,
            tax_behavior: "exclusive",
            product_data: { name: request.line.name },
          },
        },
      ],
      invoice_creation: { enabled: true, invoice_data: { metadata } },
      payment_intent_data: {
        metadata,
        ...(autoTopUp ? { setup_future_usage: "off_session" as const } : {}),
      },
      // Cards only: SEPA settles in days and can be reversed for weeks (ADR-253 decision 2).
      ...(autoTopUp
        ? {
            payment_method_types: ["card" as const],
            custom_text: { submit: { message: autoTopUp.termsText } },
          }
        : {}),
      metadata,
      success_url: request.successUrl,
      cancel_url: request.cancelUrl,
      client_reference_id: request.clientReferenceId,
      allow_promotion_codes: false,
    });
    return { checkoutSessionId: session.id, url: session.url };
  }

  async findSavedCards({
    paymentIntentId,
  }: {
    paymentIntentId: string;
  }): Promise<BillingSavedCard[]> {
    const intent = await this.stripe.paymentIntents.retrieve(paymentIntentId, {
      expand: ["payment_method"],
    });
    const method = intent.payment_method;
    if (!method || typeof method === "string" || !method.card || !method.customer) return [];
    return [{ paymentMethodId: method.id, brand: method.card.brand, last4: method.card.last4 }];
  }

  async detachCard({ paymentMethodId }: { paymentMethodId: string }): Promise<void> {
    try {
      await this.stripe.paymentMethods.detach(paymentMethodId);
    } catch (error) {
      // Stripe refuses a second detach; the card is off the customer either way.
      const message = error instanceof Error ? error.message : "";
      if (!message.includes("not attached to a customer")) throw error;
    }
  }

  async getPaymentStanding({
    paymentIntentId,
  }: {
    paymentIntentId: string;
  }): Promise<BillingPaymentStanding> {
    const intent = await this.stripe.paymentIntents.retrieve(paymentIntentId);
    const latest = intent.latest_charge;
    const chargeId = typeof latest === "string" ? latest : latest?.id;
    const charge = chargeId ? await this.stripe.charges.retrieve(chargeId) : null;
    const disputes = await this.stripe.disputes.list({
      payment_intent: paymentIntentId,
      limit: 100,
    });
    return {
      refunded: (charge?.amount_refunded ?? 0) > 0,
      disputes: disputes.data.map(({ id, status }) => ({ id, status })),
    };
  }
}
