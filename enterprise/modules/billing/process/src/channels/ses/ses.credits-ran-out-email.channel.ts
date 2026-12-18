// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { sendCreditsRanOutEmail, type MailSender } from "@langwatch/mail";

import {
  CreditsRanOutEmailChannel,
  type CreditsRanOutEmail,
} from "../credits-ran-out-email.channel.ts";

/** The credits ran out mail over notification's sender. */
export class SesCreditsRanOutEmailChannel extends CreditsRanOutEmailChannel {
  static create(mailer: MailSender): SesCreditsRanOutEmailChannel {
    return new SesCreditsRanOutEmailChannel(mailer);
  }

  private constructor(private readonly mailer: MailSender) {
    super();
  }

  send({ to, email }: { to: string; email: CreditsRanOutEmail }): Promise<void> {
    return sendCreditsRanOutEmail({ mailer: this.mailer, to, ...email });
  }
}
