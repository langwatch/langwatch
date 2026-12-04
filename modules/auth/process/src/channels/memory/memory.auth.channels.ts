import type { AuthServerConfig } from "@langwatch/auth-contract";
import type { SlackNoticeMessage } from "@langwatch/internal-slack";
import type { MailSender } from "@langwatch/mail";
import { NotificationService } from "@langwatch/notification-contract";
import type { BoundApis } from "@langwatch/process";
import type { ScopedSecrets } from "@langwatch/secrets";

import { deriveTurnstileKeys } from "../../rules/sign-up-challenge.rules.ts";
import type { AuthChannels } from "../auth.channels.ts";
import { SesCliSignInNoticeMailChannel } from "../ses/ses.cli-sign-in-notice-mail.channel.ts";
import { SesPasswordResetMailChannel } from "../ses/ses.password-reset-mail.channel.ts";
import { SesSignUpVerificationMailChannel } from "../ses/ses.sign-up-verification-mail.channel.ts";
import { turnstileSecretKey } from "../sign-up-challenge.channel.ts";
import { SignupAnnouncementChannel } from "../signup-announcement.channel.ts";
import { MemoryCliDeviceSettlementChannel } from "./memory.cli-device-settlement.channel.ts";
import { MemorySignUpChallengeChannel } from "./memory.sign-up-challenge.channel.ts";

/** In-process settlements, announcements and Turnstile answers; mail to notification. */
export class MemoryAuthChannels {
  static readonly requires = [] as const;
  static readonly binds = { notifications: NotificationService } as const;

  /** A test that builds the set by hand may leave out config and secrets: no challenge then. */
  static async create({
    config,
    secrets,
    bound,
  }: {
    config?: AuthServerConfig;
    secrets?: ScopedSecrets;
    bound: BoundApis<typeof MemoryAuthChannels.binds>;
  }): Promise<AuthChannels> {
    const mailer: MailSender = { send: (content) => bound.notifications.sendEmail(content) };
    const turnstile =
      config && secrets
        ? await secrets.into(turnstileSecretKey, (secretKey) =>
            deriveTurnstileKeys({ siteKey: config.turnstileSiteKey, secretKey }),
          )
        : null;
    return {
      cliSettlements: MemoryCliDeviceSettlementChannel.create(),
      signupAnnouncements: MemorySignupAnnouncementChannel.create(),
      passwordResetMail: SesPasswordResetMailChannel.create({ mailer }),
      cliSignInNoticeMail: SesCliSignInNoticeMailChannel.create({ mailer }),
      signUpVerificationMail: SesSignUpVerificationMailChannel.create({ mailer }),
      signUpChallenge: turnstile
        ? MemorySignUpChallengeChannel.create({ secretKey: turnstile.secretKey })
        : null,
    };
  }
}

/** Records what would have been posted to the sign-ups channel, without a network call. */
export class MemorySignupAnnouncementChannel extends SignupAnnouncementChannel {
  readonly posted: SlackNoticeMessage[] = [];

  private constructor() {
    super();
  }

  static create(): MemorySignupAnnouncementChannel {
    return new MemorySignupAnnouncementChannel();
  }

  async post(message: SlackNoticeMessage): Promise<void> {
    this.posted.push(message);
  }
}
