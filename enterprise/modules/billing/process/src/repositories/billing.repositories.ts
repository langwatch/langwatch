// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import type { BillingAccountFactsRepository } from "./billing-account-facts.repository.ts";
import type { BillingCheckpointRepository } from "./billing-checkpoint.repository.ts";
import type { BillingContractBudgetRepository } from "./billing-contract-budget.repository.ts";
import type { BillingGatewaySpendRepository } from "./billing-gateway-spend.repository.ts";
import type { BillingOrganizationCacheRepository } from "./billing-organization-cache.repository.ts";
import type { BillingProjectDirectoryRepository } from "./billing-project-directory.repository.ts";
import type { BillingReportOrganizationRepository } from "./billing-report-organization.repository.ts";
import type { BillingWebhookOrganizationRepository } from "./billing-webhook-organization.repository.ts";
import type { BillingWebhookSubscriptionRepository } from "./billing-webhook-subscription.repository.ts";
import type { BlockedSeatChangeRepository } from "./blocked-seat-change.repository.ts";
import type { ConnectedBillingRepository } from "./connected-billing.repository.ts";
import type { CreditAutoTopUpRepository } from "./credit-auto-top-up.repository.ts";
import type { CreditPaymentFailureNoticeRepository } from "./credit-payment-failure-notice.repository.ts";
import type { CreditPurchaseRepository } from "./credit-purchase.repository.ts";
import type { DuplicateSubscriptionsReportRepository } from "./duplicate-subscriptions-report.repository.ts";
import type { LicenseRenewalClaimRepository } from "./license-renewal-claim.repository.ts";
import type { OrganizationPricingRepository } from "./organization-pricing.repository.ts";
import type { OverPlanRepository } from "./over-plan.repository.ts";
import type { PaymentRecoveryRepository } from "./payment-recovery.repository.ts";
import type { SeatEventSubscriptionRepository } from "./seat-event-subscription.repository.ts";
import type { BillingSubscriptionRepository } from "./subscription.repository.ts";

/**
 * The rows the billing module owns, chosen once at boot.
 */
export interface BillingRepositories {
  /** Seat changes refused for two live subscriptions, until their admin is told. */
  readonly blockedSeatChanges: BlockedSeatChangeRepository;
  readonly checkpoints: BillingCheckpointRepository;
  readonly connectedBilling: ConnectedBillingRepository;
  /** Gateway's contract budget rows, through gateway's share (C3a D5, R40). */
  readonly contractBudgets: BillingContractBudgetRepository;
  /** Prepaid credits purchases, one per paid checkout (ADR-250). */
  readonly creditPurchases: CreditPurchaseRepository;
  /** Auto top-up agreements and their charges (ADR-253). */
  readonly autoTopUps: CreditAutoTopUpRepository;
  /** One failed credits payment email per checkout session (ADR-250 decision 14). */
  readonly creditPaymentFailureNotices: CreditPaymentFailureNoticeRepository;
  readonly duplicateSubscriptionsReports: DuplicateSubscriptionsReportRepository;
  /** Gateway's spend ledger, through gateway's share (round 37 D5). */
  readonly gatewaySpend: BillingGatewaySpendRepository;
  /** One renewed self-serve licence per paid Stripe invoice. */
  readonly licenseRenewalClaims: LicenseRenewalClaimRepository;
  readonly organizations: BillingAccountFactsRepository;
  readonly organizationCache: BillingOrganizationCacheRepository;
  readonly organizationPricing: OrganizationPricingRepository;
  /** The failed payment recovery columns on the Subscription row. */
  readonly paymentRecovery: PaymentRecoveryRepository;
  readonly overPlan: OverPlanRepository;
  /** Project's projects, through project's share (round 37 D5, R40). */
  readonly projects: BillingProjectDirectoryRepository;
  readonly reportOrganizations: BillingReportOrganizationRepository;
  readonly seatEventSubscriptions: SeatEventSubscriptionRepository;
  readonly subscriptions: BillingSubscriptionRepository;
  readonly webhookOrganizations: BillingWebhookOrganizationRepository;
  readonly webhookSubscriptions: BillingWebhookSubscriptionRepository;
}

/** The Postgres-backed billing rows: every row but the Redis cache and the ClickHouse ledger. */
export type BillingPostgresRepositories = Omit<
  BillingRepositories,
  "organizationCache" | "gatewaySpend"
>;
