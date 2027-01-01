// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
import type {
  BillingAuditRecordedEventData,
  BillingPricingModel,
  Currency,
  SeatPurchasePurpose,
} from "@langwatch/enterprise-billing-contract";
import type { EventingCommands } from "@langwatch/eventing";
import { generate } from "@langwatch/ksuid";
import { createLogger, type Logger } from "@langwatch/observability";
import { type Instant, nowInstant } from "@langwatch/time";

import {
  buildBillingLifecyclePipeline,
  type BillingLifecyclePipeline,
  type BuildBillingLifecyclePipelineInput,
} from "../eventing/billing-lifecycle.pipeline.ts";
import type { BillingAccountFactsRepository } from "../repositories/billing-account-facts.repository.ts";
import type { BillingReportOrganizationRepository } from "../repositories/billing-report-organization.repository.ts";
import { activePlanOf } from "../rules/active-plan.rules.ts";
import { usageBilledOf } from "../rules/usage-billed.rules.ts";

const logger = createLogger("langwatch:billing:lifecycle");

/** Attempts at a real usage-billing fact before billing logs it lost (ADR-174 decision 17). */
export const USAGE_BILLING_SEND_ATTEMPTS = 3;
const USAGE_BILLING_FIRST_PAUSE_MS = 200;
/** Attempts at the started fact: Stripe never re-sends it, and retention at upgrade rides on it. */
export const SUBSCRIPTION_STARTED_SEND_ATTEMPTS = 3;

const pauseFor = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type ActiveSubscription = { plan: string } | null;

type BillingLifecycleAnnouncerDeps = Readonly<{
  /** The active subscription, or none; a pending checkout is not active. */
  subscriptions: {
    findActive(organizationId: string): Promise<ActiveSubscription>;
  };
  /** The organization's active members' ids, through the shares (C2 B). */
  organizations: Pick<BillingAccountFactsRepository, "findActiveMemberIds">;
  /** The ops alert a peer's seat-limit event ends in, subscribed on the lifecycle pipeline. */
  resourceLimitAlerts: BuildBillingLifecyclePipelineInput["alerts"];
  /** The ops alert usage's limit-reached fact ends in, subscribed on the same pipeline. */
  planLimitAlerts: BuildBillingLifecyclePipelineInput["planLimitAlerts"];
  /** The meter's own read of an organization, uncached, for the usage-billing fact. */
  billingOrganizations: Pick<BillingReportOrganizationRepository, "getOrganizationForBilling">;
  /** The clock a usage-billing fact is stamped by; a test names its own. */
  now?: () => Instant;
  /** The wait between usage-billing attempts; a test names its own. */
  pause?: (ms: number) => Promise<void>;
  /** Where a lost usage-billing fact is logged; a test names its own. */
  logger?: Pick<Logger, "error">;
}>;

/**
 * Records billing's own lifecycle facts on its pipeline: that an organization gained or lost its
 * subscription, that a subscription became active, and that a checkout completed. Never throws: a Stripe delivery is answered 200
 * whatever becomes of the record, as main's fire-and-forget hooks were. Only an audit fact throws.
 */
export class BillingLifecycleAnnouncerService {
  readonly pipeline: BillingLifecyclePipeline;
  #commands: EventingCommands<BillingLifecyclePipeline> | undefined;

  static create(deps: BillingLifecycleAnnouncerDeps): BillingLifecycleAnnouncerService {
    return new BillingLifecycleAnnouncerService(deps);
  }

  private constructor(private readonly deps: BillingLifecycleAnnouncerDeps) {
    this.pipeline = buildBillingLifecyclePipeline({
      alerts: deps.resourceLimitAlerts,
      planLimitAlerts: deps.planLimitAlerts,
    });
  }

  /** Binds the lifecycle pipeline's own senders. */
  connect(commands: EventingCommands<BillingLifecyclePipeline>): void {
    this.#commands = commands;
  }

