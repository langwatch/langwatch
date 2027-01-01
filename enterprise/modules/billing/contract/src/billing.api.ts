// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise

import type { PlanInfo } from "@langwatch/enterprise-licensing-contract";
import { moduleApi } from "@langwatch/module";

import type {
  ActiveSubscriptionFact,
  BillingStripePriceFact,
  BillingGrowthPlanFact,
  BillingSubscriptionCount,
  OrganizationBillingFacts,
} from "./billing-ops-facts.ts";
import type {
  BillingPricingModel,
  ResourceLimitNotifierInput,
  SubscriptionPlanInput,
} from "./billing-types.ts";
import type { BlockedSeatChangeAttempt } from "./blocked-seat-change.ts";
import type {
  ConnectedAddCommitRequest,
  ConnectedBillingAccountView,
  ConnectedBillingOverview,
  ConnectedCreditGrantView,
  ConnectedOnboardRequest,
  ConnectedRenewRequest,
} from "./connected-billing.schemas.ts";
import type { RenewalCompletion } from "./connected-billing.ts";
import type { CreditPayerRead, ModelCallPayerRead } from "./credits.ts";
import type { RetentionStorageOutcome, RetentionStorageReport } from "./growth-seat-event.ts";
import type { SubscriptionWrite } from "./one-live-plan.ts";
import type { Currency } from "./pricing.ts";
import type {
  SeatPayment,
  SeatPaymentStatus,
  SeatPurchase,
  SeatPurchasePurpose,
} from "./seat-purchase.ts";
import type { SubscriptionBillingInterval } from "./subscription.trpc.ts";

/**
 * The staff member the platform door admitted for an admin console command: the
 * impersonator where one is borrowing a customer's session.
 */
export type BillingStaff = Readonly<{ id: string; email?: string | null | undefined }>;

/**
 * What the billing module answers other modules: invoice billing for a
 * connected self-hosted customer (ADR-156 section 7). Every operation refuses
 * off LangWatch Cloud, and where no payment provider is configured. The
 * admin console operations trust the platform door (Q43): staff only, writes need ops:manage.
 */
