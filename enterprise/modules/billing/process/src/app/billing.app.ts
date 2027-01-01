// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import { AuthzApi, PLATFORM_TENANT_ID } from "@langwatch/authz-contract";
import {
  type ActiveSubscriptionFact,
  AmbiguousSubscriptionError,
  BillingApi,
  CreditsUnavailableError,
  type CreditReturnTo,
  type CreditsCheckout,
  billingBrowserConfig,
  billingConfig,
  BillingPriceCatalogue,
  billingSecrets,
  stripePricesFile,
  type BillingServerConfig,
  type BillingAuditRecordedEventData,
  type BillingStaff,
  type BillingDisplayInvoice,
  type BlockedSeatChangeAttempt,
  type ConnectedAddCommitRequest,
  type DeveloperSeatQuote,
  type DeveloperSeats,
  type Currency,
  type SubscribablePlan,
  type SubscriptionBillingInterval,
  type CurrencyRequest,
  type DetectedCurrency,
  type PaymentRecoveryDetails,
  type PaymentRecoveryPayLink,
  type PaymentRecoverySummary,
  type ConnectedBillingAccountView,
  type ConnectedBillingOverview,
  ConnectedBillingUnavailableError,
  type ConnectedCreditGrantView,
  type ConnectedOnboardRequest,
  type ConnectedRenewRequest,
  getStripeEnvironmentFromNodeEnv,
  GROWTH_PII_REDACTION_PRICE_NAMES,
  usagePriceNames,
  type RenewalCompletion,
  type ReportUsageForMonthCommandData,
  type ResourceLimitNotifierInput,
  type RetentionStorageOutcome,
  type RetentionStorageReport,
  SeatBillingUnavailableError,
  type SeatOffer,
  type SeatPayment,
  type SeatPaymentStatus,
  type SeatPurchase,
  type SeatPurchasePurpose,
  type SubscriptionPlanInput,
  type SubscriptionWrite,
  type BillingPricingModel,
  type BillingStripePriceFact,
  type CreditPayerRead,
  type ModelCallPayerRead,
  type AutoTopUpRequest,
  type AutoTopUpTurnOffResult,
  type AutoTopUpView,
  type CreditsSummary,
  type BillingGrowthPlanFact,
  type BillingSubscriptionCount,
  type OrganizationBillingFacts,
  type PiiChargeability,
  type PiiChecksMaximumNotice,
  type PiiFinancingCapNotice,
  type HandleEventResult,
} from "@langwatch/enterprise-billing-contract";
import { LicensingApi, type PlanInfo } from "@langwatch/enterprise-licensing-contract";
import type {
  EventingCommands,
  EventingCommandSender,
  EventingParticipation,
} from "@langwatch/eventing";
import { NotFoundError } from "@langwatch/handled-error";
import { NotificationService as NotificationApi } from "@langwatch/notification-contract";
import { createLogger } from "@langwatch/observability";
import type { FeatureSetup } from "@langwatch/process";
import { Temporal } from "@langwatch/time";
import type Stripe from "stripe";

import type { BillingFixedEmailChannel } from "../channels/billing-fixed-email.channel.ts";
import type { BillingStripeChannels } from "../channels/billing-stripe.channels.ts";
import type { BillingSubscriptionNotifier } from "../channels/billing-subscription-notifier.channel.ts";
import type { BillingWebhookHost } from "../channels/billing-webhook-host.channel.ts";
import type { BillingChannels } from "../channels/billing.channels.ts";
import type { ConnectedStatementMailChannel } from "../channels/connected-statement-mail.channel.ts";
import type { CreditPaymentFailedEmailChannel } from "../channels/credit-payment-failed-email.channel.ts";
import type { CreditsAutoTopUpEmailChannel } from "../channels/credits-auto-top-up-email.channel.ts";
import type { CreditsRanOutEmailChannel } from "../channels/credits-ran-out-email.channel.ts";
import type { PaymentRecoveryEmailChannel } from "../channels/payment-recovery-email.channel.ts";
import { SlackBillingSubscriptionNotifierChannel } from "../channels/slack/slack.billing-subscription-notifier.channel.ts";
import { SlackBillingWebhookHostChannel } from "../channels/slack/slack.billing-webhook-host.channel.ts";
import type { StripeSubscriptionsChannel } from "../channels/stripe-subscriptions.channel.ts";
import type { BillingLifecyclePipeline } from "../eventing/billing-lifecycle.pipeline.ts";
import {
  type BillingReportingDefinition,
  BillingReportingPipeline,
} from "../eventing/billing-reporting.pipeline.ts";
import type { ConnectedBillingPipeline } from "../eventing/connected-billing.pipeline.ts";
import type { CheckAutoTopUpCommandData } from "../eventing/credit-auto-top-up.pipeline.ts";
import type { ProcessStripeEventCommandData } from "../eventing/stripe-webhook.pipeline.ts";
import { ConnectedBillingOverviewService } from "../features/connected-billing/services/connected-billing-overview.service.ts";
import { ConnectedBillingTickService } from "../features/connected-billing/services/connected-billing-tick.service.ts";
import { ConnectedBillingService } from "../features/connected-billing/services/connected-billing.service.ts";
import { ConnectedCustomerFactsService } from "../features/connected-billing/services/connected-customer-facts.service.ts";
import { ConnectedMonthlyStatementService } from "../features/connected-billing/services/connected-monthly-statement.service.ts";
import { ConnectedSeatChangeService } from "../features/connected-billing/services/connected-seat-change.service.ts";
import { ConnectedUsageCeilingService } from "../features/connected-billing/services/connected-usage-ceiling.service.ts";
import { LicensePurchaseDeliveryService } from "../features/license-purchase/services/license-purchase-delivery.service.ts";
import { LicensePurchaseService } from "../features/license-purchase/services/license-purchase.service.ts";
import { LicenseRenewalService } from "../features/license-purchase/services/license-renewal.service.ts";
import { LicensingLicenseGeneratorService } from "../features/license-purchase/services/licensing-license-generator.service.ts";
import type { BillingRepositories } from "../repositories/billing.repositories.ts";
import { billingMonthOf } from "../rules/billing-month.rules.ts";
import { priceLineOf } from "../rules/price-line.rules.ts";
import { isStripeTestModeKey } from "../rules/stripe-mode.rules.ts";
import { BilledCurrencyService } from "../services/billed-currency.service.ts";
import {
  duplicateSubscriptionCooldown,
  planLimitCooldown,
  planLimitInFlight,
  resourceLimitCooldown,
} from "../services/billing-alert-cooldown.service.ts";
import { BillingErrorReporterService } from "../services/billing-error-reporter.service.ts";
import type { LicensePurchaseHandler } from "../services/billing-license-webhook.service.ts";
import { BillingLifecycleAnnouncerService } from "../services/billing-lifecycle-announcer.service.ts";
import { BillingOpsFactsService } from "../services/billing-ops-facts.service.ts";
import type { CheckoutBillingRoles } from "../services/billing-starter-role.service.ts";
import { StripeWebhookReceiptService } from "../services/billing-stripe-webhook-receipt.service.ts";
import { EEWebhookService } from "../services/billing-stripe-webhook.service.ts";
import { NotificationService as BillingUsageNoticeService } from "../services/billing-usage-notice.service.ts";
import { BlockedSeatChangeService } from "../services/blocked-seat-change.service.ts";
import { CreditAutoTopUpMailService } from "../services/credit-auto-top-up-mail.service.ts";
import { CreditAutoTopUpService } from "../services/credit-auto-top-up.service.ts";
import { CreditBalanceService } from "../services/credit-balance.service.ts";
import { CreditCheckoutService } from "../services/credit-checkout.service.ts";
import { CreditPaymentFailedNoticeService } from "../services/credit-payment-failed-notice.service.ts";
import { CreditPurchaseWebhookService } from "../services/credit-purchase-webhook.service.ts";
import { type CreditRelease, CreditReleaseService } from "../services/credit-release.service.ts";
import { CreditsRanOutNoticeService } from "../services/credits-ran-out-notice.service.ts";
import { CurrencyService } from "../services/currency.service.ts";
import { CustomerService } from "../services/customer.service.ts";
import {
  DeveloperSeatService,
  type DevelopersInUseCounter,
} from "../services/developer-seat.service.ts";
import {
  type DuplicateSubscriptionAlerts,
  DuplicateSubscriptionAlertService,
  NO_DUPLICATE_SUBSCRIPTION_ALERTS,
} from "../services/duplicate-subscription-alert.service.ts";
import { InstantEvalSpendQueryService } from "../services/instant-eval-spend-query.service.ts";
import { LivePlanSlotService } from "../services/live-plan-slot.service.ts";
import { OrganizationPricingService } from "../services/organization-pricing.service.ts";
import { OverPlanService } from "../services/over-plan.service.ts";
import {
  PaymentRecoveryService,
  type PaymentRecoverySweepOutcome,
} from "../services/payment-recovery.service.ts";
import { PiiRedactionSpendQueryService } from "../services/pii-redaction-spend-query.service.ts";
import { PlanLimitAlertService } from "../services/plan-limit-alert.service.ts";
import { SaaSPlanProviderService } from "../services/plan-provider.service.ts";
import { ResourceLimitAlertService } from "../services/resource-limit-alert.service.ts";
import { RetentionStorageBillingService } from "../services/retention-storage-billing.service.ts";
import { SeatEventSubscriptionService } from "../services/seat-event-subscription.service.ts";
import {
  type SeatInvoiceExpiryOutcome,
  SeatInvoiceExpiryService,
} from "../services/seat-invoice-expiry.service.ts";
import {
  type SeatLineRepairOutcome,
  SeatLineRepairService,
} from "../services/seat-line-repair.service.ts";
import { SeatPurchaseService } from "../services/seat-purchase.service.ts";
import { StripeCustomerCurrencyService } from "../services/stripe-customer-currency.service.ts";
import { StripeErrorTranslatorService } from "../services/stripe-error-translator.service.ts";
import { StripeEventHandOffService } from "../services/stripe-event-hand-off.service.ts";
import { SubscriptionItemCalculatorService } from "../services/subscription-item-calculator.service.ts";
import {
  BillingSubscriptionService,
  type SeatsInUseCounter,
} from "../services/subscription.service.ts";
import { UsageLimitOrganizationService } from "../services/usage-limit-organization.service.ts";
import {
  StripeUsageReportingBuilder,
  type UsageReportingService,
} from "../services/usage-reporting.service.ts";
import { UsageWarningService } from "../services/usage-warning.service.ts";
import type { BillingStripeWebhookApi } from "../transport/billing-stripe-webhook.rest.ts";
import type { BillingCreditsApi } from "../transport/credits.trpc.ts";
import type { BillingCurrencyApi } from "../transport/currency.trpc.ts";
import type { BillingSubscriber, BillingSubscriptionApi } from "../transport/subscription.trpc.ts";

