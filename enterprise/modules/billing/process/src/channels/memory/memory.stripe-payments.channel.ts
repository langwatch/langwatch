// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import {
  StripePaymentsChannel,
  type BillingPaymentCheckoutRequest,
  type BillingPaymentStanding,
  type BillingSavedCard,
} from "../stripe-payments.channel.ts";

const UNTOUCHED: BillingPaymentStanding = { refunded: false, disputeStatuses: [] };

/** Stripe's one-off checkouts where no provider is composed: keeps every session asked for. */
export class MemoryStripePaymentsChannel extends StripePaymentsChannel {
  readonly checkoutSessions: {
    request: BillingPaymentCheckoutRequest;
    id: string;
    url: string;
  }[] = [];
  /** Every payment whose standing was read, in order, once per read. */
  readonly standingReads: string[] = [];
  private refusal: Error | undefined;
  private standingRefusal: Error | undefined;
  private readonly standings = new Map<string, BillingPaymentStanding>();
  private readonly afterRead = new Map<
    string,
    { standing: BillingPaymentStanding; land: () => Promise<unknown> }
  >();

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

  /**
   * The payment's next read answers what it reads now; then it reads `standing` and `land` runs
   * before that answer returns, as a refund or dispute Stripe makes just after our read would.
   */
  changeAfterNextRead({
    paymentIntentId,
    standing,
    land,
  }: {
    paymentIntentId: string;
    standing: BillingPaymentStanding;
    land: () => Promise<unknown>;
  }): void {
    this.afterRead.set(paymentIntentId, { standing, land });
  }

  async getPaymentStanding({
    paymentIntentId,
  }: {
    paymentIntentId: string;
  }): Promise<BillingPaymentStanding> {
    this.standingReads.push(paymentIntentId);
    if (this.standingRefusal) throw this.standingRefusal;
    const read = this.standings.get(paymentIntentId) ?? UNTOUCHED;
    const change = this.afterRead.get(paymentIntentId);
    if (change) {
      this.afterRead.delete(paymentIntentId);
      this.standings.set(paymentIntentId, change.standing);
      await change.land();
    }
    return read;
  }

  private readonly savedCards = new Map<string, BillingSavedCard>();
  /** The cards detached, in order, repeats included. */
  readonly detachedCards: string[] = [];

  /** The payment saved `card` for off-session use, as a checkout with auto top-up ticked does. */
  saveCard({ paymentIntentId, card }: { paymentIntentId: string; card: BillingSavedCard }): void {
    this.savedCards.set(paymentIntentId, card);
  }

  async findSavedCards({
    paymentIntentId,
  }: {
    paymentIntentId: string;
  }): Promise<BillingSavedCard[]> {
    const card = this.savedCards.get(paymentIntentId);
    return card ? [card] : [];
  }

  async detachCard({ paymentMethodId }: { paymentMethodId: string }): Promise<void> {
    this.detachedCards.push(paymentMethodId);
  }
}
