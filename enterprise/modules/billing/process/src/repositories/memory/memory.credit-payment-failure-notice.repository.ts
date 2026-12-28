// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { CreditPaymentFailureNoticeRepository } from "../credit-payment-failure-notice.repository.ts";

/** The claims in a set keyed by checkout session, as the table's unique session id holds them. */
export class MemoryCreditPaymentFailureNoticeRepository extends CreditPaymentFailureNoticeRepository {
  readonly #claimed = new Set<string>();

  private constructor() {
    super();
  }

  static create(): MemoryCreditPaymentFailureNoticeRepository {
    return new MemoryCreditPaymentFailureNoticeRepository();
  }

  async claim({ stripeCheckoutSessionId }: { stripeCheckoutSessionId: string }): Promise<boolean> {
    if (this.#claimed.has(stripeCheckoutSessionId)) return false;
    this.#claimed.add(stripeCheckoutSessionId);
    return true;
  }
}