const logger = createLogger("langwatch:billing:app");

/** Main's `env.BASE_HOST ?? "https://app.langwatch.ai"` for the usage link. */
const DEFAULT_PUBLIC_BASE_URL = "https://app.langwatch.ai";

type BillingSetup = FeatureSetup<
  typeof BillingModule.dependencies,
  BillingServerConfig,
  BillingRepositories,
  BillingChannels
>;

/** The license registry's view of a customer's terms and seats. */
type ConnectedLicensing = Pick<
  LicensingApi,
  | "getContractTerms"
  | "raiseContractCommit"
  | "getConnectedSeats"
  | "findSeatChanges"
  | "countFullSeatsInUse"
  | "countDevelopersInUse"
>;

/** The peers connected billing reads and gates through, each only as wide as it is used. */
export type ConnectedBillingPeers = Readonly<{
  licensing: ConnectedLicensing;
  authorization: Pick<AuthzApi, "can">;
}>;

/** Where the plan-limit stamp goes: billing's fact, which organization applies (R42). */
type PlanLimitStamps = Pick<BillingLifecycleAnnouncerService, "planLimitAlertSent">;

/** Billing's Stripe, built once per deployment that holds the key. */
type BillingStripe = Readonly<{
  channels: BillingStripeChannels;
}>;

type StripeWebhookComposition = Readonly<{
  host: BillingWebhookHost;
  /** Posts a prepaid credits payment event to ops; absent, ops are not told. */
  creditsAlerts?: Pick<BillingUsageNoticeService, "sendSlackCreditsPayment">;
  /** Emails the buyer when a credits bank payment fails after checkout; absent, nobody is. */
  creditsFailed?: Readonly<{
    emails: CreditPaymentFailedEmailChannel;
    publicBaseUrl: string;
    billingMembers?: Pick<AuthzApi, "listBillingMembers">;
  }>;
  /** Main's licence purchase: signs, records, mails and announces; absent without the key. */
  licensePurchase?: LicensePurchaseHandler;
  /** Delivers a renewed licence subscription's next term, as a purchase is; absent without the key. */
  licenseRenewal?: Pick<LicensePurchaseService, "mintRenewal" | "sendRenewal">;
  /** Clears a trial's licence once its subscription activates; licensing owns it. */
  licenses: Pick<LicensingApi, "removeLicense" | "getLicenseStatus">;
  /** Failed payment recovery's mail and links; absent, a failed renewal opens no case. */
  recovery?: PaymentRecoveryComposition;
  /** How long a handler waits for Stripe to read its own writes; absent, Stripe's own delay. */
  stripeConsistencyDelayMs?: number;
}>;

/** What operators hear about an organization another module asks billing to tell them of. */
type OperatorAlerts = Pick<
  BillingUsageNoticeService,
  "sendSlackPiiFinancingCap" | "sendSlackPiiChecksMaximum"
>;

type PaymentRecoveryComposition = Readonly<{
  emails: PaymentRecoveryEmailChannel;
  publicBaseUrl: string;
  /** Billing role holders are told too; absent, admins only. */
  billingMembers?: Pick<AuthzApi, "listBillingMembers">;
}>;

type SubscriptionComposition = Readonly<{
  notifier: BillingSubscriptionNotifier;
  /** Abandoned checkouts' held invitations close from billing's fact (R42). */
  facts: Pick<BillingLifecycleAnnouncerService, "seatCheckoutsAbandoned" | "audited">;
  /** Ops hear about an organization with more than one active subscription; absent, nobody does. */
  duplicates?: DuplicateSubscriptionAlerts;
  /** The once-per-admin email after a refused seat change; absent, nobody is told. */
  fixedMail?: Readonly<{ emails: BillingFixedEmailChannel; publicBaseUrl: string }>;
}>;

/**
 * Prepaid credits (ADR-250). `released` is the one read of the release flag that buying and the
 * Credits box share, bound through billing's channels; absent, nothing is released.
 */
type CreditsReleased = (input: { organizationId: string }) => Promise<boolean>;
type ReadCreditRelease = (input: { organizationId: string }) => Promise<CreditRelease>;
type CreditsComposition = Readonly<{
  publicBaseUrl: string;
  released?: CreditsReleased;
  /** Whether credits pay for PII: its own flag alone, an unread one told from one that is off. */
  readStrictRelease?: ReadCreditRelease;
  /** The one email when credits run out; absent, nobody is told. */
  ranOut?: Readonly<{
    emails: CreditsRanOutEmailChannel;
    billingMembers?: Pick<AuthzApi, "listBillingMembers">;
  }>;
  /** Auto top-up's release flag (ADR-253); absent, it is never offered or charged. */
  autoTopUpReleased?: CreditsReleased;
  /** Auto top-up's emails; absent, nobody is mailed. */
  autoTopUpMail?: Readonly<{
    emails: CreditsAutoTopUpEmailChannel;
    billingMembers?: Pick<AuthzApi, "listBillingMembers">;
  }>;
}>;
const NOT_RELEASED: CreditsReleased = async () => false;
const READ_NOT_RELEASED: ReadCreditRelease = async () => "not_released";

type SubscriptionDoor = Readonly<{
  customers: CustomerService;
  billedCurrency: BilledCurrencyService;
  credits: CreditCheckoutService;
  subscriptions: BillingSubscriptionService;
  seatPurchases: SeatPurchaseService;
  seatLines: SeatLineRepairService;
  seatInvoices: SeatInvoiceExpiryService;
  blockedSeatChanges: BlockedSeatChangeService | undefined;
  seatEvents: Pick<SeatEventSubscriptionService, "billedSeats">;
  developerSeats: DeveloperSeatService;
  retentionStorage: RetentionStorageBillingService;
}>;

type ConnectedBilling = Readonly<{
  billing: ConnectedBillingService;
  seats: ConnectedSeatChangeService;
  tick: ConnectedBillingTickService;
}>;

/** Billing's ops reads; the price catalogue only where the deployment holds a Stripe key. */
function composeOpsFacts({
  isSaas,
  repositories,
  pricing,
  stripe,
}: {
  isSaas: boolean;
  repositories: Pick<BillingRepositories, "subscriptions" | "overPlan">;
  pricing: OrganizationPricingService;
  stripe: BillingStripe | undefined;
}): BillingOpsFactsService {
  return BillingOpsFactsService.create({
    isSaas,
    subscriptions: repositories.subscriptions,
    overPlan: repositories.overPlan,
    pricing,
    ...(stripe ? { prices: stripe.channels.prices } : {}),
    stripeErrors: StripeErrorTranslatorService.create(),
  });
}

