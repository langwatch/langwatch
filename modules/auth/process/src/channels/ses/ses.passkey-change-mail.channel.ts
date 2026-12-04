import { sendPasskeyChangeEmail, type MailSender } from "@langwatch/mail";

import {
  type PasskeyChangeNotice,
  PasskeyChangeMailChannel,
} from "../passkey-change-mail.channel.ts";

/** The passkey-change notice over the process's mail member; mail off skips it. */
export class SesPasskeyChangeMailChannel extends PasskeyChangeMailChannel {
  static create(input: { mailer: MailSender }): SesPasskeyChangeMailChannel {
    return new SesPasskeyChangeMailChannel(input.mailer);
  }

  private constructor(private readonly mailer: MailSender) {
    super();
  }

  sendPasskeyChange(notice: PasskeyChangeNotice): Promise<void> {
    return sendPasskeyChangeEmail({ ...notice, mailer: this.mailer });
  }
}
