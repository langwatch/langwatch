import { sendCliSignInNoticeEmail, type MailSender } from "@langwatch/mail";

import {
  type CliSignInNoticeMail,
  CliSignInNoticeMailChannel,
} from "../cli-sign-in-notice-mail.channel.ts";

/** The device sign-in notice over the process's mail member; mail off skips it. */
export class SesCliSignInNoticeMailChannel extends CliSignInNoticeMailChannel {
  static create(input: { mailer: MailSender }): SesCliSignInNoticeMailChannel {
    return new SesCliSignInNoticeMailChannel(input.mailer);
  }

  private constructor(private readonly mailer: MailSender) {
    super();
  }

  sendNotice(notice: CliSignInNoticeMail): Promise<void> {
    return sendCliSignInNoticeEmail({
      ...notice,
      reaches: [...notice.reaches],
      mailer: this.mailer,
    });
  }
}
