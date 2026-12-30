// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * What a Stripe subscription's own lifecycle events do to our records: deletion, update, and
 * the payment-success sync that reconciles quantities and the seat policy. Data-retention stamps
 * a seat plan's retention from the started fact (round 37 D4).
 */
import {
  isDeveloperSeatPrice,
  isGrowthEventsPrice,
  isGrowthSeatEventPlan,
  isGrowthSeatPrice,
  SubscriptionRecordNotFoundError,
  SubscriptionStatus,
} from "@langwatch/enterprise-billing-contract";
import type { StripePriceMap } from "@langwatch/enterprise-billing-contract";
import type { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import { createLogger } from "@langwatch/observability";
import { planQuantities, planQuantitiesOf } from "@langwatch/plans";
import { nowInstant } from "@langwatch/time";
import type Stripe from "stripe";

import type { BillingWebhookHost } from "../channels/billing-webhook-host.channel.ts";
import type { StripeSubscriptionsChannel } from "../channels/stripe-subscriptions.channel.ts";
import type { BillingWebhookOrganizationRepository } from "../repositories/billing-webhook-organization.repository.ts";
import type {
  BillingWebhookSubscriptionRepository,
  SubscriptionWithOrg,
} from "../repositories/billing-webhook-subscription.repository.ts";
import type { BillingSubscriptionRecord } from "../repositories/subscription.repository.ts";
import type {
  BillingSubscription,
  BillingSubscriptionItem,
  BillingSubscriptionStatus,
} from "../rules/billing-stripe-shapes.rules.ts";
import { BestEffortService } from "./best-effort.service.ts";
import type { BillingLifecycleAnnouncerService } from "./billing-lifecycle-announcer.service.ts";
import type { OverPlanService } from "./over-plan.service.ts";
import type { SubscriptionItemCalculatorService } from "./subscription-item-calculator.service.ts";
import { TieredPlanRetirementService } from "./tiered-plan-retirement.service.ts";

const logger = createLogger("langwatch:billing:subscriptionLifecycle");

/** Stripe reads its own writes eventually; a webhook can arrive before the write settles. */
const STRIPE_EVENTUAL_CONSISTENCY_DELAY_MS = 2000;

/**
 * The subscription state an update applies, normalized from either side of the provider
 * boundary: a Stripe event's object, or the subscription read back from Stripe.
 */
type SubscriptionUpdate = {
  id: string;
  status: BillingSubscriptionStatus;
  endedAt: number | null | undefined;
  items: readonly Pick<BillingSubscriptionItem, "priceId" | "quantity">[];
};

function updateOfStripeSubscription(subscription: Stripe.Subscription): SubscriptionUpdate {
  return {
    id: subscription.id,
    status: subscription.status,
    endedAt: subscription.ended_at,
    items: subscription.items.data.map((item) => ({
      priceId: item.price.id,
      quantity: item.quantity,
    })),
  };
}

function updateOfBillingSubscription(subscription: BillingSubscription): SubscriptionUpdate {
  return {
    id: subscription.id,
    status: subscription.status,
    endedAt: subscription.endedAt,
    items: subscription.items,
  };
}

type BillingSubscriptionLifecycleOptions = {
  subscriptionRepository: BillingWebhookSubscriptionRepository;
  organizationRepository: BillingWebhookOrganizationRepository;
  /** Clears a trial's licence once its subscription activates; organization owns the row. */
  licenses: LicenseClearer;
  stripeSubscriptions: Pick<StripeSubscriptionsChannel, "getSubscription" | "cancelSubscription">;
  itemCalculator: Pick<SubscriptionItemCalculatorService, "calculateQuantityForPrice"> & {
    prices: StripePriceMap;
  };
  host: BillingWebhookHost;
  /** Records subscription changes for peers; absent where nothing composes a lifecycle. */
  announcer?: Pick<
    BillingLifecycleAnnouncerService,
    "subscriptionActivated" | "subscriptionCancelled" | "pricingModelChanged"
  >;
  /** Marks an organization that cancels into Free with too many members; absent, none is marked. */
  overPlan?: Pick<OverPlanService, "downgraded">;
  /** How long a handler waits for Stripe to read its own writes; a consistent stand-in needs 0. */
  stripeConsistencyDelayMs?: number;
};

/** What a subscription activation asks licensing about a trial's licence, and its removal. */
export type LicenseClearer = Pick<LicensingApi, "removeLicense" | "getLicenseStatus">;

export class BillingSubscriptionLifecycleService {
  static create(options: BillingSubscriptionLifecycleOptions): BillingSubscriptionLifecycleService {
    return new BillingSubscriptionLifecycleService(options);
  }

  private readonly subscriptionRepository: BillingWebhookSubscriptionRepository;
  private readonly organizationRepository: BillingWebhookOrganizationRepository;
  private readonly licenses: LicenseClearer;
  private readonly stripeSubscriptions: BillingSubscriptionLifecycleOptions["stripeSubscriptions"];
  private readonly itemCalculator: BillingSubscriptionLifecycleOptions["itemCalculator"];
  private readonly host: BillingWebhookHost;
  private readonly announcer: BillingSubscriptionLifecycleOptions["announcer"];
  private readonly overPlan: BillingSubscriptionLifecycleOptions["overPlan"];
  private readonly bestEffort = BestEffortService.create();
  private readonly retirement: TieredPlanRetirementService;
  private readonly stripeConsistencyDelayMs: number;

  private constructor(options: BillingSubscriptionLifecycleOptions) {
    this.stripeConsistencyDelayMs =
      options.stripeConsistencyDelayMs ?? STRIPE_EVENTUAL_CONSISTENCY_DELAY_MS;
    this.subscriptionRepository = options.subscriptionRepository;
    this.organizationRepository = options.organizationRepository;
    this.licenses = options.licenses;
    this.stripeSubscriptions = options.stripeSubscriptions;
    this.itemCalculator = options.itemCalculator;
    this.host = options.host;
    this.announcer = options.announcer;
    this.overPlan = options.overPlan;
    this.retirement = TieredPlanRetirementService.create({
      subscriptions: options.subscriptionRepository,
      organizations: options.organizationRepository,
      stripeSubscriptions: options.stripeSubscriptions,
      ...(options.announcer ? { announcer: options.announcer } : {}),
    });
  }

  private waitForStripeConsistency(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, this.stripeConsistencyDelayMs));
  }

  async handleSubscriptionDeleted({
    stripeSubscriptionId,
  }: {
    stripeSubscriptionId: string;
  }): Promise<void> {
    await this.waitForStripeConsistency();

    const existingSubscription =
      await this.subscriptionRepository.findByStripeId(stripeSubscriptionId);

    if (!existingSubscription) {
      logger.warn(
        { stripeSubscriptionId },
        "[stripeWebhook] No subscription for deletion event, skipping",
      );

      return;
    }

    // Idempotency: if already CANCELLED (e.g., by upgrade flow), skip redundant update
    if (existingSubscription.status === SubscriptionStatus.CANCELLED) {
      logger.info(
        { stripeSubscriptionId },
        "[stripeWebhook] Subscription already cancelled, skipping redundant update",
      );

      return;
    }

    await this.subscriptionRepository.cancel({ id: existingSubscription.id });
    await this.announcer?.subscriptionCancelled({
      organizationId: existingSubscription.organizationId,
    });
    await this.markIfOverPlan(existingSubscription);

    await this.bestEffort.run({
      label: "cancellation notification",
      context: { stripeSubscriptionId },
      effect: async () => {
        const org = await this.organizationRepository.findNameById(
          existingSubscription.organizationId,
        );
        await this.host.sendSlackSubscriptionEvent({
          type: "cancelled",
          organizationId: existingSubscription.organizationId,
          organizationName: org?.name ?? "Unknown",
          plan: existingSubscription.plan,
          subscriptionId: existingSubscription.id,
          cancellationDate: nowInstant(),
        });
      },
    });

    // Cancellation deliberately leaves the org's retention policies in place
    // until the paid-retention feature is released.
  }

  async handleSubscriptionUpdated({
    subscription,
  }: {
    subscription: Stripe.Subscription;
  }): Promise<void> {
    await this.waitForStripeConsistency();

    const existing = await this.findSubscriptionForUpdate(subscription.id);
    if (!existing) return;

    await this.applySubscriptionUpdate({
      update: updateOfStripeSubscription(subscription),
      existing,
    });
  }

  /**
   * Applies the update from the subscription Stripe holds now, not from the event body.
   * Stripe redelivers failed events and operators can retry them days later, so the body of
   * an older update may describe a state that was superseded; only the current provider
   * state is safe to apply. A failed read throws so the queue retries the event.
   */
  async handleSubscriptionUpdatedFromStripe({
    stripeSubscriptionId,
  }: {
    stripeSubscriptionId: string;
  }): Promise<void> {
    await this.waitForStripeConsistency();

    const existing = await this.findSubscriptionForUpdate(stripeSubscriptionId);
    if (!existing) return;

    const current = await this.stripeSubscriptions.getSubscription({
      subscriptionId: stripeSubscriptionId,
    });

    await this.applySubscriptionUpdate({
      update: updateOfBillingSubscription(current),
      existing,
    });
  }

  private async findSubscriptionForUpdate(
    stripeSubscriptionId: string,
  ): Promise<BillingSubscriptionRecord | null> {
    const existing = await this.subscriptionRepository.findByStripeId(stripeSubscriptionId);
    if (!existing) {
      logger.warn(
        { stripeSubscriptionId },
        "[stripeWebhook] No subscription for update event, skipping",
      );
    }

    return existing;
  }

  private async applySubscriptionUpdate({
    update,
    existing,
  }: {
    update: SubscriptionUpdate;
    existing: BillingSubscriptionRecord;
  }): Promise<void> {
    // Past due and unpaid keep the paid plan while payment recovery runs (ADR-002).
    const isInRecovery = update.status === "past_due" || update.status === "unpaid";
    if ((update.status !== "active" && !isInRecovery) || update.endedAt) {
      if (existing.status === SubscriptionStatus.CANCELLED) {
        logger.info(
          { stripeSubscriptionId: update.id },
          "[stripeWebhook] Subscription already cancelled, skipping update",
        );

        return;
      }

      await this.cancelSubscriptionRecord(existing);

      return;
    }

    if (isInRecovery) {
      logger.info(
        { stripeSubscriptionId: update.id, status: update.status },
        "[stripeWebhook] Subscription in payment recovery; plan kept",
      );

      return;
    }

    if (update.status === "active") {
      await this.applyActiveSubscriptionUpdate({ update, existing });
    }
  }

  /**
   * Truly cancelled or ended. `canceled_at` alone means "scheduled for cancellation at period
   * end" — the subscription is still active until then, so it is not cancelled here; Stripe
   * fires `customer.subscription.deleted` when the period ends. Cancellation deliberately
   * leaves the organization's retention policies in place until paid retention ships.
   */
  private async cancelSubscriptionRecord(existing: BillingSubscriptionRecord): Promise<void> {
    await this.subscriptionRepository.cancel({ id: existing.id });
    await this.announcer?.subscriptionCancelled({ organizationId: existing.organizationId });
    await this.markIfOverPlan(existing);
  }

  /** A cancellation into Free with too many members withholds new traces; nobody is removed. */
  private async markIfOverPlan(cancelled: BillingSubscriptionRecord): Promise<void> {
    const overPlan = this.overPlan;
    if (!overPlan) return;
    await this.bestEffort.run({
      label: "over-plan mark",
      context: { organizationId: cancelled.organizationId },
      effect: () =>
        overPlan.downgraded({
          organizationId: cancelled.organizationId,
          subscriptionId: cancelled.id,
          since: nowInstant(),
          reason: "cancelled",
        }),
    });
  }

  /** Reconciles the seat and event quantities Stripe now reports, and notifies on activation. */
  private async applyActiveSubscriptionUpdate({
    update,
    existing,
  }: {
    update: SubscriptionUpdate;
    existing: BillingSubscriptionRecord;
  }): Promise<void> {
    const shouldNotify = existing.status !== SubscriptionStatus.ACTIVE;
    const { usersQuantity, tracesQuantity, developerQuantity } = this.quantitiesOf({
      update,
      existing,
    });
    const quantitiesResult = await this.subscriptionRepository.updateQuantities({
      id: existing.id,
      ...planQuantities({ members: usersQuantity, messagesPerMonth: tracesQuantity }),
      ...(developerQuantity === undefined ? {} : { maxMembersDeveloper: developerQuantity }),
    });
    if (quantitiesResult.outcome === "missing_subscription") {
      return;
    }
    const updatedSubscription = quantitiesResult.subscription;
    if (updatedSubscription.status === SubscriptionStatus.CANCELLED) {
      logger.info(
        { stripeSubscriptionId: update.id, subscriptionId: updatedSubscription.id },
        "[stripeWebhook] Subscription cancelled while applying active update, skipping activation",
      );

      return;
    }

    await this.clearTrialLicenseIfPresent(updatedSubscription, "subscription updated to active");
    if (shouldNotify) {
      await this.announceSubscriptionStarted(updatedSubscription);
    }
    if (isGrowthSeatEventPlan(updatedSubscription.plan)) {
      await this.retirement.retire({ seat: updatedSubscription });
    }
  }

  /**
   * Reports a subscription that just became active: the Slack confirmation and the lifecycle
   * records peers react to. Callers gate this on the transition to active, so a renewal
   * reports nothing.
   */
  private async announceSubscriptionStarted(subscription: SubscriptionWithOrg): Promise<void> {
    await this.bestEffort.run({
      label: "subscription confirmed notification",
      context: { subscriptionId: subscription.id },
      effect: () =>
        this.host.sendSlackSubscriptionEvent({
          type: "confirmed",
          organizationId: subscription.organizationId,
          organizationName: subscription.organization.name,
          plan: subscription.plan,
          subscriptionId: subscription.id,
          startDate: subscription.startDate,
          ...planQuantitiesOf(subscription),
        }),
    });
    await this.announcer?.subscriptionActivated({
      organizationId: subscription.organizationId,
      subscriptionId: subscription.id,
      plan: subscription.plan,
      ...(subscription.maxRetentionDays ? { retentionDays: subscription.maxRetentionDays } : {}),
    });
  }

  /**
   * The seat and trace limits the subscription's own line items imply. Developer seats
   * are stated only on a seat-priced subscription, where no Developer line means none bought.
   */
  private quantitiesOf({
    update,
    existing,
  }: {
    update: SubscriptionUpdate;
    existing: BillingSubscriptionRecord;
  }): {
    usersQuantity: number | null;
    tracesQuantity: number | null;
    developerQuantity: number | undefined;
  } {
    const prices = this.itemCalculator.prices;
    let tracesQuantity: number | null = null;
    let usersQuantity: number | null = null;
    let seatPriced = false;
    let developerLine = 0;
    const seatPrices = [
      prices.LAUNCH_USERS,
      prices.ACCELERATE_USERS,
      prices.LAUNCH_ANNUAL_USERS,
      prices.ACCELERATE_ANNUAL_USERS,
    ];
    const tracePrices = [
      prices.ACCELERATE_TRACES_100K,
      prices.LAUNCH_TRACES_10K,
      prices.LAUNCH_ANNUAL_TRACES_10K,
      prices.ACCELERATE_ANNUAL_TRACES_100K,
    ];

    for (const item of update.items) {
      // An events price exists on the subscription, but the traces limit comes
      // from the plan limits rather than from the line item.
      if (isGrowthSeatPrice(item.priceId, prices)) {
        usersQuantity = item.quantity ?? 0;
        seatPriced = true;
      } else if (isDeveloperSeatPrice(item.priceId, prices)) {
        developerLine = item.quantity ?? 0;
      } else if (isGrowthEventsPrice(item.priceId, prices)) {
        continue;
      } else if (seatPrices.includes(item.priceId)) {
        usersQuantity = this.itemCalculator.calculateQuantityForPrice({
          priceId: item.priceId,
          quantity: item.quantity ?? 0,
          plan: existing.plan,
        });
      } else if (tracePrices.includes(item.priceId)) {
        tracesQuantity = this.itemCalculator.calculateQuantityForPrice({
          priceId: item.priceId,
          quantity: item.quantity ?? 0,
          plan: existing.plan,
        });
      }
    }

    return {
      usersQuantity,
      tracesQuantity,
      developerQuantity: seatPriced ? developerLine : undefined,
    };
  }

  // --- Private helpers ---

  async syncInvoicePaymentSuccess({
    subscriptionId,
    throwOnMissing = false,
    startsPlan = false,
  }: {
    subscriptionId: string;
    throwOnMissing?: boolean;
    /** The provider subscription was just linked: the plan starts even on a row already ACTIVE. */
    startsPlan?: boolean;
  }): Promise<void> {
    await this.waitForStripeConsistency();

    const previousSubscription = await this.subscriptionRepository.findByStripeId(subscriptionId);

    if (!previousSubscription) {
      if (throwOnMissing) {
        throw new SubscriptionRecordNotFoundError(subscriptionId);
      }

      logger.warn(
        { subscriptionId },
        "[stripeWebhook] No subscription record found, skipping sync",
      );

      return;
    }

    if (!(await this.mayActivateFromInvoice({ subscriptionId, previousSubscription }))) {
      return;
    }

    const activationResult = await this.subscriptionRepository.activate({
      id: previousSubscription.id,
      previousStatus: previousSubscription.status,
    });

    if (activationResult.outcome === "missing_subscription") {
      return;
    }
    const updatedSubscription = activationResult.subscription;
    const firstActivation = previousSubscription.status !== SubscriptionStatus.ACTIVE;

    if (startsPlan || firstActivation) {
      await this.clearTrialLicenseIfPresent(updatedSubscription, "subscription activated");
      await this.announceSubscriptionStarted(updatedSubscription);
    }
    // Every paid Growth invoice checks, so the order Stripe's messages arrive in cannot skip it.
    if (isGrowthSeatEventPlan(updatedSubscription.plan)) {
      await this.retirement.retire({ seat: updatedSubscription });
    }
  }

  /**
   * A $0 invoice generated during cancellation must not reactivate the subscription: Stripe
   * fires `invoice.payment_succeeded` for $0 prorated invoices even while it is being
   * cancelled, so the authoritative Stripe status decides.
   */
  private async mayActivateFromInvoice({
    subscriptionId,
    previousSubscription,
  }: {
    subscriptionId: string;
    previousSubscription: BillingSubscriptionRecord;
  }): Promise<boolean> {
    try {
      const stripeSubscription = await this.stripeSubscriptions.getSubscription({
        subscriptionId,
      });
      if (stripeSubscription.status !== "canceled") {
        return true;
      }

      logger.info(
        { subscriptionId },
        "[stripeWebhook] Stripe subscription is canceled, skipping activation from $0 invoice",
      );

      return false;
    } catch (err) {
      logger.warn(
        { subscriptionId, err },
        "[stripeWebhook] Failed to verify Stripe subscription status, proceeding with activation",
      );

      if (previousSubscription.status !== SubscriptionStatus.CANCELLED) {
        return true;
      }

      logger.info(
        { subscriptionId },
        "[stripeWebhook] Stripe status unavailable and DB is CANCELLED, skipping activation",
      );

      return false;
    }
  }

  private async clearTrialLicenseIfPresent(
    updatedSubscription: SubscriptionWithOrg,
    reason: string,
  ) {
    const { hasLicense } = await this.licenses.getLicenseStatus(updatedSubscription.organizationId);
    if (!hasLicense) return;

    logger.info(
      { organizationId: updatedSubscription.organizationId },
      `[stripeWebhook] Clearing trial license — ${reason}`,
    );
    await this.licenses.removeLicense(updatedSubscription.organizationId);
  }
}
