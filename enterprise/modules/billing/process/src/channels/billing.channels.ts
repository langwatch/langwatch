// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type { BillingAlertChannel } from "./billing-alert.channel.ts";
import type { BillingFixedEmailChannel } from "./billing-fixed-email.channel.ts";
import type { BillingStripeChannels } from "./billing-stripe.channels.ts";
import type { ConnectedStatementMailChannel } from "./connected-statement-mail.channel.ts";
import type { CreditPaymentFailedEmailChannel } from "./credit-payment-failed-email.channel.ts";
import type { CreditsAutoTopUpEmailChannel } from "./credits-auto-top-up-email.channel.ts";
import type { CreditsRanOutEmailChannel } from "./credits-ran-out-email.channel.ts";
import type { HubspotFormChannel } from "./hubspot-form.channel.ts";
import type { LicenseEmailChannel } from "./license-email.channel.ts";
import type { PaymentRecoveryEmailChannel } from "./payment-recovery-email.channel.ts";
import type { ReleaseFlagsChannel } from "./release-flags.channel.ts";
import type { UsageLimitEmailChannel } from "./usage-limit-email.channel.ts";

/** Every channel billing holds; Stripe is absent where the deployment holds no secret key. */
export interface BillingChannels {
  readonly stripe: BillingStripeChannels | undefined;
  readonly alerts: BillingAlertChannel;
  readonly billingFixedEmail: BillingFixedEmailChannel;
  readonly creditsAutoTopUpEmail: CreditsAutoTopUpEmailChannel;
  readonly creditPaymentFailedEmail: CreditPaymentFailedEmailChannel;
  readonly creditsRanOutEmail: CreditsRanOutEmailChannel;
  readonly hubspotForms: HubspotFormChannel;
  readonly licenseEmail: LicenseEmailChannel;
  readonly paymentRecoveryEmail: PaymentRecoveryEmailChannel;
  readonly statementMail: ConnectedStatementMailChannel;
  readonly usageLimitEmail: UsageLimitEmailChannel;
  /** Release flags, read through a binding: feature-flag depends back on billing (§5). */
  readonly flags: ReleaseFlagsChannel;
}
