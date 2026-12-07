import type { AuthServerConfig } from "@langwatch/auth-contract";
import type { MailSender } from "@langwatch/mail";
import { NotificationService } from "@langwatch/notification-contract";
import type { BoundApis } from "@langwatch/process";
import type { RedisConnection } from "@langwatch/redis-client";
import { internalSlackSignupsWebhook, type ScopedSecrets } from "@langwatch/secrets";

import { deriveTurnstileKeys } from "../../rules/sign-up-challenge.rules.ts";
import type { AuthChannels } from "../auth.channels.ts";
import { HttpSignUpChallengeChannel } from "../http/http.sign-up-challenge.channel.ts";
import { SesCliSignInNoticeMailChannel } from "../ses/ses.cli-sign-in-notice-mail.channel.ts";
import { SesPasswordResetMailChannel } from "../ses/ses.password-reset-mail.channel.ts";
import { SesSignUpVerificationMailChannel } from "../ses/ses.sign-up-verification-mail.channel.ts";
import { turnstileSecretKey } from "../sign-up-challenge.channel.ts";
import { SlackSignupAnnouncementChannel } from "../slack/slack.signup-announcement.channel.ts";
import { RedisCliDeviceSettlementChannel } from "./redis.cli-device-settlement.channel.ts";

/** Settlements over Redis pub/sub, sign-ups to Slack, mail via notification, Turnstile out. */
export class RedisAuthChannels {
  static readonly requires = ["redis"] as const;
  static readonly binds = { notifications: NotificationService } as const;

  static async create({
    redis,
    config,
    secrets,
    bound,
  }: {
    redis: RedisConnection;
    config: AuthServerConfig;
    secrets: ScopedSecrets;
    bound: BoundApis<typeof RedisAuthChannels.binds>;
  }): Promise<AuthChannels> {
    const mailer: MailSender = { send: (content) => bound.notifications.sendEmail(content) };
    const signupAnnouncements = await secrets.into(internalSlackSignupsWebhook, (webhookUrl) =>
      webhookUrl ? SlackSignupAnnouncementChannel.create({ webhookUrl }) : undefined,
    );
    const turnstile = await secrets.into(turnstileSecretKey, (secretKey) =>
      deriveTurnstileKeys({ siteKey: config.turnstileSiteKey, secretKey }),
    );
    return {
      cliSettlements: RedisCliDeviceSettlementChannel.create(redis),
      signupAnnouncements,
      passwordResetMail: SesPasswordResetMailChannel.create({ mailer }),
      cliSignInNoticeMail: SesCliSignInNoticeMailChannel.create({ mailer }),
      signUpVerificationMail: SesSignUpVerificationMailChannel.create({ mailer }),
      signUpChallenge: turnstile
        ? HttpSignUpChallengeChannel.create({ secretKey: turnstile.secretKey })
        : null,
    };
  }
}
