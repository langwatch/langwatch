// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import {
  StripePaymentsChannel,
  type BillingPaymentCheckoutRequest,
  type BillingPaymentStanding,
} from "../stripe-payments.channel.ts";

const UNTOUCHED: BillingPaymentStanding = { refunded: false, disputeStatuses: [] };

/** Stripe's one-off checkouts where no provider is composed: keeps every session asked for. */
export class MemoryStripePaymentsChannel extends StripePaymentsChannel {
  readonly checkoutSessions: {
    request: BillingPaymentCheckoutRequest;
    id: string;
    url: string;
  }[] = [];
  private refusal: Error | undefined;
  private standingRefusal: Error | undefined;
  private readonly standings = new Map<string, BillingPaymentStanding>();

  private constructor() {
    super();
  }

  static create(): MemoryStripePaymentsChannel {
    return new MemoryStripePaymentsChannel();
  }

  /** The next checkout throws `error`, as the provider refusing it would. */
  refuse({ error }: { error: Error }): void {
    this.refusal = error;
  }

  async createPaymentCheckoutSession(
    request: BillingPaymentCheckoutRequest,
  ): Promise<{ checkoutSessionId: string; url: string | null }> {
    const refusal = this.refusal;
    if (refusal) {
      this.refusal = void 0;
      throw refusal;
    }
    const id = `cs_memory_payment_${this.checkoutSessions.length + 1}`;
    const url = `https://checkout.memory.test/${id}`;
    this.checkoutSessions.push({ request, id, url });
    return { checkoutSessionId: id, url };
  }

  /** The payment reads `standing` from now on; any other payment reads untouched. */
  standing({
    paymentIntentId,
    standing,
  }: {
    paymentIntentId: string;
    standing: BillingPaymentStanding;
  }): void {
    this.standings.set(paymentIntentId, standing);
  }

  /** Every standing read throws `error`, as Stripe being unreachable would. */
  refuseStanding({ error }: { error: Error }): void {
    this.standingRefusal = error;
  }

  async getPaymentStanding({
    paymentIntentId,
  }: {
    paymentIntentId: string;
  }): Promise<BillingPaymentStanding> {
    if (this.standingRefusal) throw this.standingRefusal;
    return this.standings.get(paymentIntentId) ?? UNTOUCHED;
  }
}
