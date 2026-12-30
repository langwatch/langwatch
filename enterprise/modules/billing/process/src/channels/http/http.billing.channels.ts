// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import { billingSecrets, type BillingServerConfig } from "@langwatch/enterprise-billing-contract";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { MailSender } from "@langwatch/mail";
import { NotificationService as NotificationApi } from "@langwatch/notification-contract";
import type { BoundApis } from "@langwatch/process";
import type { ScopedSecrets } from "@langwatch/secrets";
import Stripe from "stripe";

import { isStripeTestModeKey } from "../../rules/stripe-mode.rules.ts";
import type { BillingChannels } from "../billing.channels.ts";
import { HubspotFormChannel, type HubspotFormReceipt } from "../hubspot-form.channel.ts";
import { SesBillingFixedEmailChannel } from "../ses/ses.billing-fixed-email.channel.ts";
import { SesConnectedStatementMailChannel } from "../ses/ses.connected-statement-mail.channel.ts";
import { SesCreditPaymentFailedEmailChannel } from "../ses/ses.credit-payment-failed-email.channel.ts";
import { SesCreditsAutoTopUpEmailChannel } from "../ses/ses.credits-auto-top-up-email.channel.ts";
import { SesCreditsRanOutEmailChannel } from "../ses/ses.credits-ran-out-email.channel.ts";
import { SesLicenseEmailChannel } from "../ses/ses.license-email.channel.ts";
import { SesPaymentRecoveryEmailChannel } from "../ses/ses.payment-recovery-email.channel.ts";
import { SesUsageLimitEmailChannel } from "../ses/ses.usage-limit-email.channel.ts";
import { SlackBillingAlertChannel } from "../slack/slack.billing-alert.channel.ts";
import { StripeWebhooksChannel } from "../stripe-webhooks.channel.ts";
import { composeHttpBillingStripe } from "./http.billing-stripe.channels.ts";

/** Stripe over its secret key, Slack and HubSpot over HTTP; mail and flags bound to peers (§5). */
export class HttpBillingChannels {
  static readonly requires = [] as const;
  static readonly binds = { notifications: NotificationApi, flags: FeatureFlagApi } as const;

  static async create({
    config,
    secrets,
    bound,
  }: {
    config: BillingServerConfig;
    secrets: ScopedSecrets;
    bound: BoundApis<typeof HttpBillingChannels.binds>;
  }): Promise<BillingChannels> {
    const mailer: MailSender = { send: (content) => bound.notifications.sendEmail(content) };
    const { nodeEnvironment, stripeApiBase: apiBase } = config;
    const stripe = await secrets.into(billingSecrets.stripeSecretKey, (secretKey) =>
      secretKey
        ? secrets.into(billingSecrets.stripeWebhookSecret, (signingSecret) => ({
            webhooks: HttpStripeWebhooksChannel.create({ signingSecret, secretKey }),
            ...composeHttpBillingStripe({ secretKey, nodeEnvironment, apiBase }),
          }))
        : void 0,
    );
    return {
      stripe,
      alerts: SlackBillingAlertChannel.create(),
      billingFixedEmail: SesBillingFixedEmailChannel.create(mailer),
      creditsAutoTopUpEmail: SesCreditsAutoTopUpEmailChannel.create(mailer),
      creditPaymentFailedEmail: SesCreditPaymentFailedEmailChannel.create(mailer),
      creditsRanOutEmail: SesCreditsRanOutEmailChannel.create(mailer),
      hubspotForms: HttpHubspotFormChannel.create(),
      licenseEmail: SesLicenseEmailChannel.create(mailer),
      paymentRecoveryEmail: SesPaymentRecoveryEmailChannel.create(mailer),
      statementMail: SesConnectedStatementMailChannel.create(mailer),
      usageLimitEmail: SesUsageLimitEmailChannel.create(mailer),
      flags: bound.flags,
    };
  }
}

const HUBSPOT_TIMEOUT_MS = 10_000;

/** Posts a form to HubSpot over HTTP, bounded by a timeout. */
export class HttpHubspotFormChannel extends HubspotFormChannel {
  private constructor(private readonly fetchFn: typeof fetch) {
    super();
  }

  static create(options: { fetchFn?: typeof fetch } = {}): HttpHubspotFormChannel {
    return new HttpHubspotFormChannel(options.fetchFn ?? fetch);
  }

  async submit({ url, body }: { url: string; body: object }): Promise<HubspotFormReceipt> {
    const response = await this.fetchFn(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(HUBSPOT_TIMEOUT_MS),
    });
    return { ok: response.ok, status: response.status };
  }
}

/** Verifies a delivery as Stripe signs it; needs no API client, only the signing secret. */
export class HttpStripeWebhooksChannel extends StripeWebhooksChannel {
  private constructor(
    private readonly secret: string | undefined,
    private readonly liveMode: boolean,
  ) {
    super();
  }

  static create(input: {
    signingSecret: string | undefined;
    secretKey: string;
  }): HttpStripeWebhooksChannel {
    return new HttpStripeWebhooksChannel(
      input.signingSecret?.trim() || void 0,
      !isStripeTestModeKey({ secretKey: input.secretKey }),
    );
  }

  isConfigured(): boolean {
    return this.secret !== void 0;
  }

  isLiveMode(): boolean {
    return this.liveMode;
  }

  constructEvent({ rawBody, signature }: { rawBody: Uint8Array; signature: string }): Stripe.Event {
    if (!this.secret) throw new Error("No Stripe webhook signing secret is configured");
    return Stripe.webhooks.constructEvent(Buffer.from(rawBody), signature, this.secret);
  }
}