export interface BillingApi {
  /** The commercial state of one connected customer. */
  getConnectedBillingOverview(
    input: { organizationId: string },
    staff: BillingStaff,
  ): Promise<ConnectedBillingOverview>;
  /** Onboards a customer, or completes an onboarding that stopped halfway. */
  onboardConnectedCustomer(
    input: ConnectedOnboardRequest,
    staff: BillingStaff,
  ): Promise<ConnectedBillingAccountView>;
  /** Raises the commit mid-term: a second paid credit, and the budget with it. */
  addConnectedCommit(
    input: ConnectedAddCommitRequest,
    staff: BillingStaff,
  ): Promise<ConnectedCreditGrantView>;
  renewConnectedTerm(
    input: ConnectedRenewRequest,
    staff: BillingStaff,
  ): Promise<ConnectedBillingAccountView>;
  completeConnectedRenewalIfDue(
    input: { organizationId: string },
    staff: BillingStaff,
  ): Promise<RenewalCompletion>;
  /** Finance received the money outside the payment provider. */
  markConnectedInvoicePaidOutOfBand(
    input: { stripeInvoiceId: string },
    staff: BillingStaff,
  ): Promise<void>;
  /**
   * One seat invoicing pass: decides every seat change licensing recorded that
   * has no decision yet, then invoices every intended one. Cloud only.
   */
  invoicePendingSeatChanges(): Promise<void>;
  /** The daily tick: monthly statements and due renewals. Cloud only. */
  runConnectedBillingTick(): Promise<void>;
  /**
   * The plan an organization's active subscription grants on LangWatch Cloud, with the
   * subscription's own limit overrides; the free plan where none is active or off Cloud.
   */
  getActiveSubscriptionPlan(input: SubscriptionPlanInput): Promise<PlanInfo>;
  /**
   * Main's `usageLimits.notifyResourceLimitReached`: the ops Slack alert for a reached seat limit,
   * SaaS only, at most once a day per organization and limit. Never throws.
   */
  notifyResourceLimitReached(input: ResourceLimitNotifierInput): Promise<void>;
  /**
   * Tells sales that a person waits for a seat in an organization whose plan only sales can grow,
   * on the subscriptions Slack channel. SaaS only; the caller sends it once per request. Never
   * throws: `sent` is false when it did not go out, so the caller can let a later ask retry it.
   */
  notifySalesOfSeatRequest(input: {
    organizationId: string;
    organizationName: string;
    plan: string;
    seats: number;
    requestedSeats: number;
  }): Promise<{ sent: boolean }>;
  /** The organization's pricing model column, which is empty for organizations never migrated. */
  getPricingModel(input: {
    organizationId: string;
  }): Promise<{ pricingModel: BillingPricingModel | null }>;
  /**
   * Opens a seat checkout for `membersToAdd`, the customer resolved from `customerEmail`. Answers
   * the pending subscription organization holds the checkout's invitations against (C2 A).
   */
  createSeatCheckout(input: {
    organizationId: string;
    baseUrl: string;
    membersToAdd: number;
    currency?: Currency;
    billingInterval?: SubscriptionBillingInterval;
    customerEmail: string | null;
    retentionDays?: number;
  }): Promise<{ url: string | null; subscriptionId: string }>;
  /**
   * Keeps a seat change refused with `subscription_ambiguous` for the admin who tried; once the
   * organization is back on one subscription that admin gets one email to finish it. `seats`:
   * the seats the change needs beyond today's. `recorded` is false where nothing keeps it (off
   * Cloud). Never throws.
   */
  recordBlockedSeatChange(input: {
    organizationId: string;
    userId: string;
    attempt: BlockedSeatChangeAttempt;
    seats: number;
  }): Promise<{ recorded: boolean }>;
  /**
   * Bills the storage an organization keeps beyond the 90 days Growth includes: the metered line
   * follows the longest retention, and a measurement goes to the meter as that day's share of a
   * GB-month. Answers what it did; an organization with no Growth seat subscription is skipped.
   */
  recordRetentionStorage(input: RetentionStorageReport): Promise<RetentionStorageOutcome>;
  /**
   * Adds one full seat for a role change: charged to the subscription's payment method, or a
   * payment page (the seat invoice, or a seat checkout) when the customer must act first.
   * `successPath` is where a checkout returns; `purpose` rides on the payment and comes back on
   * its paid fact. Refuses `subscription_ambiguous` untouched.
   */
  addFullSeat(input: {
    organizationId: string;
    quotedAt?: number;
    baseUrl: string;
    successPath: string;
    customerEmail: string | null;
    purpose?: SeatPurchasePurpose;
  }): Promise<SeatPurchase>;
  /**
   * Refuses, with subscription_already_active naming the organization and its live rows, writes
   * that would leave an organization a second live Stripe-backed plan; the tiered plan a seat
   * plan replaces never counts. Holds on and off Cloud, as the database index does.
   */
  assertSubscriptionWriteAllowed(input: { writes: readonly SubscriptionWrite[] }): Promise<void>;
  /** Whether a seat payment is paid, still open, or over; a paid one has its seat recorded. */
  settleSeatPayment(input: {
    organizationId: string;
    payment: SeatPayment;
  }): Promise<{ status: SeatPaymentStatus }>;
  /**
   * One organization's subscription facts for an ops read: ids, codes, counts and times.
   * @throws {BillingFactsUnavailableError} off LangWatch Cloud
   */
  getOrganizationBillingFacts(input: { organizationId: string }): Promise<OrganizationBillingFacts>;
  /**
   * Subscriptions created in `[since, until)` (epoch ms), counted per plan and state.
   * @throws {BillingFactsUnavailableError} off LangWatch Cloud
   */
  findSubscriptionCounts(input: {
    since: number;
    until: number;
  }): Promise<BillingSubscriptionCount[]>;
  /**
   * Every organization with an active Growth subscription, once each, paid or set by hand.
   * @throws {BillingFactsUnavailableError} off LangWatch Cloud
   */
  findActiveGrowthPlans(): Promise<BillingGrowthPlanFact[]>;
  /**
   * Every price in the Stripe account, with its tax behaviour; read through billing's channel.
   * @throws {BillingFactsUnavailableError} off LangWatch Cloud or with no payment provider
   */
  findStripePriceFacts(): Promise<BillingStripePriceFact[]>;
  /**
   * Who pays for the organization's billable Strict checks now (ADR-250): credits, the monthly
   * bill, or nobody. A failed balance read is `unknown` (`monthly_bill` when usage-billed), never
   * a throw; it throws only when the organization itself cannot be read.
   */
  getCreditPayer(input: { organizationId: string }): Promise<CreditPayerRead>;
  /**
   * Strict routing found nobody paying: emails the organization's admins and Billing members
   * once per newest purchase when billing also reads `none` (ADR-250 decision 7). Never throws.
   */
  noticeCreditsRanOut(input: { organizationId: string }): Promise<void>;
  /**
   * What LangWatch pays for the organization's PII model nears or passed the month's cap: tells
   * operators on the plan-limit Slack channel. False when nothing was sent; a failed send never
   * throws.
   */
  noticePiiFinancingCapReached(input: PiiFinancingCapNotice): Promise<boolean>;
  /**
   * An organization's PII checks near their monthly maximum, or paused at it: tells operators on
   * the plan-limit Slack channel. False when nothing was sent; a failed send never throws.
   */
  noticePiiChecksMaximum(input: PiiChecksMaximumNotice): Promise<boolean>;
  /**
   * Whether the organization's PII model use could be charged now: usable credits where they are
   * released, or a bill that carries the PII price. Read strictly: anything unread is `unknown`.
   */
  getPiiChargeability(input: { organizationId: string }): Promise<PiiChargeability>;
  /**
   * An admin accepted the PII price and no bill could charge it: tells operators to contact the
   * organization, at most once a day. Never throws.
   */
  noticePiiNotChargeable(input: { organizationId: string }): Promise<void>;
  /**
   * Who pays for an API call to LangWatch models now (ADR-252): credits, the monthly bill for a
   * usage-billed organisation, nobody, `unknown` when the balance could not be read, or the
   * `licence` off LangWatch Cloud. Throws only when the organisation itself cannot be read.
   */
  getModelCallPayer(input: { organizationId: string }): Promise<ModelCallPayerRead>;
  /**
   * Every subscription the organization holds active now, newest first. `getActiveSubscriptionPlan`
   * answers the newest one only.
   * @throws {BillingFactsUnavailableError} off LangWatch Cloud
   */
  findActiveSubscriptions(input: {
    organizationId: string;
  }): Promise<readonly ActiveSubscriptionFact[]>;
}