export class BillingModule
  implements
    BillingApi,
    BillingStripeWebhookApi,
    BillingCurrencyApi,
    BillingSubscriptionApi,
    BillingCreditsApi
{
  static readonly contract = BillingApi;
  static readonly dependencies = {
    /** The commit and the contract budget live on the license, not here. */
    licensing: LicensingApi,
    /** The platform-operator grant the admin console commands are checked against. */
    authorization: AuthzApi,
    /** Where the usage-limit warning is written down, and read back so it goes once a month. */
    notifications: NotificationApi,
  };
  static readonly config = billingConfig;
  static readonly publicConfig = billingBrowserConfig.project;
  static readonly secrets = {
    stripeSecretKey: billingSecrets.stripeSecretKey,
    stripeWebhookSecret: billingSecrets.stripeWebhookSecret,
    internalSlackPlanLimitWebhook: billingSecrets.internalSlackPlanLimitWebhook,
    internalSlackSubscriptionsWebhook: billingSecrets.internalSlackSubscriptionsWebhook,
    internalSlackSelfHostedWebhook: billingSecrets.internalSlackSelfHostedWebhook,
    internalSlackSignupsWebhook: billingSecrets.internalSlackSignupsWebhook,
  } as const;

  static async create(setup: BillingSetup): Promise<BillingModule> {
    const { channels } = setup;
    const notices = await BillingModule.#composeNotices(setup);
    // Licensing holds the signing key and refuses a purchase it cannot sign.
    const licensePurchase = LicensePurchaseService.create({
      claims: setup.repositories.licenseRenewalClaims,
      generateLicense: LicensingLicenseGeneratorService.create({
        licensing: setup.dependencies.licensing,
      }),
      delivery: LicensePurchaseDeliveryService.create({
        licensing: setup.dependencies.licensing,
        mail: channels.licenseEmail,
        notices,
      }),
    });
    // The announcer subscribes the plan-limit alert, whose stamp is the announcer's own fact.
    const stamps: PlanLimitStamps = {
      planLimitAlertSent: (input) => lifecycle.planLimitAlertSent(input),
    };
    const resourceLimitAlerts = BillingModule.#composeResourceLimitAlerts(setup, notices, stamps);
    const lifecycle = BillingLifecycleAnnouncerService.create({
      subscriptions: setup.repositories.subscriptions,
      organizations: setup.repositories.organizations,
      resourceLimitAlerts,
      planLimitAlerts: BillingModule.#composePlanLimitAlerts(setup, notices, stamps),
      billingOrganizations: setup.repositories.reportOrganizations,
    });
    const { nodeEnvironment } = setup.config;
    const stripe = channels.stripe ? { channels: channels.stripe } : void 0;
    const creditRelease = CreditReleaseService.create({ flags: channels.flags });
    return BillingModule.assemble({
      repositories: setup.repositories,
      config: setup.config,
      peers: setup.dependencies,
      billingRoles: setup.dependencies.authorization,
      stripe,
      usageReporting: () =>
        StripeUsageReportingBuilder.create({
          meters: stripe?.channels.meters,
          nodeEnvironment,
        }).build(),
      statementMail: channels.statementMail,
      usageWarnings: BillingModule.#composeUsageWarnings(setup, notices, stamps),
      resourceLimitAlerts,
      lifecycle,
      operatorAlerts: notices,
      webhook: {
        host: SlackBillingWebhookHostChannel.create({ notices }),
        creditsAlerts: notices,
        creditsFailed: {
          emails: channels.creditPaymentFailedEmail,
          publicBaseUrl: setup.config.publicBaseUrl ?? DEFAULT_PUBLIC_BASE_URL,
          billingMembers: setup.dependencies.authorization,
        },
        licenses: setup.dependencies.licensing,
        licensePurchase,
        licenseRenewal: licensePurchase,
        recovery: {
          emails: channels.paymentRecoveryEmail,
          publicBaseUrl: setup.config.publicBaseUrl ?? DEFAULT_PUBLIC_BASE_URL,
          billingMembers: setup.dependencies.authorization,
        },
      },
      subscription: {
        notifier: SlackBillingSubscriptionNotifierChannel.create({ notices }),
        facts: lifecycle,
        duplicates: BillingModule.#composeDuplicateSubscriptionAlerts(setup, notices, stamps),
        fixedMail: {
          emails: channels.billingFixedEmail,
          publicBaseUrl: setup.config.publicBaseUrl ?? DEFAULT_PUBLIC_BASE_URL,
        },
      },
      credits: {
        publicBaseUrl: setup.config.publicBaseUrl ?? DEFAULT_PUBLIC_BASE_URL,
        released: (input) => creditRelease.isReleased(input),
        readStrictRelease: (input) => creditRelease.readStrictRelease(input),
        ranOut: {
          emails: channels.creditsRanOutEmail,
          billingMembers: setup.dependencies.authorization,
        },
        autoTopUpReleased: (input) => creditRelease.isAutoTopUpReleased(input),
        autoTopUpMail: {
          emails: channels.creditsAutoTopUpEmail,
          billingMembers: setup.dependencies.authorization,
        },
      },
    });
  }

  /** Main's Slack, HubSpot and usage-limit mail notices; each Slack webhook is a secret. */
  static async #composeNotices(setup: BillingSetup): Promise<BillingUsageNoticeService> {
    const { config, secrets } = setup;
    const handles = BillingModule.secrets;
    return secrets.into(handles.stripeSecretKey, (stripeSecretKey) =>
      secrets.into(handles.internalSlackPlanLimitWebhook, (slackPlanLimitChannel) =>
        secrets.into(handles.internalSlackSubscriptionsWebhook, (slackSubscriptionsChannel) =>
          secrets.into(handles.internalSlackSignupsWebhook, (slackSignupsChannel) =>
            secrets.into(handles.internalSlackSelfHostedWebhook, (slackSelfHostedChannel) =>
              BillingUsageNoticeService.create({
                config: {
                  baseHost: setup.config.publicBaseUrl,
                  slackPlanLimitChannel,
                  slackSignupsChannel,
                  slackSelfHostedChannel,
                  slackSubscriptionsChannel,
                  stripeTestMode: isStripeTestModeKey({ secretKey: stripeSecretKey }),
                  hubspotPortalId: config.hubspotPortalId,
                  hubspotReachedLimitFormId: config.hubspotReachedLimitFormId,
                  hubspotFormId: config.hubspotFormId,
                },
                slack: setup.channels.alerts,
                hubspotForms: setup.channels.hubspotForms,
                usageLimitEmail: setup.channels.usageLimitEmail,
              }),
            ),
          ),
        ),
      ),
    );
  }

  /** Main's usage-limit warning as entitlement decides it, sent through notification. */
  static #composeUsageWarnings(
    setup: BillingSetup,
    notices: BillingUsageNoticeService,
    stamps: PlanLimitStamps,
  ): UsageWarningService {
    const { notifications } = setup.dependencies;
    const { projects, organizations } = setup.repositories;
    return UsageWarningService.create({
      records: notifications,
      organizations: UsageLimitOrganizationService.create({ organizations, projects, stamps }),
      emails: notices,
      baseHost: setup.config.publicBaseUrl ?? DEFAULT_PUBLIC_BASE_URL,
    });
  }

  /** Main's resource-limit Slack alert, over the same notices and admin read as the warning. */
  static #composeResourceLimitAlerts(
    setup: BillingSetup,
    notices: BillingUsageNoticeService,
    stamps: PlanLimitStamps,
  ): ResourceLimitAlertService {
    const { projects, organizations } = setup.repositories;
    const { isSaas } = setup.config;
    return ResourceLimitAlertService.create({
      isSaas,
      cooldown: resourceLimitCooldown,
      organizations: UsageLimitOrganizationService.create({ organizations, projects, stamps }),
      plans: SaaSPlanProviderService.create({
        subscriptions: setup.repositories.subscriptions,
        isSaas,
      }),
      notices,
      errors: BillingErrorReporterService.create(),
    });
  }

  /** Ops' duplicate-subscription alert, over the resource-limit alert's channel and admin read. */
  static #composeDuplicateSubscriptionAlerts(
    setup: BillingSetup,
    notices: BillingUsageNoticeService,
    stamps: PlanLimitStamps,
  ): DuplicateSubscriptionAlertService {
    const { projects, organizations } = setup.repositories;
    const { isSaas } = setup.config;
    return DuplicateSubscriptionAlertService.create({
      isSaas,
      cooldown: duplicateSubscriptionCooldown,
      organizations: UsageLimitOrganizationService.create({ organizations, projects, stamps }),
      plans: SaaSPlanProviderService.create({
        subscriptions: setup.repositories.subscriptions,
        isSaas,
      }),
      notices,
      errors: BillingErrorReporterService.create(),
    });
  }

  /** Main's plan-limit alert, guarded in flight, by the 30-day damper and the organization's stamp. */
  static #composePlanLimitAlerts(
    setup: BillingSetup,
    notices: BillingUsageNoticeService,
    stamps: PlanLimitStamps,
  ): PlanLimitAlertService {
    const { projects, organizations } = setup.repositories;
    return PlanLimitAlertService.create({
      isSaas: setup.config.isSaas,
      inFlight: planLimitInFlight,
      cooldown: planLimitCooldown,
      organizations: UsageLimitOrganizationService.create({ organizations, projects, stamps }),
      notices,
      errors: BillingErrorReporterService.create(),
    });
  }

  /** The construction once the payment provider's key has resolved, or not. */
  static assemble({
    repositories,
    config,
    peers,
    stripe,
    usageReporting,
    statementMail,
    usageWarnings,
    resourceLimitAlerts,
    webhook,
    subscription,
    lifecycle,
    billingRoles,
    credits,
    operatorAlerts,
  }: {
    repositories: Pick<
      BillingRepositories,
      | "connectedBilling"
      | "contractBudgets"
      | "checkpoints"
      | "reportOrganizations"
      | "organizationCache"
      | "subscriptions"
      | "organizationPricing"
      | "webhookSubscriptions"
      | "webhookOrganizations"
      | "licenseRenewalClaims"
      | "blockedSeatChanges"
      | "seatEventSubscriptions"
      | "organizations"
      | "gatewaySpend"
      | "projects"
      | "paymentRecovery"
      | "overPlan"
      | "creditPurchases"
      | "autoTopUps"
      | "creditPaymentFailureNotices"
    >;
    config: Pick<
      BillingServerConfig,
      "bankDetails" | "licensePaymentLinkId" | "isSaas" | "nodeEnvironment"
    >;
    peers: ConnectedBillingPeers;
    /** Billing's Stripe; absent where the deployment holds no key, and nothing bills. */
    stripe?: BillingStripe;
    /** The meter LangWatch Cloud reports usage to, built on first use; it refuses without a key. */
    usageReporting: () => UsageReportingService;
    /** The monthly statement mail; absent, statements wait and nothing is recorded. */
    statementMail?: ConnectedStatementMailChannel;
    usageWarnings: UsageWarningService;
    resourceLimitAlerts: ResourceLimitAlertService;
    /** The Stripe callback's outside reach; absent, the callback answers 404. */
    webhook?: StripeWebhookComposition;
    /** Main's subscription door; absent, every `subscription.*` procedure answers not found. */
    subscription?: SubscriptionComposition;
    /** Records the checkout and subscription changes for peers; absent where a suite composes none. */
    lifecycle?: BillingLifecycleAnnouncerService;
    /** Hands the Billing role to a checkout's starter; absent where a suite composes none. */
    billingRoles?: CheckoutBillingRoles;
    /** Prepaid credits' checkout; absent, it returns to the default public address, unreleased. */
    credits?: CreditsComposition;
    /** Operators' Slack; absent, a notice asked by another module answers that it was not sent. */
    operatorAlerts?: OperatorAlerts;
  }): BillingModule {
    const { isSaas, nodeEnvironment } = config;
    const repository = repositories.connectedBilling;
    const facts = ConnectedCustomerFactsService.create({
      licensing: peers.licensing,
      organizations: repositories.organizations,
      gateway: repositories.gatewaySpend,
      contractBudgets: repositories.contractBudgets,
      projects: repositories.projects,
    });
    const overview = ConnectedBillingOverviewService.create({
      repository,
      facts,
      licensing: peers.licensing,
    });
    const subscriptionPlans = SaaSPlanProviderService.create({
      subscriptions: repositories.subscriptions,
      isSaas,
    });
    const overPlan = isSaas
      ? OverPlanService.create({
          marks: repositories.overPlan,
          organizations: repositories.organizations,
          isOnFree: async (organizationId) =>
            (await subscriptionPlans.getActivePlan(organizationId)).free,
          ...(lifecycle ? { facts: lifecycle } : {}),
        })
      : void 0;
    const pricing = OrganizationPricingService.create(repositories.organizationPricing);
    const creditBalance = BillingModule.#composeCreditBalance({
      repositories,
      facts,
      subscriptionPlans,
      credits,
      stripeSubscriptions: stripe?.channels.subscriptions,
      nodeEnvironment,
    });
    const stripeEventHandOff = StripeEventHandOffService.create();
    const gate = {
      stripeEventHandOff,
      operatorAlerts,
      authorization: peers.authorization,
      overview,
      subscriptionPlans,
      overPlan,
      isSaas,
      resourceLimitAlerts,
      pricing,
      creditBalance,
      creditsReleased: credits?.released ?? NOT_RELEASED,
      readStrictRelease: credits?.readStrictRelease ?? READ_NOT_RELEASED,
      opsFacts: composeOpsFacts({ isSaas, repositories, pricing, stripe }),
      livePlans: LivePlanSlotService.create({ subscriptions: repositories.subscriptions }),
      reporting: BillingModule.#composeReporting({
        repositories,
        peers,
        facts,
        creditBalance,
        usageWarnings,
        nodeEnvironment,
        usageReporting: isSaas ? usageReporting : void 0,
        stripeSubscriptions: stripe?.channels.subscriptions,
      }),
    };
    if (!stripe) {
      return new BillingModule({
        ...gate,
        lifecycle,
        connected: void 0,
        stripeWebhook: BillingModule.#undispatchedWebhook(),
        subscriptions: void 0,
        paymentRecovery: void 0,
        autoTopUp: void 0,
      });
    }
    const { creditWebhook, autoTopUp } = BillingModule.#composeCredits({
      credits,
      isSaas,
      stripe,
      repositories,
      creditBalance,
      announcer: lifecycle,
      alerts: webhook?.creditsAlerts,
      failed: webhook?.creditsFailed,
    });

    const recovery = webhook?.recovery;
    const paymentRecovery =
      webhook && recovery && isSaas
        ? PaymentRecoveryService.create({
            recoveries: repositories.paymentRecovery,
            subscriptions: repositories.webhookSubscriptions,
            organizations: repositories.organizations,
            ...(recovery.billingMembers ? { billingMembers: recovery.billingMembers } : {}),
            invoices: stripe.channels.invoices,
            emails: recovery.emails,
            alerts: webhook.host,
            publicBaseUrl: recovery.publicBaseUrl,
            ...(overPlan ? { overPlan } : {}),
          })
        : void 0;

    const invoicing = stripe.channels.connectedInvoicing;
    const { licensing } = peers;
    const billing = ConnectedBillingService.create({
      repository,
      invoicing,
      terms: {
        termsOf: (organizationId) => licensing.getContractTerms({ organizationId }),
        raiseCommit: async (input) => {
          await licensing.raiseContractCommit(input);
        },
      },
      isSaas,
      bankDetails: () => config.bankDetails ?? null,
    });
    const seats = ConnectedSeatChangeService.create({ repository, invoicing, licensing });
    const subscriptions =
      subscription && isSaas
        ? BillingModule.#composeSubscriptions({
            subscription,
            credits: credits ?? { publicBaseUrl: DEFAULT_PUBLIC_BASE_URL },
            stripe,
            nodeEnvironment,
            repositories,
            seatsInUse: licensing,
          })
        : void 0;

    return new BillingModule({
      ...gate,
      lifecycle,
      stripeWebhook: webhook
        ? BillingModule.#composeStripeWebhook({
            handOff: stripeEventHandOff,
            seatPurchases: subscriptions?.seatPurchases,
            webhook,
            isSaas,
            stripe,
            nodeEnvironment,
            repositories,
            licensePaymentLinkId: config.licensePaymentLinkId,
            connectedBilling: billing,
            announcer: lifecycle,
            billingRoles,
            paymentRecovery,
            overPlan,
            duplicates: subscription?.duplicates,
            creditWebhook,
          })
        : BillingModule.#undispatchedWebhook(),
      paymentRecovery,
      subscriptions,
      autoTopUp,
      connected: {
        billing,
        seats,
        tick: ConnectedBillingTickService.create({
          seats,
          statements: statementMail
            ? ConnectedMonthlyStatementService.create({
                repository,
                sources: facts,
                mail: statementMail,
              })
            : void 0,
          renewals: billing,
          repository,
          customers: facts,
        }),
      },
    });
  }

  /**
   * The credits webhook and auto top-up (ADR-253), composed together: a paid top-up is recorded
   * through the webhook's one recorder, and the webhook hands top-up events back.
   */
  static #composeCredits({
    credits,
    isSaas,
    stripe,
    repositories,
    creditBalance,
    announcer,
    alerts,
    failed,
  }: {
    credits: CreditsComposition | undefined;
    isSaas: boolean;
    stripe: BillingStripe;
    repositories: Pick<
      BillingRepositories,
      "creditPurchases" | "creditPaymentFailureNotices" | "autoTopUps" | "organizations"
    >;
    creditBalance: CreditBalanceService;
    announcer: BillingLifecycleAnnouncerService | undefined;
    alerts: Pick<BillingUsageNoticeService, "sendSlackCreditsPayment"> | undefined;
    failed: StripeWebhookComposition["creditsFailed"];
  }): {
    creditWebhook: CreditPurchaseWebhookService;
    autoTopUp: CreditAutoTopUpService | undefined;
  } {
    let autoTopUp: CreditAutoTopUpService | undefined;
    const creditWebhook = CreditPurchaseWebhookService.create({
      purchases: repositories.creditPurchases,
      payments: stripe.channels.payments,
      ...(announcer ? { announcer } : {}),
      ...(alerts ? { alerts } : {}),
      ...(failed
        ? {
            failedPayments: CreditPaymentFailedNoticeService.create({
              notices: repositories.creditPaymentFailureNotices,
              organizations: repositories.organizations,
              ...failed,
            }),
          }
        : {}),
      autoTopUp: () => autoTopUp,
    });
    const released = credits?.autoTopUpReleased;
    if (!isSaas || !credits || !released) return { creditWebhook, autoTopUp };
    const { autoTopUpMail } = credits;
    const mail = autoTopUpMail
      ? CreditAutoTopUpMailService.create({
          organizations: repositories.organizations,
          emails: autoTopUpMail.emails,
          ...(autoTopUpMail.billingMembers ? { billingMembers: autoTopUpMail.billingMembers } : {}),
        })
      : void 0;
    autoTopUp = CreditAutoTopUpService.create({
      agreements: repositories.autoTopUps,
      released,
      balance: (input) => creditBalance.getBalance(input),
      invoices: stripe.channels.invoices,
      payments: stripe.channels.payments,
      recordTopUp: (input) => creditWebhook.recordAutoTopUp(input),
      mail: async (input) => mail?.send(input),
      ...(alerts ? { alerts } : {}),
      publicBaseUrl: credits.publicBaseUrl,
    });
    return { creditWebhook, autoTopUp };
  }

  /** A deployment that composed no Stripe callback: every delivery answers 404. */
  static #undispatchedWebhook(): StripeWebhookReceiptService {
    return StripeWebhookReceiptService.create({
      dispatchesEvents: () => false,
      hasSigningSecret: () => false,
      isLiveMode: () => false,
      constructEvent: () => {
        throw new Error("No Stripe callback is composed");
      },
      handOff: () => Promise.reject(new Error("No Stripe callback is composed")),
      handleEvent: () => Promise.reject(new Error("No Stripe callback is composed")),
    });
  }

  /** Main's `createSubscriptionRouter` services: customers, subscriptions and seat checkouts. */
  static #composeSubscriptions({
    subscription,
    credits,
    stripe,
    nodeEnvironment,
    repositories,
    seatsInUse,
  }: {
    subscription: SubscriptionComposition;
    credits: CreditsComposition;
    stripe: Pick<BillingStripe, "channels">;
    nodeEnvironment: string | undefined;
    seatsInUse: SeatsInUseCounter & DevelopersInUseCounter;
    repositories: Pick<
      BillingRepositories,
      "subscriptions" | "organizations" | "seatEventSubscriptions" | "blockedSeatChanges"
    >;
  }): SubscriptionDoor {
    const catalogue = BillingPriceCatalogue.create(
      getStripeEnvironmentFromNodeEnv(nodeEnvironment),
    );
    const { prices } = catalogue;
    const stripeErrors = StripeErrorTranslatorService.create();
    const { customers, subscriptions: stripeSubscriptions } = stripe.channels;
    const seatEventService = SeatEventSubscriptionService.create({
      stripeSubscriptions,
      subscriptions: repositories.seatEventSubscriptions,
      abandoned: subscription.facts,
      prices,
      customerCurrency: StripeCustomerCurrencyService.create({ customers, stripeErrors }),
      duplicates: subscription.duplicates ?? NO_DUPLICATE_SUBSCRIPTION_ALERTS,
    });
    const customerService = CustomerService.create({
      customers,
      organizations: repositories.organizations,
    });
    const subscriptions = BillingSubscriptionService.create({
      repository: repositories.subscriptions,
      organizationRepository: repositories.organizations,
      stripeSubscriptions,
      stripeInvoices: stripe.channels.invoices,
      itemCalculator: SubscriptionItemCalculatorService.create(prices),
      seatEventService,
      notifier: subscription.notifier,
      stripeErrors,
      seatsInUse,
    });
    const { released } = credits;
    return {
      customers: customerService,
      billedCurrency: BilledCurrencyService.create({
        customers,
        organizations: repositories.organizations,
        stripeErrors,
      }),
      // Only a deployment with a subscription door is LangWatch Cloud with Stripe composed.
      credits: CreditCheckoutService.create({
        availability: {
          isSaas: true,
          isReleased: released ?? NOT_RELEASED,
          isAutoTopUpReleased: credits.autoTopUpReleased ?? NOT_RELEASED,
        },
        customers: customerService,
        customerCurrency: StripeCustomerCurrencyService.create({ customers, stripeErrors }),
        payments: stripe.channels.payments,
        publicBaseUrl: credits.publicBaseUrl,
      }),
      subscriptions,
      seatPurchases: SeatPurchaseService.create({
        seats: seatEventService,
        stripeSubscriptions,
        stripeInvoices: stripe.channels.invoices,
        subscriptions: repositories.seatEventSubscriptions,
        pricingModel: (organizationId) =>
          repositories.organizations.findPricingModel(organizationId),
        openCheckout: async ({ customerEmail, ...checkout }) =>
          subscriptions.createSeatCheckout({
            ...checkout,
            customerId: await customerService.getOrCreateCustomerId({
              user: { email: customerEmail },
              organizationId: checkout.organizationId,
            }),
          }),
      }),
      seatLines: SeatLineRepairService.create({
        stripeSubscriptions,
        subscriptions: repositories.seatEventSubscriptions,
        prices,
      }),
      seatInvoices: SeatInvoiceExpiryService.create({ stripeInvoices: stripe.channels.invoices }),
      blockedSeatChanges: subscription.fixedMail
        ? BlockedSeatChangeService.create({
            changes: repositories.blockedSeatChanges,
            organizations: repositories.organizations,
            quote: (input) => seatEventService.quoteAddedSeats(input),
            emails: subscription.fixedMail.emails,
            publicBaseUrl: subscription.fixedMail.publicBaseUrl,
          })
        : void 0,
      seatEvents: seatEventService,
      developerSeats: DeveloperSeatService.create({
        stripeSubscriptions,
        subscriptions: repositories.seatEventSubscriptions,
        prices,
        unitAmountOf: (priceId) => stripePricesFile.prices[priceId]?.unitAmount ?? null,
        seatsInUse,
      }),
      retentionStorage: RetentionStorageBillingService.create({
        subscriptions: repositories.seatEventSubscriptions,
        stripeSubscriptions,
        meters: stripe.channels.meters,
        prices,
        isMeterProvisioned: catalogue.meters.RETENTION_STORAGE_GB !== undefined,
      }),
    };
  }

  /** The subscription door, or not found where main mounted no subscription router. */
  get #subscriptionDoor(): SubscriptionDoor {
    if (!this.#subscriptions) {
      throw new NotFoundError("not_found", {
        resource: "Subscription service",
        id: "this deployment",
      });
    }
    return this.#subscriptions;
  }

  async getOrCreateCustomerId(input: {
    user: BillingSubscriber;
    organizationId: string;
  }): Promise<string> {
    return this.#subscriptionDoor.customers.getOrCreateCustomerId(input);
  }

  async updateSubscriptionItems(input: {
    organizationId: string;
    plan: SubscribablePlan;
    upgradeMembers: boolean;
    upgradeTraces: boolean;
    totalMembers: number;
    totalTraces: number;
    quotedAt?: number;
    /** Who asked and what for, kept when the change is refused for two live subscriptions. */
    requestedBy?: { userId: string; attempt?: BlockedSeatChangeAttempt };
  }): Promise<{ success: boolean }> {
    const { requestedBy, ...items } = input;
    await this.#paymentRecovery?.assertSeatsNotHeld({
      organizationId: items.organizationId,
      // The seat drawer always sends upgradeMembers; only more seats than today are held.
      adding: () => this.#addsSeats({ ...items, newTotalSeats: items.totalMembers }),
    });
    try {
      return await this.#subscriptionDoor.subscriptions.updateSubscriptionItems(items);
    } catch (error) {
      if (requestedBy && error instanceof AmbiguousSubscriptionError) {
        await this.#keepRefusedChange({ items, requestedBy }).catch((recordError: unknown) =>
          logger.error(
            { error: recordError, organizationId: items.organizationId },
            "Refused seat change not kept",
          ),
        );
      }
      throw error;
    }
  }

  async #keepRefusedChange({
    items,
    requestedBy,
  }: {
    items: { organizationId: string; upgradeMembers: boolean; totalMembers: number };
    requestedBy: { userId: string; attempt?: BlockedSeatChangeAttempt };
  }): Promise<void> {
    if (!items.upgradeMembers) return;
    const billed = await this.#subscriptionDoor.seatEvents.billedSeats(items.organizationId);
    const seats = items.totalMembers - billed;
    // Fewer seats, or as many, buy nothing, so there is no price to email the admin later.
    if (seats <= 0) return;
    await this.recordBlockedSeatChange({
      organizationId: items.organizationId,
      userId: requestedBy.userId,
      attempt: requestedBy.attempt ?? { kind: "seat_purchase", seats },
      seats,
    });
  }

  async #addsSeats(input: { organizationId: string; newTotalSeats: number }): Promise<boolean> {
    const current = await this.#subscriptionDoor.subscriptions.findLastNonCancelledSubscription(
      input.organizationId,
    );
    return input.newTotalSeats > (current?.maxMembers ?? 0);
  }

  async createOrUpdateSubscription(input: {
    organizationId: string;
    baseUrl: string;
    plan: SubscribablePlan;
    membersToAdd?: number;
    tracesToAdd?: number;
    customerId: string;
    currency?: Currency;
    billingInterval?: SubscriptionBillingInterval;
    startedByUserId?: string;
    retentionDays?: number;
  }): Promise<{ url: string | null }> {
    return this.#subscriptionDoor.subscriptions.createOrUpdateSubscription(input);
  }

  async createBillingPortalSession(input: {
    customerId: string;
    baseUrl: string;
    organizationId: string;
  }): Promise<{ url: string }> {
    return this.#subscriptionDoor.subscriptions.createBillingPortalSession(input);
  }

  async findLastNonCancelledSubscription(input: { organizationId: string }): Promise<unknown> {
    return this.#subscriptionDoor.subscriptions.findLastNonCancelledSubscription(
      input.organizationId,
    );
  }

  async previewProration(input: {
    organizationId: string;
    newTotalSeats: number;
  }): Promise<unknown> {
    await this.#paymentRecovery?.assertSeatsNotHeld({
      organizationId: input.organizationId,
      adding: () => this.#addsSeats(input),
    });
    return this.#subscriptionDoor.subscriptions.previewProration(input);
  }

  async developerSeats(input: { organizationId: string }): Promise<DeveloperSeats> {
    return this.#subscriptionDoor.developerSeats.developerSeats(input);
  }

  async previewDeveloperSeats(input: {
    organizationId: string;
    quantity: number;
  }): Promise<DeveloperSeatQuote> {
    return this.#subscriptionDoor.developerSeats.previewDeveloperSeats(input);
  }

  async setDeveloperSeats(input: {
    organizationId: string;
    quantity: number;
    quotedAt?: number;
  }): Promise<{ success: boolean }> {
    const developerSeats = this.#subscriptionDoor.developerSeats;
    await this.#paymentRecovery?.assertSeatsNotHeld({
      organizationId: input.organizationId,
      adding: async () => input.quantity > (await developerSeats.developerSeats(input)).quantity,
    });
    return developerSeats.setDeveloperSeats(input);
  }

  async notifyProspective(input: {
    organizationId: string;
    plan: SubscribablePlan;
    customerName?: string;
    customerEmail?: string;
    note?: string;
    /** The caller's own address; an account without one is refused by name. */
    actorEmail: string | null;
  }): Promise<unknown> {
    return this.#subscriptionDoor.subscriptions.notifyProspective(input);
  }

  async createSeatCheckout(input: {
    organizationId: string;
    baseUrl: string;
    membersToAdd: number;
    currency?: Currency;
    billingInterval?: SubscriptionBillingInterval;
    customerEmail: string | null;
    retentionDays?: number;
  }): Promise<{ url: string | null; subscriptionId: string }> {
    const { customerEmail, ...checkout } = input;
    const customerId = await this.getOrCreateCustomerId({
      user: { email: customerEmail },
      organizationId: input.organizationId,
    });
    return this.#subscriptionDoor.subscriptions.createSeatCheckout({ ...checkout, customerId });
  }

  /** What one more full seat costs; nothing to sell off Cloud or without a payment provider. */
  async seatOffer(input: { organizationId: string }): Promise<SeatOffer> {
    if (!this.#subscriptions) return { kind: "none" };
    return this.#subscriptions.seatPurchases.offer(input);
  }

  async addFullSeat(input: {
    organizationId: string;
    quotedAt?: number;
    baseUrl: string;
    successPath: string;
    customerEmail: string | null;
    purpose?: SeatPurchasePurpose;
  }): Promise<SeatPurchase> {
    await this.#paymentRecovery?.assertSeatsNotHeld({
      organizationId: input.organizationId,
      adding: () => Promise.resolve(true),
    });
    if (!this.#subscriptions) throw new SeatBillingUnavailableError();
    return this.#subscriptions.seatPurchases.addFullSeat(input);
  }

  async settleSeatPayment(input: {
    organizationId: string;
    payment: SeatPayment;
  }): Promise<{ status: SeatPaymentStatus }> {
    return this.#subscriptionDoor.seatPurchases.settle(input);
  }

  assertSubscriptionWriteAllowed(input: { writes: readonly SubscriptionWrite[] }): Promise<void> {
    return this.#livePlans.assertWriteAllowed(input);
  }

  /** Off Cloud, or where no payment provider is composed, nothing is billed for storage. */
  async recordRetentionStorage(input: RetentionStorageReport): Promise<RetentionStorageOutcome> {
    if (!this.#subscriptions) return { line: "skipped", reportedGbMonths: null };
    return this.#subscriptions.retentionStorage.record(input);
  }

  async listInvoices(input: { organizationId: string }): Promise<BillingDisplayInvoice[]> {
    return this.#subscriptionDoor.subscriptions.listInvoices(input);
  }

  /** Main's `EEWebhookService` behind the callback, over billing's own rows. */
  static #composeStripeWebhook({
    handOff,
    webhook,
    isSaas,
    stripe,
    nodeEnvironment,
    repositories,
    licensePaymentLinkId,
    connectedBilling,
    announcer,
    billingRoles,
    paymentRecovery,
    overPlan,
    duplicates,
    seatPurchases,
    creditWebhook,
  }: {
    /** Queues a verified delivery for the worker (ADR-003). */
    handOff: StripeEventHandOffService;
    /** Records credits purchases and hands auto top-up its events (ADR-250, ADR-253). */
    creditWebhook: CreditPurchaseWebhookService;
    /** Settles a paid seat invoice itself; absent where no subscription door is composed. */
    seatPurchases: Pick<SeatPurchaseService, "settle"> | undefined;
    paymentRecovery: PaymentRecoveryService | undefined;
    overPlan: OverPlanService | undefined;
    /** Ops hear about a second paid seat checkout; absent, nobody does. */
    duplicates: DuplicateSubscriptionAlerts | undefined;
    announcer: BillingLifecycleAnnouncerService | undefined;
    /** The Billing role a completed checkout hands its starter. */
    billingRoles: CheckoutBillingRoles | undefined;
    webhook: StripeWebhookComposition;
    isSaas: boolean;
    stripe: BillingStripe;
    nodeEnvironment: string | undefined;
    repositories: Pick<
      BillingRepositories,
      | "webhookSubscriptions"
      | "webhookOrganizations"
      | "licenseRenewalClaims"
      | "creditPurchases"
      | "organizations"
    >;
    licensePaymentLinkId: string | undefined;
    connectedBilling: ConnectedBillingService;
  }): StripeWebhookReceiptService {
    const prices = BillingPriceCatalogue.create(
      getStripeEnvironmentFromNodeEnv(nodeEnvironment),
    ).prices;
    const renewalIssuer = webhook.licenseRenewal;
    const licenseRenewal =
      licensePaymentLinkId && renewalIssuer
        ? LicenseRenewalService.create({
            licensePaymentLinkId,
            subscriptions: repositories.webhookSubscriptions,
            stripeSubscriptions: stripe.channels.subscriptions,
            claims: repositories.licenseRenewalClaims,
            issuer: renewalIssuer,
          })
        : undefined;
    const events = EEWebhookService.create({
      subscriptionRepository: repositories.webhookSubscriptions,
      organizationRepository: repositories.webhookOrganizations,
      stripeSubscriptions: stripe.channels.subscriptions,
      itemCalculator: SubscriptionItemCalculatorService.create(prices),
      licensePaymentLinkId,
      licenses: webhook.licenses,
      licensePurchaseHandler: webhook.licensePurchase,
      ...(licenseRenewal ? { licenseRenewal } : {}),
      host: webhook.host,
      connectedBilling,
      ...(billingRoles ? { billingRoles } : {}),
      ...(announcer ? { announcer } : {}),
      ...(paymentRecovery ? { recovery: paymentRecovery } : {}),
      ...(overPlan ? { overPlan } : {}),
      ...(duplicates ? { duplicates } : {}),
      ...(seatPurchases ? { seatPurchases } : {}),
      credits: creditWebhook,
      ...(webhook.stripeConsistencyDelayMs === undefined
        ? {}
        : { stripeConsistencyDelayMs: webhook.stripeConsistencyDelayMs }),
    });
    return StripeWebhookReceiptService.create({
      dispatchesEvents: () => isSaas,
      hasSigningSecret: () => stripe.channels.webhooks.isConfigured(),
      isLiveMode: () => stripe.channels.webhooks.isLiveMode(),
      constructEvent: (input) => stripe.channels.webhooks.constructEvent(input),
      handOff: (event) => handOff.handOff(event),
      handleEvent: (event) => events.handleEvent(event),
    });
  }

  /** Main mounted currency detection on LangWatch Cloud only; elsewhere the procedure is absent. */
  detectCurrency(request: CurrencyRequest): DetectedCurrency {
    if (!this.#isSaas) {
      throw new NotFoundError("not_found", {
        resource: "Currency detection",
        id: "this deployment",
      });
    }
    return CurrencyService.create().detect(request);
  }

  /** What the organization is billed in; none where no subscription is sold. */
  async billedCurrency({
    organizationId,
  }: {
    organizationId: string;
  }): Promise<{ currency: Currency | null }> {
    if (!this.#subscriptions) return { currency: null };
    const { type: planType } = await this.#subscriptionPlans.getActivePlan(organizationId);
    const billed = await this.#subscriptions.billedCurrency.getBilledCurrency({
      organizationId,
      planType,
    });
    return { currency: billed.kind === "fixed" ? billed.currency : null };
  }

  receiveStripeWebhook(input: {
    rawBody: Uint8Array;
    signature: string | undefined;
  }): Promise<{ received: true }> {
    return this.#stripeWebhook.receiveStripeWebhook(input);
  }

  /** The worker's handling of one queued Stripe event; an error result is retried. */
  processStripeEvent(input: { event: Stripe.Event }): Promise<HandleEventResult> {
    return this.#stripeWebhook.processStripeEvent(input);
  }

  /** Binds the Stripe callback's queue sender. */
  connectStripeEventHandOff(sender: EventingCommandSender<ProcessStripeEventCommandData>): void {
    this.#stripeEventHandOff.connect(sender);
  }

  readonly #stripeWebhook: StripeWebhookReceiptService;
  readonly #stripeEventHandOff: StripeEventHandOffService;
  readonly #subscriptions: SubscriptionDoor | undefined;
  readonly #connected: ConnectedBilling | undefined;
  readonly #authorization: Pick<AuthzApi, "can">;
  readonly #overview: ConnectedBillingOverviewService;
  readonly #subscriptionPlans: SaaSPlanProviderService;
  readonly #isSaas: boolean;
  readonly #pricing: OrganizationPricingService;
  readonly #livePlans: LivePlanSlotService;
  readonly #reporting: BillingReportingPipeline;
  readonly #resourceLimitAlerts: ResourceLimitAlertService;
  readonly #lifecycle: BillingLifecycleAnnouncerService | undefined;
  readonly #paymentRecovery: PaymentRecoveryService | undefined;
  readonly #overPlan: OverPlanService | undefined;
  readonly #opsFacts: BillingOpsFactsService;
  readonly #creditBalance: CreditBalanceService;
  readonly #creditsReleased: CreditsReleased;
  readonly #readStrictRelease: ReadCreditRelease;
  readonly #operatorAlerts: OperatorAlerts | undefined;
  readonly #autoTopUp: CreditAutoTopUpService | undefined;
  #autoTopUpChecks: EventingCommandSender<CheckAutoTopUpCommandData> | undefined;

  private constructor({
    autoTopUp,
    opsFacts,
    creditBalance,
    creditsReleased,
    readStrictRelease,
    operatorAlerts,
    paymentRecovery,
    overPlan,
    stripeWebhook,
    stripeEventHandOff,
    subscriptions,
    connected,
    authorization,
    overview,
    subscriptionPlans,
    isSaas,
    pricing,
    livePlans,
    reporting,
    resourceLimitAlerts,
    lifecycle,
  }: {
    /** The ops reads of subscriptions and prices; each refuses off LangWatch Cloud. */
    opsFacts: BillingOpsFactsService;
    /** Prepaid credits' balance, payer and Credits box (ADR-250). */
    creditBalance: CreditBalanceService;
    /** The release flag read buying shares; the box is available only where it answers true. */
    creditsReleased: CreditsReleased;
    readStrictRelease: ReadCreditRelease;
    operatorAlerts: OperatorAlerts | undefined;
    /** Auto top-up (ADR-253); absent off LangWatch Cloud, without Stripe or its flag binding. */
    autoTopUp: CreditAutoTopUpService | undefined;
    paymentRecovery: PaymentRecoveryService | undefined;
    /** The over-plan state; absent off LangWatch Cloud, where no plan carries it. */
    overPlan: OverPlanService | undefined;
    lifecycle: BillingLifecycleAnnouncerService | undefined;
    stripeWebhook: StripeWebhookReceiptService;
    stripeEventHandOff: StripeEventHandOffService;
    subscriptions: SubscriptionDoor | undefined;
    connected: ConnectedBilling | undefined;
    authorization: Pick<AuthzApi, "can">;
    overview: ConnectedBillingOverviewService;
    subscriptionPlans: SaaSPlanProviderService;
    isSaas: boolean;
    pricing: OrganizationPricingService;
    livePlans: LivePlanSlotService;
    reporting: BillingReportingPipeline;
    resourceLimitAlerts: ResourceLimitAlertService;
  }) {
    this.#stripeWebhook = stripeWebhook;
    this.#stripeEventHandOff = stripeEventHandOff;
    this.#subscriptions = subscriptions;
    this.#connected = connected;
    this.#authorization = authorization;
    this.#overview = overview;
    this.#subscriptionPlans = subscriptionPlans;
    this.#isSaas = isSaas;
    this.#pricing = pricing;
    this.#livePlans = livePlans;
    this.#reporting = reporting;
    this.#resourceLimitAlerts = resourceLimitAlerts;
    this.#lifecycle = lifecycle;
    this.#paymentRecovery = paymentRecovery;
    this.#overPlan = overPlan;
    this.#opsFacts = opsFacts;
    this.#creditBalance = creditBalance;
    this.#creditsReleased = creditsReleased;
    this.#readStrictRelease = readStrictRelease;
    this.#operatorAlerts = operatorAlerts;
    this.#autoTopUp = autoTopUp;
  }

  getOrganizationBillingFacts(input: {
    organizationId: string;
  }): Promise<OrganizationBillingFacts> {
    return this.#opsFacts.getOrganizationBillingFacts(input);
  }

  findSubscriptionCounts({
    since,
    until,
  }: {
    since: number;
    until: number;
  }): Promise<BillingSubscriptionCount[]> {
    return this.#opsFacts.findSubscriptionCounts({
      since: Temporal.Instant.fromEpochMilliseconds(since),
      until: Temporal.Instant.fromEpochMilliseconds(until),
    });
  }

  findActiveGrowthPlans(): Promise<BillingGrowthPlanFact[]> {
    return this.#opsFacts.findActiveGrowthPlans();
  }

  findActiveSubscriptions(input: {
    organizationId: string;
  }): Promise<readonly ActiveSubscriptionFact[]> {
    return this.#opsFacts.findActiveSubscriptions(input);
  }

  findStripePriceFacts(): Promise<BillingStripePriceFact[]> {
    return this.#opsFacts.findStripePriceFacts();
  }

  /** Who pays for a billable Strict check (ADR-250); a failed balance read is never free. */
  getCreditPayer(input: { organizationId: string }): Promise<CreditPayerRead> {
    return this.#creditBalance.getCreditPayer(input);
  }

  /** Who pays for an API call to LangWatch models (ADR-252); off LangWatch Cloud, the licence. */
  async getModelCallPayer(input: { organizationId: string }): Promise<ModelCallPayerRead> {
    if (!this.#isSaas) return { payer: "licence", balanceNanoUsd: null, hasPurchased: false };
    return this.#creditBalance.getModelCallPayer(input);
  }

  /** The one credits ran out email, when routing found nobody paying (ADR-250 decision 7). */
  noticeCreditsRanOut(input: { organizationId: string }): Promise<void> {
    return this.#creditBalance.noticeRanOut(input);
  }

  async noticePiiFinancingCapReached(input: PiiFinancingCapNotice): Promise<boolean> {
    return (await this.#operatorAlerts?.sendSlackPiiFinancingCap(input)) ?? false;
  }

  async noticePiiChecksMaximum(input: PiiChecksMaximumNotice): Promise<boolean> {
    return (await this.#operatorAlerts?.sendSlackPiiChecksMaximum(input)) ?? false;
  }

  async getPiiChargeability(input: { organizationId: string }): Promise<PiiChargeability> {
    const creditRelease = await this.#readStrictRelease(input);
    return this.#creditBalance.getPiiChargeability({ ...input, creditRelease });
  }

  noticePiiNotChargeable(input: { organizationId: string }): Promise<void> {
    return this.#resourceLimitAlerts.notifyPiiNotChargeable(input);
  }

  /**
   * The Credits box on Plan & billing (ADR-250), available on LangWatch Cloud with the release
   * flag on. `request` decides the currency where no Growth plan names one.
   */
  async creditsSummary({
    organizationId,
    request,
  }: {
    organizationId: string;
    request?: CurrencyRequest;
  }): Promise<CreditsSummary> {
    const released = this.#isSaas && (await this.#creditsReleased({ organizationId }));
    // Auto top-up is a row of the box: a failed read hides it, never the balance and history.
    const autoTopUp = await this.#autoTopUpView({ organizationId, released }).catch(
      (error: unknown) => {
        logger.error(
          { error, organizationId },
          "Auto top-up view unreadable; Credits box without it",
        );
        return undefined;
      },
    );
    return this.#creditBalance.summary({
      organizationId,
      available: released,
      ...(request === undefined ? {} : { request }),
      ...(autoTopUp ? { autoTopUp } : {}),
    });
  }

  async #autoTopUpView({
    organizationId,
    released,
  }: {
    organizationId: string;
    released: boolean;
  }): Promise<AutoTopUpView | undefined> {
    return this.#autoTopUp?.view({
      organizationId,
      offered: released && (await this.#autoTopUpReleased({ organizationId })),
    });
  }

  /** Whether auto top-up is offered and charges for the organisation (ADR-253 decision 14). */
  #autoTopUpReleased({ organizationId }: { organizationId: string }): Promise<boolean> {
    return this.#autoTopUp?.released({ organizationId }) ?? Promise.resolve(false);
  }

  /** After billable spend: one auto top-up when the balance is under the threshold (ADR-253). */
  async checkAutoTopUp(input: { organizationId: string }): Promise<void> {
    await this.#autoTopUp?.check(input);
  }

  /** Binds the sender gateway's credit-paid spend queues a check through. */
  connectAutoTopUpChecks(sender: EventingCommandSender<CheckAutoTopUpCommandData>): void {
    this.#autoTopUpChecks = sender;
  }

  /** The bound check sender; throws before registration bound it. */
  getAutoTopUpCheckSender(): EventingCommandSender<CheckAutoTopUpCommandData> {
    if (!this.#autoTopUpChecks) {
      throw new Error("Auto top-up checks cannot be queued before registration");
    }
    return this.#autoTopUpChecks;
  }

  /** The quarter-hourly auto top-up sweep: unconfirmed top-ups voided, pay links mailed, unanswered ones driven. */
  async sweepAutoTopUp(): Promise<{
    voided: number;
    driven: number;
    mailed: number;
    failed: number;
  }> {
    return (await this.#autoTopUp?.sweep()) ?? { voided: 0, driven: 0, mailed: 0, failed: 0 };
  }

  /** Turns auto top-up off for the organisation, by the person asking (ADR-253 decision 10). */
  async turnOffAutoTopUp(input: {
    organizationId: string;
    byUserId: string | null;
  }): Promise<AutoTopUpTurnOffResult> {
    if (!this.#autoTopUp) return { status: "never" };
    return this.#autoTopUp.turnOff(input);
  }

  /** Opens the one-off credits checkout (ADR-250); off LangWatch Cloud credits are not sold. */
  async buyCredits(input: {
    organizationId: string;
    amountUsd: number;
    currency?: Currency;
    returnTo?: CreditReturnTo;
    customerEmail: string | null;
    purchasedByUserId?: string;
    autoTopUp?: AutoTopUpRequest;
  }): Promise<CreditsCheckout> {
    if (!this.#isSaas) throw new CreditsUnavailableError({ reason: "not_cloud" });
    return this.#subscriptionDoor.credits.buy(input);
  }

  notifyResourceLimitReached(input: ResourceLimitNotifierInput): Promise<void> {
    return this.#resourceLimitAlerts.notifyResourceLimitReached(input);
  }

  notifySalesOfSeatRequest(input: {
    organizationId: string;
    organizationName: string;
    plan: string;
    seats: number;
    requestedSeats: number;
  }): Promise<{ sent: boolean }> {
    return this.#resourceLimitAlerts.notifySalesOfSeatRequest(input);
  }

  getPricingModel(input: {
    organizationId: string;
  }): Promise<{ pricingModel: BillingPricingModel | null }> {
    return this.#pricing.getPricingModel(input);
  }

  /** The pipeline `billing_lifecycle` registers, composed once by {@link create}. */
  lifecyclePipeline(): BillingLifecyclePipeline {
    if (!this.#lifecycle) {
      throw new Error("This billing app was composed without a lifecycle pipeline");
    }

    return this.#lifecycle.pipeline;
  }

  /** The usage-billing catch-up for one organization, for its hand-run task (ADR-174 decision 17). */
  async catchUpUsageBilling({
    organizationId,
    isDryRun = false,
  }: {
    organizationId: string;
    isDryRun?: boolean;
  }): Promise<{ usageBilled: boolean }> {
    if (!this.#lifecycle) {
      throw new Error("This billing app was composed without a lifecycle pipeline");
    }
    return this.#lifecycle.usageBillingCaughtUp({ organizationId, isDryRun });
  }

  /** The Customer.io plan resync for one organization, for the customer-io-plan-resync task. */
  async catchUpCustomerIoPlan({
    organizationId,
    isDryRun = false,
  }: {
    organizationId: string;
    isDryRun?: boolean;
  }): Promise<{ members: number }> {
    if (!this.#lifecycle) {
      throw new Error("This billing app was composed without a lifecycle pipeline");
    }
    return this.#lifecycle.customerIoPlanCaughtUp({ organizationId, isDryRun });
  }

  /** Records billing's pricing-model fact, for the tiered-free-to-seat-event hand-run task. */
  async pricingModelChanged(input: {
    organizationId: string;
    pricingModel: BillingPricingModel;
  }): Promise<void> {
    if (!this.#lifecycle) {
      throw new Error("This billing app was composed without a lifecycle pipeline");
    }
    await this.#lifecycle.pricingModelChanged(input);
  }

  /** Binds the connected_billing pipeline's senders; nothing to bind off the payment provider. */
  connectConnectedBillingCommands(commands: EventingCommands<ConnectedBillingPipeline>): void {
    this.#connected?.billing.connect(commands);
  }

  /** Binds the lifecycle pipeline's own senders. */
  connectLifecycleCommands(commands: EventingCommands<BillingLifecyclePipeline>): void {
    if (!this.#lifecycle) {
      throw new Error("This billing app was composed without a lifecycle pipeline");
    }
    this.#lifecycle.connect(commands);
  }

  /** The command-only pipeline `billing_reporting` registers, composed once by {@link assemble}. */
  reportingPipeline({
    participation,
  }: {
    participation: EventingParticipation;
  }): BillingReportingDefinition {
    return this.#reporting.buildProcessing({ participation });
  }

  /** Closes the roll-up's self re-dispatch over the registered sender. */
  connectReporting(
    reportUsageForMonth: EventingCommandSender<ReportUsageForMonthCommandData>,
  ): void {
    this.#reporting.connectSelfDispatch(async (data, options) => {
      await reportUsageForMonth.send(data, options);
    });
  }

  /** Prepaid credits over billing's purchases and the billable `pii_redaction` rows (ADR-250). */
  static #composeCreditBalance({
    repositories,
    facts,
    subscriptionPlans,
    credits,
    stripeSubscriptions,
    nodeEnvironment,
  }: {
    repositories: Pick<
      BillingRepositories,
      "creditPurchases" | "gatewaySpend" | "reportOrganizations" | "organizations" | "autoTopUps"
    >;
    facts: ConnectedCustomerFactsService;
    subscriptionPlans: SaaSPlanProviderService;
    credits: CreditsComposition | undefined;
    stripeSubscriptions: StripeSubscriptionsChannel | undefined;
    nodeEnvironment: string | undefined;
  }): CreditBalanceService {
    const { creditPurchases, gatewaySpend, reportOrganizations } = repositories;
    const ranOut =
      credits?.ranOut && credits.released
        ? CreditsRanOutNoticeService.create({
            purchases: creditPurchases,
            organizations: repositories.organizations,
            ...(credits.ranOut.billingMembers
              ? { billingMembers: credits.ranOut.billingMembers }
              : {}),
            emails: credits.ranOut.emails,
            released: credits.released,
            publicBaseUrl: credits.publicBaseUrl,
            autoTopUpOn: async ({ organizationId }) => {
              const released = await credits.autoTopUpReleased?.({ organizationId });
              if (!released) return false;
              const [newest] = await repositories.autoTopUps.findAgreements({ organizationId });
              return newest !== undefined && newest.status !== "ended";
            },
          })
        : void 0;
    return CreditBalanceService.create({
      ...(ranOut ? { ranOut: (input) => ranOut.noticeIfDue(input) } : {}),
      findPurchases: (input) => creditPurchases.findByOrganization(input),
      isSpendSourceAvailable: () => gatewaySpend.isSpendSourceAvailable(),
      listProjectIds: ({ organizationId }) => facts.findProjectIds(organizationId),
      findPiiRedactionModelAcceptedAtMs: (input) =>
        reportOrganizations.findPiiRedactionModelAcceptedAtMs(input),
      findSpendSumsByRequestType: (input) => gatewaySpend.findSpendSumsByRequestType(input),
      getOrganizationForBilling: (organizationId) =>
        reportOrganizations.getOrganizationForBilling(organizationId),
      findPiiPriceLine: async ({ stripeCustomerId, atMs }) => {
        if (stripeSubscriptions === void 0) return { carried: false };
        const { prices } = BillingPriceCatalogue.create(
          getStripeEnvironmentFromNodeEnv(nodeEnvironment),
        );
        return priceLineOf({
          subscriptions: await stripeSubscriptions.listCustomerSubscriptions({
            customerId: stripeCustomerId,
          }),
          prices: usagePriceNames(GROWTH_PII_REDACTION_PRICE_NAMES).map((priceName) => ({
            priceName,
            priceId: prices[priceName],
          })),
          billingMonth: billingMonthOf({ now: Temporal.Instant.fromEpochMilliseconds(atMs) }),
        });
      },
      getActivePlan: (organizationId) => subscriptionPlans.getActivePlan(organizationId),
      detectCurrency: (request) => CurrencyService.create().detect(request).currency,
    });
  }

  static #composeReporting({
    repositories,
    peers,
    facts,
    creditBalance,
    usageWarnings,
    usageReporting,
    nodeEnvironment,
    stripeSubscriptions,
  }: {
    repositories: Pick<
      BillingRepositories,
      "checkpoints" | "reportOrganizations" | "organizationCache" | "gatewaySpend"
    >;
    peers: Pick<ConnectedBillingPeers, "licensing">;
    facts: ConnectedCustomerFactsService;
    /** The credit-paid part of a PII window, subtracted before the meter is sent. */
    creditBalance: CreditBalanceService;
    usageWarnings: UsageWarningService;
    usageReporting: (() => UsageReportingService) | undefined;
    nodeEnvironment: string | undefined;
    /** Absent where no Stripe key is held: nothing reports there, so the PII month waits. */
    stripeSubscriptions: StripeSubscriptionsChannel | undefined;
  }): BillingReportingPipeline {
    const projects = {
      findProjectIds: (organizationId: string) => facts.findProjectIds(organizationId),
    };
    const instantEvalSpend = InstantEvalSpendQueryService.create({
      isSpendSourceAvailable: () => repositories.gatewaySpend.isSpendSourceAvailable(),
      listProjectIds: ({ organizationId }) => projects.findProjectIds(organizationId),
      sumSpendNanoUsdByRequestType: (input) =>
        repositories.gatewaySpend.sumSpendNanoUsdByRequestType(input),
      findCreditSpendInWindow: (input) => creditBalance.findCreditSpendInWindow(input),
    });
    const piiRedactionSpend = PiiRedactionSpendQueryService.create({
      isSpendSourceAvailable: () => repositories.gatewaySpend.isSpendSourceAvailable(),
      listProjectIds: ({ organizationId }) => projects.findProjectIds(organizationId),
      findPiiRedactionModelAcceptedAtMs: (input) =>
        repositories.reportOrganizations.findPiiRedactionModelAcceptedAtMs(input),
      sumSpendNanoUsdByRequestType: (input) =>
        repositories.gatewaySpend.sumSpendNanoUsdByRequestType(input),
      findCreditSpendInWindow: (input) => creditBalance.findCreditSpendInWindow(input),
    });
    const catalogue = () =>
      BillingPriceCatalogue.create(getStripeEnvironmentFromNodeEnv(nodeEnvironment));
    const meters = () => catalogue().meters;
    const ceiling = ConnectedUsageCeilingService.create({
      licensing: peers.licensing,
      gateway: repositories.gatewaySpend,
      projects,
    });
    let reporter: UsageReportingService | undefined;

    return BillingReportingPipeline.create({
      usageWarnings,
      organizations: repositories.reportOrganizations,
      billingCheckpoints: repositories.checkpoints,
      getUsageReportingService: () => (reporter ??= usageReporting?.()),
      queryInstantEvalSpendTotal: (input) => instantEvalSpend.queryInstantEvalSpendTotal(input),
      isInstantEvalMeterProvisioned: () => meters().INSTANT_EVAL_USD !== undefined,
      queryPiiRedactionSpendTotal: (input) => piiRedactionSpend.queryPiiRedactionSpendTotal(input),
      isPiiRedactionMeterProvisioned: () => meters().PII_REDACTION_USD !== undefined,
      subscriptionPriceLine: async ({ stripeCustomerId, prices, billingMonth }) =>
        stripeSubscriptions === void 0
          ? { carried: false }
          : priceLineOf({
              subscriptions: await stripeSubscriptions.listCustomerSubscriptions({
                customerId: stripeCustomerId,
              }),
              prices: prices.map((priceName) => ({
                priceName,
                priceId: catalogue().prices[priceName],
              })),
              billingMonth,
            }),
      organizationCache: repositories.organizationCache,
      errorReporter: BillingErrorReporterService.create(),
      connectedUsageCeiling: async (input) => {
        const answer = await ceiling.getRemaining(input);
        return answer.kind === "capped" ? answer.remainingUnits : null;
      },
    });
  }

  /** Main's composite recomputed `overrideAddingLimitations` from the impersonator. */
  async getActiveSubscriptionPlan({
    organizationId,
    user,
  }: SubscriptionPlanInput): Promise<PlanInfo> {
    const plan = await this.#subscriptionPlans.getActivePlan(organizationId);
    const impersonatorId = user?.impersonator?.id;
    const state =
      plan.free && this.#overPlan ? await this.#overPlan.getState({ organizationId }) : undefined;

    return {
      ...plan,
      ...(state?.kind === "over_plan" ? { overPlan: state.overPlan } : {}),
      overrideAddingLimitations:
        !!impersonatorId &&
        (await this.#authorization.can({
          principal: { type: "user", id: impersonatorId },
          permission: "ops:view",
          scope: { type: "platform" },
        })),
    };
  }

  async getConnectedBillingOverview(
    input: { organizationId: string },
    staff: BillingStaff,
  ): Promise<ConnectedBillingOverview> {
    if (!this.#isSaas) throw new ConnectedBillingUnavailableError();
    await this.#record({
      staff,
      action: "connectedBilling.get",
      args: { organizationId: input.organizationId },
      organizationId: input.organizationId,
    });
    return this.#overview.getOverview(input);
  }

  async onboardConnectedCustomer(
    input: ConnectedOnboardRequest,
    staff: BillingStaff,
  ): Promise<ConnectedBillingAccountView> {
    const account = await this.#connectedBilling().billing.onboard({
      ...input,
      termStartsAt: Temporal.Instant.from(input.termStartsAt),
      termEndsAt: Temporal.Instant.from(input.termEndsAt),
      operatorId: staff.id,
    });
    // Onboarding opens the account and its usage subscription, which the meter's rule reads.
    await this.#lifecycle?.usageBillingChanged({ organizationId: input.organizationId });
    await this.#record({
      staff,
      action: "connectedBilling.onboard",
      args: {
        organizationId: input.organizationId,
        seats: input.seats,
        commitUsdCents: input.commitUsdCents,
        termEndsAt: input.termEndsAt,
      },
      organizationId: input.organizationId,
    });
    return this.#overview.viewAccount(account);
  }

  async addConnectedCommit(
    input: ConnectedAddCommitRequest,
    staff: BillingStaff,
  ): Promise<ConnectedCreditGrantView> {
    const grant = await this.#connectedBilling().billing.addCommit({
      ...input,
      operatorId: staff.id,
    });
    await this.#record({
      staff,
      action: "connectedBilling.addCommit",
      args: { organizationId: input.organizationId, amountUsdCents: input.amountUsdCents },
      organizationId: input.organizationId,
    });
    return this.#overview.viewCreditGrant(grant);
  }

  async renewConnectedTerm(
    input: ConnectedRenewRequest,
    staff: BillingStaff,
  ): Promise<ConnectedBillingAccountView> {
    const account = await this.#connectedBilling().billing.renew({
      ...input,
      termStartsAt: Temporal.Instant.from(input.termStartsAt),
      termEndsAt: Temporal.Instant.from(input.termEndsAt),
      operatorId: staff.id,
    });
    await this.#record({
      staff,
      action: "connectedBilling.renew",
      args: {
        organizationId: input.organizationId,
        commitUsdCents: input.commitUsdCents,
        termEndsAt: input.termEndsAt,
      },
      organizationId: input.organizationId,
    });
    return this.#overview.viewAccount(account);
  }

  async completeConnectedRenewalIfDue(
    input: { organizationId: string },
    staff: BillingStaff,
  ): Promise<RenewalCompletion> {
    const outcome = await this.#connectedBilling().billing.completeRenewalIfDue(input);
    await this.#record({
      staff,
      action: "connectedBilling.completeRenewalIfDue",
      args: { organizationId: input.organizationId, outcome },
      organizationId: input.organizationId,
    });
    return outcome;
  }

  async markConnectedInvoicePaidOutOfBand(
    input: { stripeInvoiceId: string },
    staff: BillingStaff,
  ): Promise<void> {
    await this.#connectedBilling().billing.markPaidOutOfBand(input);
    await this.#audited().audited({
      tenantId: PLATFORM_TENANT_ID,
      userId: staff.id,
      action: "connectedBilling.markPaidOutOfBand",
      args: { stripeInvoiceId: input.stripeInvoiceId },
      targetKind: "invoice",
      targetId: input.stripeInvoiceId,
    });
  }

  async #record({
    staff,
    action,
    args,
    organizationId,
  }: {
    staff: BillingStaff;
    action: string;
    args: BillingAuditRecordedEventData["args"];
    organizationId: string;
  }): Promise<void> {
    await this.#audited().audited({
      tenantId: organizationId,
      userId: staff.id,
      action,
      args,
      targetKind: "organization",
      targetId: organizationId,
    });
  }

  /** Audit-log writes each admin console command's row from billing's fact (round 37 D3). */
  #audited(): BillingLifecycleAnnouncerService {
    if (!this.#lifecycle) {
      throw new Error("This billing app was composed without a lifecycle pipeline");
    }
    return this.#lifecycle;
  }

  /** Keeps a seat change refused with `subscription_ambiguous` for the admin who tried. */
  async recordBlockedSeatChange(input: {
    organizationId: string;
    userId: string;
    attempt: BlockedSeatChangeAttempt;
    seats: number;
  }): Promise<{ recorded: boolean }> {
    return { recorded: await this.#keepBlockedSeatChange(input) };
  }

  async #keepBlockedSeatChange(input: {
    organizationId: string;
    userId: string;
    attempt: BlockedSeatChangeAttempt;
    seats: number;
  }): Promise<boolean> {
    return (await this.#subscriptions?.blockedSeatChanges?.record(input)) ?? false;
  }

  /** A seat purchase Manage seats could not price for two live subscriptions; kept for its admin. */
  async recordBlockedSeatPurchase(input: {
    organizationId: string;
    seats: number;
    userId: string | undefined;
  }): Promise<{ recorded: boolean }> {
    if (!input.userId) return { recorded: false };
    const recorded = await this.#keepBlockedSeatChange({
      organizationId: input.organizationId,
      userId: input.userId,
      attempt: { kind: "seat_purchase", seats: input.seats },
      seats: input.seats,
    });
    return { recorded };
  }

  /** Emails each admin whose refused seat change can be finished now; nothing where not composed. */
  async noticeFixedBilling(): Promise<{ sent: number; waiting: number }> {
    const changes = this.#subscriptions?.blockedSeatChanges;
    return changes ? changes.noticeFixed() : { sent: 0, waiting: 0 };
  }

  /** Puts back seat lines Stripe refused to roll back; nothing where no subscription door is composed. */
  async repairSeatLines(): Promise<SeatLineRepairOutcome> {
    if (!this.#subscriptions) return { repaired: 0, pending: 0, failed: 0, flagged: 0 };
    return this.#subscriptions.seatLines.repairSeatLines();
  }

  /** Voids seat invoices left unpaid past their lifetime; nothing where no subscription door is composed. */
  async voidLapsedSeatInvoices(): Promise<SeatInvoiceExpiryOutcome> {
    if (!this.#subscriptions) return { voided: 0, failed: 0 };
    return this.#subscriptions.seatInvoices.voidLapsed();
  }

  /** Sends each open recovery case's notice that is due; nothing where recovery is not composed. */
  async sweepPaymentRecovery(): Promise<PaymentRecoverySweepOutcome> {
    // The over-plan marks end on the same hourly pass; a mark only records what the plan read
    // already answers, so a late end hides nothing.
    const overPlan = await this.#overPlan?.sweep();
    if (!this.#paymentRecovery) return { notified: 0, closed: 0, failed: overPlan?.failed ?? 0 };
    const recovery = await this.#paymentRecovery.sweep();
    return { ...recovery, failed: recovery.failed + (overPlan?.failed ?? 0) };
  }

  async paymentRecovery(input: { organizationId: string }): Promise<PaymentRecoverySummary> {
    if (!this.#paymentRecovery) return { state: "none" };
    return this.#paymentRecovery.summary(input);
  }

  async paymentRecoveryDetails(input: { organizationId: string }): Promise<PaymentRecoveryDetails> {
    if (!this.#paymentRecovery) {
      return {
        state: "none",
        startedAt: null,
        accessStopsAt: null,
        invoiceNumber: null,
        amountDue: null,
        currency: null,
        card: null,
      };
    }
    return this.#paymentRecovery.details(input);
  }

  async paymentRecoveryPayLink(input: { organizationId: string }): Promise<PaymentRecoveryPayLink> {
    if (!this.#paymentRecovery) {
      return { url: `${DEFAULT_PUBLIC_BASE_URL}/settings/subscription`, isFallback: true };
    }
    return this.#paymentRecovery.payLink(input);
  }

  /** Every row it reads and every invoice it raises is Cloud's: an install runs nothing. */
  async invoicePendingSeatChanges(): Promise<void> {
    if (!this.#isSaas) return;
    await this.#connectedBilling().seats.invoicePendingSeatChanges();
  }

  /** Every row it reads and every invoice it raises is Cloud's: an install runs nothing. */
  async runConnectedBillingTick(): Promise<void> {
    if (!this.#isSaas) return;
    await this.#connectedBilling().tick.run();
  }

  /** Off Cloud nothing is invoiced; on Cloud a missing payment key is a deployment fault. */
  #connectedBilling(): ConnectedBilling {
    if (this.#connected) return this.#connected;
    if (!this.#isSaas) throw new ConnectedBillingUnavailableError();

    throw new Error("Connected billing needs the payment provider's secret key.");
  }
}