  /** A platform operator's command for audit-log; a lost record fails the command, as main's did. */
  async audited(
    fact: Omit<BillingAuditRecordedEventData, "occurredAt" | "idempotencyKey">,
  ): Promise<void> {
    if (!this.#commands) {
      throw new Error("billing_lifecycle pipeline senders are not connected yet");
    }
    const key = generate("audit");
    await this.#commands.recordAudit.send({
      ...fact,
      occurredAt: key.date.getTime(),
      idempotencyKey: key.toString(),
    });
  }

  /** A subscription that was not active became active on `plan`; a renewal never reaches this. */
  async subscriptionActivated(input: {
    organizationId: string;
    subscriptionId: string;
    plan: string;
    /** The retention the buyer picked at checkout, when the checkout offered one. */
    retentionDays?: number;
  }): Promise<void> {
    const { organizationId } = input;
    await this.#subscriptionChanged({
      organizationId,
      hasSubscription: () => true,
    });
    await this.usageBillingChanged({ organizationId });
    // One instant for every attempt: the fact is keyed by it, so a retry never records a second.
    const occurredAt = nowInstant().epochMilliseconds;
    await this.#record(
      organizationId,
      async (commands) => {
        const memberUserIds = await this.deps.organizations.findActiveMemberIds(organizationId);
        await commands.recordSubscriptionStarted.send({
          tenantId: organizationId,
          occurredAt,
          ...input,
          memberUserIds,
        });
      },
      SUBSCRIPTION_STARTED_SEND_ATTEMPTS,
    );
  }

  /**
   * Whether another active subscription remains is read after the cancel, by the resync's rule:
   * a pending checkout is no subscription, so the live fact and a later resync agree.
   */
  async subscriptionCancelled(input: { organizationId: string }): Promise<void> {
    await this.#subscriptionChanged({
      ...input,
      hasSubscription: (active) => active != null,
    });
    await this.usageBillingChanged(input);
  }

  /**
   * Records whether the meter bills the organization, after a write that may change it committed.
   * Each attempt re-stamps before it reads billing, so no fact out-stamps its answer. A Stripe
   * redelivery never re-sends a lost fact, so a failed send is retried here, and a last failure
   * names the catch-up that fixes it. Never throws (ADR-174 decision 17).
   */
  async usageBillingChanged({ organizationId }: { organizationId: string }): Promise<void> {
    const pause = this.deps.pause ?? pauseFor;
    for (let attempt = 1; attempt <= USAGE_BILLING_SEND_ATTEMPTS; attempt += 1) {
      try {
        if (!this.#commands) {
          throw new Error("billing_lifecycle pipeline senders are not connected yet");
        }
        await this.#sendUsageBilling({
          commands: this.#commands,
          organizationId,
          fromCatchUp: false,
        });
        return;
      } catch (error) {
        if (attempt === USAGE_BILLING_SEND_ATTEMPTS) {
          (this.deps.logger ?? logger).error(
            { error, organizationId },
            "a usage-billing fact was not recorded; retry billing:record-usage-billing-catch-up in Ops > Upgrades",
          );
          return;
        }
        await pause(USAGE_BILLING_FIRST_PAUSE_MS * 2 ** (attempt - 1));
      }
    }
  }

  /**
   * The usage-billing catch-up's fact for one organization, stamped when it reads billing and
   * keyed by that read, so a re-run is a new fact (ADR-174 decision 17). Throws, unlike the
   * real fact, so the hand-run task stops on the organization it could not record. A dry run
   * reads billing and answers what it would record, recording nothing.
   */
  async usageBillingCaughtUp({
    organizationId,
    isDryRun = false,
  }: {
    organizationId: string;
    isDryRun?: boolean;
  }): Promise<{ usageBilled: boolean }> {
    if (isDryRun) return this.#usageBilledOf({ organizationId });
    if (!this.#commands) {
      throw new Error("billing_lifecycle pipeline senders are not connected yet");
    }
    return this.#sendUsageBilling({ commands: this.#commands, organizationId, fromCatchUp: true });
  }

  /** Stamped before billing is read, and answered by the meter's one rule. */
  async #sendUsageBilling({
    commands,
    organizationId,
    fromCatchUp,
  }: {
    commands: EventingCommands<BillingLifecyclePipeline>;
    organizationId: string;
    fromCatchUp: boolean;
  }): Promise<{ usageBilled: boolean }> {
    const occurredAt = (this.deps.now ?? nowInstant)().epochMilliseconds;
    const { usageBilled } = await this.#usageBilledOf({ organizationId });
    await commands.recordUsageBillingChanged.send({
      tenantId: organizationId,
      occurredAt,
      organizationId,
      usageBilled,
      fromCatchUp,
    });
    return { usageBilled };
  }

  async #usageBilledOf({ organizationId }: { organizationId: string }) {
    const lookup = await this.deps.billingOrganizations.getOrganizationForBilling(organizationId);
    return { usageBilled: usageBilledOf({ lookup }).usageBilled };
  }

  async checkoutCompleted(input: {
    organizationId: string;
    subscriptionId: string;
    checkoutCreatedAt: string;
  }): Promise<void> {
    await this.#record(input.organizationId, async (commands) => {
      await commands.recordCheckoutCompleted.send({
        tenantId: input.organizationId,
        occurredAt: nowInstant().epochMilliseconds,
        ...input,
      });
    });
  }

  /** Billing sent the plan-limit alert; organization stamps the row from the fact (R42). */
  async planLimitAlertSent(input: { organizationId: string; sentAt: Instant }): Promise<void> {
    await this.#connected().recordPlanLimitAlertSent.send({
      ...this.#rowFact(input.organizationId),
      sentAt: input.sentAt.epochMilliseconds,
    });
  }

  /** A completed checkout chose the currency; organization sets it from the fact (R42). */
  async checkoutCurrencySelected(input: {
    organizationId: string;
    currency: Currency;
  }): Promise<void> {
    await this.#connected().recordCheckoutCurrencySelected.send({
      ...this.#rowFact(input.organizationId),
      currency: input.currency,
    });
  }

  /** The organization is billed on `pricingModel` now; organization sets it from the fact. */
  async pricingModelChanged(input: {
    organizationId: string;
    pricingModel: BillingPricingModel;
  }): Promise<void> {
    await this.#connected().recordPricingModelChanged.send({
      ...this.#rowFact(input.organizationId),
      pricingModel: input.pricingModel,
    });
  }

  /** A seat checkout was paid; organization opens the invitations it held for it. */
  async seatCheckoutPaid(input: {
    organizationId: string;
    subscriptionId: string;
    purpose?: SeatPurchasePurpose;
  }): Promise<void> {
    await this.#connected().recordSeatCheckoutPaid.send({
      ...this.#rowFact(input.organizationId),
      subscriptionId: input.subscriptionId,
      ...(input.purpose ? { purpose: input.purpose } : {}),
    });
  }

  /** A seat invoice was paid; organization completes the change it was bought for. */
  async seatInvoicePaid(input: {
    organizationId: string;
    invoiceId: string;
    seats?: number;
    purpose?: SeatPurchasePurpose;
  }): Promise<void> {
    await this.#connected().recordSeatInvoicePaid.send({
      ...this.#rowFact(input.organizationId),
      invoiceId: input.invoiceId,
      ...(input.seats === undefined ? {} : { seats: input.seats }),
      ...(input.purpose ? { purpose: input.purpose } : {}),
    });
  }

  /**
   * A paid credits purchase was recorded; nurturing tells product analytics. Stamped with the
   * purchase's own instant and keyed by it, so a replayed checkout restates the one fact.
   */
  async creditsPurchased(input: {
    organizationId: string;
    purchaseId: string;
    purchasedAt: Instant;
    amountUsdCents: number;
    chargedAmountMinor: number;
    chargedCurrency: Currency;
    purchasedByUserId: string | null;
  }): Promise<void> {
    const { organizationId, purchasedAt, purchasedByUserId, ...purchase } = input;
    await this.#connected().recordCreditsPurchased.send({
      tenantId: organizationId,
      occurredAt: purchasedAt.epochMilliseconds,
      organizationId,
      ...purchase,
      ...(purchasedByUserId ? { purchasedByUserId } : {}),
    });
  }

  /** Seat checkouts were abandoned; organization cancels the invitations it held for them. */
  async seatCheckoutsAbandoned(input: {
    organizationId: string;
    subscriptionIds: readonly string[];
  }): Promise<void> {
    await this.#connected().recordSeatCheckoutsAbandoned.send({
      ...this.#rowFact(input.organizationId),
      subscriptionIds: [...input.subscriptionIds],
    });
  }

  /** The organization went over its plan or came back within it (over-plan-trace-withholding.feature). */
  async overPlanChanged(input: {
    organizationId: string;
    subscriptionId: string;
    state: "started" | "ended";
    reason: "cancelled" | "payment_recovery" | "within_plan";
    since: Instant;
    members: number;
    maxMembers: number;
  }): Promise<void> {
    await this.#connected().recordOverPlanChanged.send({
      ...this.#rowFact(input.organizationId),
      subscriptionId: input.subscriptionId,
      state: input.state,
      reason: input.reason,
      since: input.since.epochMilliseconds,
      members: input.members,
      maxMembers: input.maxMembers,
    });
  }

  /** A write's fact throws when it cannot be recorded, so its caller fails rather than loses it. */
  #connected(): EventingCommands<BillingLifecyclePipeline> {
    if (!this.#commands) {
      throw new Error("billing_lifecycle pipeline senders are not connected yet");
    }
    return this.#commands;
  }

  #rowFact(organizationId: string) {
    return {
      tenantId: organizationId,
      occurredAt: (this.deps.now ?? nowInstant)().epochMilliseconds,
      organizationId,
    };
  }

  /** One findActive read feeds both fields, so plan and hasSubscription cannot disagree. */
  async #subscriptionChanged(input: {
    organizationId: string;
    hasSubscription: (active: ActiveSubscription) => boolean;
  }): Promise<void> {
    await this.#record(input.organizationId, async (commands) => {
      const { organizationId } = input;
      const occurredAt = (this.deps.now ?? nowInstant)().epochMilliseconds;
      const memberUserIds = await this.deps.organizations.findActiveMemberIds(organizationId);
      const active = await this.deps.subscriptions.findActive(organizationId);
      await commands.recordSubscriptionChanged.send({
        tenantId: organizationId,
        occurredAt,
        organizationId,
        memberUserIds,
        hasSubscription: input.hasSubscription(active),
        plan: activePlanOf({ active }),
      });
    });
  }

  /**
   * The Customer.io plan resync's fact for one organization, from billing's own reads: plan and
   * active members. Stamped before the reads, so a re-run is a new fact. Throws, unlike the live
   * fact, so the resync task stops where it failed. No active member, no fact; a dry run reads.
   */
  async customerIoPlanCaughtUp({
    organizationId,
    isDryRun = false,
  }: {
    organizationId: string;
    isDryRun?: boolean;
  }): Promise<{ members: number }> {
    // Connected up front so a dry run fails exactly where --execute would.
    const commands = this.#connected();
    const occurredAt = (this.deps.now ?? nowInstant)().epochMilliseconds;
    const memberUserIds = await this.deps.organizations.findActiveMemberIds(organizationId);
    const members = memberUserIds.length;
    if (members === 0 || isDryRun) return { members };
    // One findActive read feeds both fields, so plan and hasSubscription cannot disagree.
    const active = await this.deps.subscriptions.findActive(organizationId);
    await commands.recordSubscriptionChanged.send({
      tenantId: organizationId,
      occurredAt,
      organizationId,
      memberUserIds,
      hasSubscription: active != null,
      plan: activePlanOf({ active }),
      fromCatchUp: true,
    });
    return { members };
  }

  async #record(
    organizationId: string,
    send: (commands: EventingCommands<BillingLifecyclePipeline>) => Promise<void>,
    attempts = 1,
  ): Promise<void> {
    const pause = this.deps.pause ?? pauseFor;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        if (!this.#commands) {
          throw new Error("billing_lifecycle pipeline senders are not connected yet");
        }
        await send(this.#commands);
        return;
      } catch (error) {
        if (attempt === attempts) {
          (this.deps.logger ?? logger).error(
            { error, organizationId },
            "a billing lifecycle event was not recorded",
          );
          return;
        }
        await pause(USAGE_BILLING_FIRST_PAUSE_MS * 2 ** (attempt - 1));
      }
    }
  }
}
