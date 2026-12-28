// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import {
  CreditPaymentFailedEmailChannel,
  type CreditPaymentFailedEmail,
} from "../credit-payment-failed-email.channel.ts";

/** Records each failed credits payment email instead of sending it; a test may refuse one address. */
export class MemoryCreditPaymentFailedEmailChannel extends CreditPaymentFailedEmailChannel {
  readonly sent: { to: string; email: CreditPaymentFailedEmail }[] = [];
  readonly #refused = new Set<string>();

  private constructor() {
    super();
  }

  static create(): MemoryCreditPaymentFailedEmailChannel {
    return new MemoryCreditPaymentFailedEmailChannel();
  }

  refuse(address: string): void {
    this.#refused.add(address);
  }

  async send(input: { to: string; email: CreditPaymentFailedEmail }): Promise<void> {
    if (this.#refused.has(input.to)) throw new Error(`refused ${input.to}`);
    this.sent.push(input);
  }
}
