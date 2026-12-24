import {
  Currency,
  InvalidPlanError,
  isGrowthSeatEventPlan,
  isStripePriceName,
  type BillingDisplayInvoice,
  OrganizationNotFoundError,
  type PlanTypes as PlanType,
  PlanTypes,
  SeatBillingUnavailableError,
  type SeatPurchasePurpose,
  stripePricesFile,
  type StripePriceName,
  SubscriptionAlreadyActiveError,
  SubscriptionCreationFailedError,
  UserEmailRequiredError,
  SubscriptionStatus,
  type BillingInterval,
} from "@langwatch/enterprise-billing-contract";
import type { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import { createLogger } from "@langwatch/observability";

import type { BillingSubscriptionNotifier } from "../channels/billing-subscription-notifier.channel.ts";
import type { StripeInvoicesChannel } from "../channels/stripe-invoices.channel.ts";
import type { StripeSubscriptionsChannel } from "../channels/stripe-subscriptions.channel.ts";
import type { BillingAccountFactsRepository } from "../repositories/billing-account-facts.repository.ts";
import type {
  BillingSubscriptionRecord,
  BillingSubscriptionRepository,
} from "../repositories/subscription.repository.ts";
import type { SubscriptionItemUpdate } from "../rules/billing-stripe-shapes.rules.ts";
import type { SeatEventProrationQuote } from "../rules/seat-event-quote.rules.ts";
import { assertSeatsCoverUse } from "../rules/seat-floor.rules.ts";
import { BillingInvoicesService } from "./billing-invoices.service.ts";
import type { SeatEventSubscriptionService } from "./seat-event-subscription.service.ts";
import type { StripeErrorTranslator } from "./stripe-error-translator.service.ts";
import type { SubscriptionItemCalculatorService } from "./subscription-item-calculator.service.ts";

const logger = createLogger("langwatch:billing:subscriptionService");

/** Where the full seats in use are counted; the seat limit is enforced on the same count. */
export type SeatsInUseCounter = Pick<LicensingApi, "countFullSeatsInUse">;

/**
 * Enterprise Stripe subscription lifecycle. Provider, persistence, and
 * application notification delivery are all injected; importing this module
 * never creates clients, reads configuration, or touches application globals.
 */
export class BillingSubscriptionService {
  private readonly repository: BillingSubscriptionRepository;
  private readonly organizationRepository: BillingAccountFactsRepository;
  private readonly stripeSubscriptions: StripeSubscriptionsChannel;
  private readonly itemCalculator: SubscriptionItemCalculatorService;
  private readonly seatEventService: SeatEventSubscriptionService | undefined;
  private readonly notifier: BillingSubscriptionNotifier;
  private readonly stripeErrors: StripeErrorTranslator;
  private readonly seatsInUse: SeatsInUseCounter;
  private readonly invoices: BillingInvoicesService;

  private constructor({
    repository,
    organizationRepository,
    stripeSubscriptions,
    stripeInvoices,
    itemCalculator,
    seatEventService,
    notifier,
    stripeErrors,
    seatsInUse,
  }: {
    repository: BillingSubscriptionRepository;
    organizationRepository: BillingAccountFactsRepository;
    stripeSubscriptions: StripeSubscriptionsChannel;
    stripeInvoices: StripeInvoicesChannel;
    itemCalculator: SubscriptionItemCalculatorService;
    seatEventService: SeatEventSubscriptionService | undefined;
    notifier: BillingSubscriptionNotifier;
    stripeErrors: StripeErrorTranslator;
    seatsInUse: SeatsInUseCounter;
  }) {
    this.repository = repository;
    this.organizationRepository = organizationRepository;
    this.stripeSubscriptions = stripeSubscriptions;
    this.itemCalculator = itemCalculator;
    this.seatEventService = seatEventService;
    this.notifier = notifier;
    this.stripeErrors = stripeErrors;
    this.seatsInUse = seatsInUse;
    this.invoices = BillingInvoicesService.create({
      organizationRepository,
      stripeInvoices,
      stripeErrors,
    });
  }

  static create(options: {
    repository: BillingSubscriptionRepository;
    organizationRepository: BillingAccountFactsRepository;
    stripeSubscriptions: StripeSubscriptionsChannel;
    stripeInvoices: StripeInvoicesChannel;
    itemCalculator: SubscriptionItemCalculatorService;
    seatEventService?: SeatEventSubscriptionService;
    notifier: BillingSubscriptionNotifier;
    /** Classifies a payment-provider failure; the process supplies Stripe's. */
    stripeErrors: StripeErrorTranslator;
    /** Counts the full seats in use, so a seat change never goes below them. */
    seatsInUse: SeatsInUseCounter;
  }): BillingSubscriptionService {
    return new BillingSubscriptionService({
      repository: options.repository,
      organizationRepository: options.organizationRepository,
      stripeSubscriptions: options.stripeSubscriptions,
      stripeInvoices: options.stripeInvoices,
      itemCalculator: options.itemCalculator,
      seatEventService: options.seatEventService,
      notifier: options.notifier,
      stripeErrors: options.stripeErrors,
      seatsInUse: options.seatsInUse,
    });
  }

  async findLastNonCancelledSubscription(
    organizationId: string,
  ): Promise<BillingSubscriptionRecord | null> {
    return this.repository.findLastNonCancelled(organizationId);
  }

  async updateSubscriptionItems({
    organizationId,
    plan,
    upgradeMembers,
    upgradeTraces,
    totalMembers,
    totalTraces,
    quotedAt,
  }: {
    organizationId: string;
    plan: PlanType;
    upgradeMembers: boolean;
    upgradeTraces: boolean;
    totalMembers: number;
    totalTraces: number;
    quotedAt?: number;
  }): Promise<{ success: boolean }> {
    const effectiveMembers = upgradeMembers ? totalMembers : 0;
    const effectiveTraces = upgradeTraces ? totalTraces : 0;
    await this.assertFullSeatsCoverUse({ organizationId, requested: effectiveMembers });

    if (this.seatEventService) {
      const pricingModel = await this.organizationRepository.findPricingModel(organizationId);
      if (pricingModel === "SEAT_EVENT") {
        return this.seatEventService.updateSeatEventItems({
          organizationId,
          totalMembers: effectiveMembers,
          quotedAt,
        });
      }
    }

    const lastSubscription = await this.repository.findLastNonCancelled(organizationId);

    if (
      lastSubscription?.stripeSubscriptionId &&
      lastSubscription.status !== SubscriptionStatus.PENDING
    ) {
      const subscription = await this.stripeSubscriptions.getSubscription({
        subscriptionId: lastSubscription.stripeSubscriptionId,
      });
      const itemsToUpdate = this.itemCalculator.getItemsToUpdate({
        currentItems: subscription.items,
        plan,
        tracesToAdd: effectiveTraces,
        membersToAdd: effectiveMembers,
      });
      // Added seats are invoiced now, prorated, as on the seat plans.
      const addsSeats = effectiveMembers > (lastSubscription.maxMembers ?? 0);
      await this.stripeSubscriptions.updateSubscription({
        subscriptionId: lastSubscription.stripeSubscriptionId,
        change: addsSeats
          ? { items: itemsToUpdate, prorationBehavior: "always_invoice" }
          : { items: itemsToUpdate },
      });

      return { success: true };
    }

    return { success: false };
  }

  /** Refuses a seat count below the full seats in use, and below one, before any charge. */
  private async assertFullSeatsCoverUse({
    organizationId,
    requested,
  }: {
    organizationId: string;
    requested: number;
  }): Promise<void> {
    const inUse = await this.seatsInUse.countFullSeatsInUse({ organizationId });
    assertSeatsCoverUse({ seat: "full", requested, inUse });
  }

  async createOrUpdateSubscription({
    organizationId,
    baseUrl,
    plan,
    membersToAdd = 0,
    tracesToAdd = 0,
    customerId,
    currency,
    billingInterval,
    startedByUserId,
    retentionDays,
  }: {
    organizationId: string;
    baseUrl: string;
    plan: PlanType;
    membersToAdd?: number;
    tracesToAdd?: number;
    customerId: string;
    currency?: Currency;
    billingInterval?: BillingInterval;
    /** Carried on the checkout so its completion can give this person the Billing role. */
    startedByUserId?: string;
    /** Only a Growth seat checkout offers a retention choice. */
    retentionDays?: number;
  }): Promise<{ url: string | null }> {
    if (isGrowthSeatEventPlan(plan) && this.seatEventService) {
      const pricingModel = await this.organizationRepository.findPricingModel(organizationId);

      // The route answers with the checkout URL alone; the pending subscription id stays here.
      const { url } = await this.seatEventService.createSeatEventCheckout({
        organizationId,
        customerId,
        baseUrl,
        currency: currency ?? Currency.EUR,
        billingInterval: billingInterval ?? "monthly",
        membersToAdd,
        isUpgradeFromTiered: pricingModel === "TIERED",
        ...(startedByUserId ? { startedByUserId } : {}),
        ...(retentionDays === undefined ? {} : { retentionDays }),
      });
      return { url };
    }

    // Every member may start a subscription; changing or cancelling a live
    // one is the billing portal's, which only an administrator opens.
    const lastSubscription = await this.repository.findLastNonCancelled(organizationId);
    if (
      lastSubscription?.stripeSubscriptionId &&
      lastSubscription.status !== SubscriptionStatus.PENDING
    ) {
      throw new SubscriptionAlreadyActiveError();
    }

    if (plan === PlanTypes.FREE) {
      return { url: `${baseUrl}/settings/subscription` };
    }

    return this.createNewCheckout({
      organizationId,
      plan,
      tracesToAdd,
      membersToAdd,
      customerId,
      baseUrl,
      ...(startedByUserId ? { startedByUserId } : {}),
    });
  }

  async createBillingPortalSession({
    customerId,
    baseUrl,
    organizationId,
  }: {
    customerId: string;
    baseUrl: string;
    organizationId: string;
  }): Promise<{ url: string }> {
    if (this.seatEventService) {
      const pricingModel = await this.organizationRepository.findPricingModel(organizationId);
      if (pricingModel === "SEAT_EVENT") {
        return this.seatEventService.seatEventBillingPortalUrl({
          customerId,
          baseUrl,
        });
      }
    }

    return this.stripeSubscriptions.createBillingPortalSession({
      customerId,
      returnUrl: `${baseUrl}/settings/subscription`,
    });
  }

  async previewProration({
    organizationId,
    newTotalSeats,
  }: {
    organizationId: string;
    newTotalSeats: number;
  }): Promise<SeatEventProrationQuote> {
    if (!this.seatEventService) {
      throw new SeatBillingUnavailableError();
    }

    return this.seatEventService.previewProration({
      organizationId,
      newTotalSeats,
    });
  }

  /** A seat checkout and the pending subscription organization holds invitations against (C2 A). */
  async createSeatCheckout({
    organizationId,
    baseUrl,
    membersToAdd,
    customerId,
    currency,
    billingInterval,
    retentionDays,
    successPath,
    purpose,
  }: {
    organizationId: string;
    baseUrl: string;
    membersToAdd: number;
    customerId: string;
    currency?: Currency;
    billingInterval?: BillingInterval;
    retentionDays?: number;
    successPath?: string;
    purpose?: SeatPurchasePurpose;
  }): Promise<{ url: string | null; subscriptionId: string }> {
    if (!this.seatEventService) {
      throw new SeatBillingUnavailableError();
    }

    const pricingModel = await this.organizationRepository.findPricingModel(organizationId);

    return this.seatEventService.createSeatEventCheckout({
      organizationId,
      customerId,
      baseUrl,
      currency: currency ?? Currency.EUR,
      billingInterval: billingInterval ?? "monthly",
      membersToAdd,
      isUpgradeFromTiered: pricingModel === "TIERED",
      ...(retentionDays === undefined ? {} : { retentionDays }),
      ...(successPath ? { successPath } : {}),
      ...(purpose ? { purpose } : {}),
    });
  }

  async notifyProspective({
    organizationId,
    plan,
    customerName,
    customerEmail,
    note,
    actorEmail,
  }: {
    organizationId: string;
    plan: PlanType;
    customerName?: string;
    customerEmail?: string;
    note?: string;
    actorEmail: string | null;
  }): Promise<{ success: boolean }> {
    if (!actorEmail) throw new UserEmailRequiredError();

    const organization = await this.organizationRepository.findName(organizationId);
    if (!organization) {
      throw new OrganizationNotFoundError();
    }

    await this.notifier.send({
      type: "prospective",
      organizationId: organization.id,
      organizationName: organization.name,
      plan,
      customerName,
      customerEmail: customerEmail ?? actorEmail,
      note,
      actorEmail,
    });

    return { success: true };
  }

  listInvoices({ organizationId }: { organizationId: string }): Promise<BillingDisplayInvoice[]> {
    return this.invoices.listInvoices({ organizationId });
  }

  private async createNewCheckout({
    organizationId,
    plan,
    tracesToAdd,
    membersToAdd,
    customerId,
    baseUrl,
    startedByUserId,
  }: {
    organizationId: string;
    plan: PlanType;
    tracesToAdd: number;
    membersToAdd: number;
    customerId: string;
    baseUrl: string;
    startedByUserId?: string;
  }): Promise<{ url: string | null }> {
    if (!isStripePriceName(plan as StripePriceName)) {
      logger.error(
        { organizationId, plan },
        "[billing] Plan has no price in the Stripe price catalog",
      );

      throw new InvalidPlanError(plan);
    }

    const itemsToAdd: SubscriptionItemUpdate[] = this.itemCalculator.createItemsToAdd(
      plan,
      { quantity: tracesToAdd },
      { quantity: membersToAdd },
    );
    itemsToAdd.push({
      price: this.itemCalculator.prices[plan as StripePriceName],
      quantity: 1,
    });
    const subscription = await this.repository.createPending({
      organizationId,
      plan,
    });
    if (!subscription) {
      throw new SubscriptionCreationFailedError();
    }

    const basePriceId = this.itemCalculator.prices[plan as StripePriceName];
    const rawCurrency = basePriceId
      ? stripePricesFile.prices[basePriceId]?.currency?.toLowerCase()
      : undefined;
    const checkoutCurrency = rawCurrency === "usd" || rawCurrency === "eur" ? rawCurrency : "usd";
    const session = await this.stripeSubscriptions.createCheckoutSession({
      customerId,
      currency: checkoutCurrency,
      lineItems: itemsToAdd,
      successUrl: `${baseUrl}/settings/subscription?success`,
      cancelUrl: `${baseUrl}/settings/subscription`,
      clientReferenceId: `subscription_setup_${subscription.id}`,
      allowPromotionCodes: true,
      ...(startedByUserId ? { metadata: { startedByUserId } } : {}),
    });

    return { url: session.url };
  }
}
