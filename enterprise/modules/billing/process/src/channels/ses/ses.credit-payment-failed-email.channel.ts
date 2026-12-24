// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { sendCreditPaymentFailedEmail, type MailSender } from "@langwatch/mail";

import {
  CreditPaymentFailedEmailChannel,
  type CreditPaymentFailedEmail,
} from "../credit-payment-failed-email.channel.ts";

/** The failed credits payment mail over notification's sender. */
export class SesCreditPaymentFailedEmailChannel extends CreditPaymentFailedEmailChannel {
  static create(mailer: MailSender): SesCreditPaymentFailedEmailChannel {
    return new SesCreditPaymentFailedEmailChannel(mailer);
  }

  private constructor(private readonly mailer: MailSender) {
    super();
  }

  send({ to, email }: { to: string; email: CreditPaymentFailedEmail }): Promise<void> {
    return sendCreditPaymentFailedEmail({ mailer: this.mailer, to, ...email });
  }
}
