// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import {
  sendCreditsAutoTopUpEmail,
  type CreditsAutoTopUpEmailProps,
  type MailSender,
} from "@langwatch/mail";

import { CreditsAutoTopUpEmailChannel } from "../credits-auto-top-up-email.channel.ts";

/** The auto top-up mail over notification's sender. */
export class SesCreditsAutoTopUpEmailChannel extends CreditsAutoTopUpEmailChannel {
  static create(mailer: MailSender): SesCreditsAutoTopUpEmailChannel {
    return new SesCreditsAutoTopUpEmailChannel(mailer);
  }

  private constructor(private readonly mailer: MailSender) {
    super();
  }

  send({ to, email }: { to: string; email: CreditsAutoTopUpEmailProps }): Promise<void> {
    return sendCreditsAutoTopUpEmail({ mailer: this.mailer, to, ...email });
  }
}