export type PiiChargeability = "chargeable" | "not_chargeable" | "unknown";

/** What LangWatch paid for an organization's PII model in a UTC month, and the most it pays. */
export type PiiFinancingCapNotice = Readonly<{
  organizationId: string;
  /** `warning`: the cost nears the cap. `cap`: it passed it, and the check stopped. */
  alert: "warning" | "cap";
  /** When, to the minute in UTC, as `2026-12-25T16:30Z`: for `cap`, when the check stopped. */
  at: string;
  /** The UTC month, as `2026-12`. */
  month: string;
  spentNanoUsd: number;
  capNanoUsd: number;
}>;

/** What an organization's PII checks used in a UTC month at list price, and their maximum. */
export type PiiChecksMaximumNotice = Readonly<{
  organizationId: string;
  /** `warning`: at 80 percent, checks still run. `maximum`: they paused. */
  alert: "warning" | "maximum";
  /** When, to the minute in UTC, as `2026-12-25T16:30Z`. */
  at: string;
  /** The UTC month, as `2026-12`. */
  month: string;
  usedNanoUsd: number;
  maximumNanoUsd: number;
  /** Whether a guardrail ran this month: its texts pass unchecked while paused. */
  guardrails: boolean;
}>;

export const BillingApi = moduleApi<BillingApi>()("billing");
