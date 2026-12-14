// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import {
  StripePaymentsChannel,
  type BillingPaymentCheckoutRequest,
} from "../stripe-payments.channel.ts";

/** Stripe's one-off checkouts where no provider is composed: keeps every session asked for. */
export class MemoryStripePaymentsChannel extends StripePaymentsChannel {
  readonly checkoutSessions: {
    request: BillingPaymentCheckoutRequest;
    id: string;
    url: string;
  }[] = [];
  private refusal: Error | undefined;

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
}
