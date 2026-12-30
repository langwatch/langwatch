import {
  type HandleEventResult,
  type StripePriceMap,
} from "@langwatch/enterprise-billing-contract";
import { HandledError } from "@langwatch/handled-error";
import { createLogger } from "@langwatch/observability";
import type Stripe from "stripe";

import type { BillingWebhookHost } from "../channels/billing-webhook-host.channel.ts";
import type { StripeSubscriptionsChannel } from "../channels/stripe-subscriptions.channel.ts";
import type { BillingWebhookOrganizationRepository } from "../repositories/billing-webhook-organization.repository.ts";
import type { BillingWebhookSubscriptionRepository } from "../repositories/billing-webhook-subscription.repository.ts";
import { BestEffortService } from "./best-effort.service.ts";
import { BillingCheckoutCompletionService } from "./billing-checkout-completion.service.ts";
import {
  BillingLicenseWebhookService,
  type LicensePurchaseHandler,
  type LicenseRenewalHandler,
} from "./billing-license-webhook.service.ts";
import type { BillingLifecycleAnnouncerService } from "./billing-lifecycle-announcer.service.ts";
import { BillingSeatInvoicePaidService } from "./billing-seat-invoice-paid.service.ts";
import type { CheckoutBillingRoles } from "./billing-starter-role.service.ts";
import {
  BillingSubscriptionLifecycleService,
  type LicenseClearer,
} from "./billing-subscription-lifecycle.service.ts";
import type { CreditPurchaseWebhookService } from "./credit-purchase-webhook.service.ts";
import type { DuplicateSubscriptionAlerts } from "./duplicate-subscription-alert.service.ts";
import type { OverPlanService } from "./over-plan.service.ts";
import type { PaymentRecoveryService, RecoveryInvoice } from "./payment-recovery.service.ts";
import type { SeatPurchaseService } from "./seat-purchase.service.ts";
import type { SubscriptionItemCalculatorService } from "./subscription-item-calculator.service.ts";

const logger = createLogger("langwatch:billing:webhookService");

const maskCustomerId = (id: string) => `${id.slice(0, 7)}...${id.slice(-4)}`;

type ItemCalculator = Pick<SubscriptionItemCalculatorService, "calculateQuantityForPrice"> & {
  readonly prices: StripePriceMap;
};

/** Stripe webhooks can arrive before subscription state is fully consistent. */
const STRIPE_EVENTUAL_CONSISTENCY_DELAY_MS = 2000;
// TECH-DEBT: This fixed delay should become a retry loop with backoff.
const waitForStripeConsistency = (delayMs: number) =>
  new Promise((resolve) => setTimeout(resolve, delayMs));

type WebhookService = {
  /**
   * Dispatches a verified Stripe event to the right handler. Transport-agnostic
   * so it's reusable from workers, replays, and tests. Unexpected throws
   * return a 500, so the queued command retries it.
   */
  handleEvent(event: Stripe.Event): Promise<HandleEventResult>;

  handleCheckoutCompleted(params: {
    subscriptionId: string;
    clientReferenceId: string | null;
    selectedCurrency?: string | null;
  }): Promise<{ earlyReturn: boolean }>;

  handleInvoicePaymentSucceeded(params: {
    subscriptionId: string;
    throwOnMissing?: boolean;
  }): Promise<void>;

  handleInvoicePaymentFailed(params: { subscriptionId: string }): Promise<void>;

  handleSubscriptionDeleted(params: { stripeSubscriptionId: string }): Promise<void>;

  handleSubscriptionUpdated(params: { subscription: Stripe.Subscription }): Promise<void>;
};

/** Failed payment recovery's reactions to invoice events (ADR-002). */
export type PaymentRecoveryHandler = Pick<
  PaymentRecoveryService,
  "paymentFailed" | "invoicePaid" | "invoiceVoided"
>;

/** The invoice fields recovery reads, from Stripe's object. */
function recoveryInvoiceOf(invoice: Stripe.Invoice): RecoveryInvoice {
  const { subscription } = invoice;
  return {
    id: invoice.id,
    subscriptionId: typeof subscription === "string" ? subscription : (subscription?.id ?? null),
    collectionMethod: invoice.collection_method ?? null,
    billingReason: invoice.billing_reason ?? null,
    amountDue: invoice.amount_due,
    currency: invoice.currency,
    number: invoice.number ?? null,
    created: invoice.created,
  };
}

/** A finalized invoice of a connected self-hosted customer completes a waiting renewal. */
export interface ConnectedBillingInvoiceEvents {
  /** Throws connected_billing_not_onboarded for a LangWatch Cloud customer. */
  getAccountByCustomer(stripeCustomerId: string): Promise<{ organizationId: string }>;
  completeRenewalIfDue(input: { organizationId: string }): Promise<unknown>;
}

type WebhookServiceOptions = {
  /** Failed payment recovery; absent where a suite composes none. */
  recovery?: PaymentRecoveryHandler;
  subscriptionRepository: BillingWebhookSubscriptionRepository;
  organizationRepository: BillingWebhookOrganizationRepository;
  stripeSubscriptions: StripeSubscriptionsChannel;
  itemCalculator: ItemCalculator;
  /** Clears a trial's licence once its subscription activates; organization owns the row. */
  licenses: LicenseClearer;
  licensePurchaseHandler?: LicensePurchaseHandler;
  licensePaymentLinkId?: string;
  licenseRenewal?: LicenseRenewalHandler;
  host: BillingWebhookHost;
  connectedBilling?: ConnectedBillingInvoiceEvents;
  /** Records the checkout and subscription changes for peers; absent where none is composed. */
  announcer?: BillingLifecycleAnnouncerService;
  /** Hands the Billing role to a checkout's starter; absent where no authz is composed. */
  billingRoles?: CheckoutBillingRoles;
  /** Marks a cancellation into Free with too many members; absent, none is marked. */
  overPlan?: Pick<OverPlanService, "downgraded">;
  /** Ops hear about a second paid seat checkout; absent, nobody does. */
  duplicates?: DuplicateSubscriptionAlerts;
  /** Raises the seat line a paid seat invoice bought; absent, only the paid fact is announced. */
  seatPurchases?: Pick<SeatPurchaseService, "settle">;
  /** How long a handler waits for Stripe to read its own writes; a consistent stand-in needs 0. */
  stripeConsistencyDelayMs?: number;
  /** Records paid credits checkouts and their disputes and refunds; absent, none are. */
  credits?: Pick<CreditPurchaseWebhookService, "route">;
};

export class EEWebhookService implements WebhookService {
  private readonly subscriptionRepository: BillingWebhookSubscriptionRepository;
  private readonly organizationRepository: BillingWebhookOrganizationRepository;
  private readonly itemCalculator: ItemCalculator;
  private readonly license: BillingLicenseWebhookService;
  private readonly host: BillingWebhookHost;
  private readonly connectedBilling?: ConnectedBillingInvoiceEvents;
  private readonly recovery?: PaymentRecoveryHandler;
  private readonly bestEffort = BestEffortService.create();
  private readonly lifecycle: BillingSubscriptionLifecycleService;
  private readonly checkout: BillingCheckoutCompletionService;
  private readonly seatInvoices: BillingSeatInvoicePaidService;
  private readonly stripeConsistencyDelayMs: number;
  private readonly credits?: Pick<CreditPurchaseWebhookService, "route">;

  private constructor({
    subscriptionRepository,
    organizationRepository,
    stripeSubscriptions,
    itemCalculator,
    licenses,
    licensePurchaseHandler,
    licensePaymentLinkId,
    licenseRenewal,
    host,
    connectedBilling,
    announcer,
    billingRoles,
    recovery,
    overPlan,
    duplicates,
    seatPurchases,
    stripeConsistencyDelayMs = STRIPE_EVENTUAL_CONSISTENCY_DELAY_MS,
    credits,
  }: WebhookServiceOptions) {
    this.credits = credits;
    this.stripeConsistencyDelayMs = stripeConsistencyDelayMs;
    this.subscriptionRepository = subscriptionRepository;
    this.organizationRepository = organizationRepository;
    this.itemCalculator = itemCalculator;
    this.license = BillingLicenseWebhookService.create({
      stripeSubscriptions,
      ...(licensePurchaseHandler ? { licensePurchaseHandler } : {}),
      ...(licensePaymentLinkId ? { licensePaymentLinkId } : {}),
      ...(licenseRenewal ? { licenseRenewal } : {}),
    });
    this.host = host;
    this.connectedBilling = connectedBilling;
    this.recovery = recovery;
    this.seatInvoices = BillingSeatInvoicePaidService.create({
      organizations: organizationRepository,
      ...(seatPurchases ? { seatPurchases } : {}),
      ...(announcer ? { announcer } : {}),
    });
    this.checkout = BillingCheckoutCompletionService.create({
      subscriptionRepository,
      organizationRepository,
      stripeSubscriptions,
      itemCalculator,
      licenses,
      host,
      ...(announcer ? { announcer } : {}),
      ...(billingRoles ? { billingRoles } : {}),
      ...(duplicates ? { duplicates } : {}),
      stripeConsistencyDelayMs: this.stripeConsistencyDelayMs,
    });
    this.lifecycle = BillingSubscriptionLifecycleService.create({
      subscriptionRepository,
      organizationRepository,
      licenses,
      stripeSubscriptions,
      itemCalculator,
      host,
      ...(announcer ? { announcer } : {}),
      ...(overPlan ? { overPlan } : {}),
      stripeConsistencyDelayMs: this.stripeConsistencyDelayMs,
    });
  }

  static create(options: WebhookServiceOptions): EEWebhookService {
    return new EEWebhookService(options);
  }

  async handleEvent(event: Stripe.Event): Promise<HandleEventResult> {
    try {
      const credits = await this.credits?.route(event);
      if (credits?.outcome === "handled") return credits.result;

      if (
        event.type === "checkout.session.completed" ||
        event.type === "checkout.session.async_payment_succeeded"
      ) {
        const purchase = await this.license.routePurchase(event);
        if (purchase.outcome === "handled") return purchase.result;
      }

      if (event.type === "checkout.session.expired") {
        await this.checkout.dispatchCheckoutExpired({ event });
        return { status: "ok" };
      }

      const settled = await this.routeSettledInvoice(event);
      if (settled) return settled;

      if (
        event.type === "checkout.session.completed" ||
        event.type === "invoice.payment_succeeded" ||
        event.type === "invoice.payment_failed"
      ) {
        return await this.routeCheckoutOrInvoice(event);
      }

      if (event.type === "invoice.finalized") {
        return await this.routeConnectedInvoiceFinalized(event);
      }

      if (
        event.type === "customer.subscription.deleted" ||
        event.type === "customer.subscription.updated"
      ) {
        return await this.routeSubscriptionLifecycle(event);
      }

      logger.info(
        { eventType: event.type, eventId: event.id },
        "[stripeWebhook] Ignoring unhandled event type",
      );

      return { status: "ok" };
    } catch (error) {
      logger.error(
        {
          error,
          eventType: event.type,
          eventId: event.id,
        },
        "[stripeWebhook] Unhandled error processing event",
      );

      return {
        status: "error",
        httpStatus: 500,
        message: "Webhook processing error",
      };
    }
  }

  /**
   * A paid, voided or written-off invoice: licence renewal first, then failed payment recovery.
   * Null lets `invoice.payment_succeeded` go on to the subscription sync.
   */
  private async routeSettledInvoice(event: Stripe.Event): Promise<HandleEventResult | null> {
    if (event.type === "invoice.paid" || event.type === "invoice.payment_succeeded") {
      const renewal = await this.license.routeRenewal(event);
      if (renewal.outcome === "handled") return renewal.result;
      // Both paid events of one invoice arrive; only the write that closes the case mails.
      await this.recovery?.invoicePaid({ invoice: recoveryInvoiceOf(event.data.object) });
      if (event.type === "invoice.paid") await this.seatInvoices.invoicePaid(event.data.object);
      return event.type === "invoice.paid" ? { status: "ok" } : null;
    }
    if (event.type === "invoice.voided") {
      await this.recovery?.invoiceVoided({ invoice: recoveryInvoiceOf(event.data.object) });
      return { status: "ok" };
    }
    // Still payable, so the case stays open: no plan back without payment.
    if (event.type === "invoice.marked_uncollectible") return { status: "ok" };
    return null;
  }

  private async routeConnectedInvoiceFinalized(
    event: Stripe.Event & { type: "invoice.finalized" },
  ): Promise<HandleEventResult> {
    const invoice = event.data.object;
    const customerId =
      typeof invoice.customer === "string" ? invoice.customer : invoice.customer?.id;
    if (!this.connectedBilling || !customerId) return { status: "ok" };

    const account = await this.connectedBilling
      .getAccountByCustomer(customerId)
      .catch((error: unknown) => {
        if (HandledError.isHandled(error) && error.code === "connected_billing_not_onboarded") {
          return null;
        }
        throw error;
      });
    if (!account) return { status: "ok" };

    await this.connectedBilling.completeRenewalIfDue({ organizationId: account.organizationId });
    logger.info(
      { eventId: event.id, organizationId: account.organizationId },
      "[stripeWebhook] Connected customer invoice finalized",
    );

    return { status: "ok" };
  }

  private async routeCheckoutOrInvoice(
    event: Stripe.Event & {
      type: "checkout.session.completed" | "invoice.payment_succeeded" | "invoice.payment_failed";
    },
  ): Promise<HandleEventResult> {
    const paymentIntent = event.data.object as Stripe.Checkout.Session | Stripe.Invoice;

    const subscriptionId =
      typeof paymentIntent.subscription === "string"
        ? paymentIntent.subscription
        : paymentIntent.subscription?.id;

    if (!subscriptionId) {
      logger.info(
        { eventType: event.type, eventId: event.id },
        "[stripeWebhook] Event has no subscription id — skipping",
      );

      return { status: "ok" };
    }

    // Customer/organization lookup is best-effort for analytics only.
    // Core handlers only need subscriptionId (+ client_reference_id for
    // checkout) — dropping the work here would ACK the event to Stripe
    // (no retry) while leaving the DB subscription PENDING.
    const customerId =
      typeof paymentIntent.customer === "string"
        ? paymentIntent.customer
        : paymentIntent.customer?.id;

    const organization = customerId
      ? await this.organizationRepository.findByStripeCustomerId(customerId)
      : null;

    if (customerId && !organization) {
      logger.warn(
        {
          eventType: event.type,
          eventId: event.id,
          customerId: maskCustomerId(customerId),
        },
        "[stripeWebhook] No organization found for customer — proceeding without analytics",
      );
    }

    switch (event.type) {
      case "checkout.session.completed":
        await this.checkout.dispatchCheckoutCompleted({
          event: event as Stripe.Event & { type: "checkout.session.completed" },
          subscriptionId,
          customerId,
          organizationId: organization?.id ?? null,
        });
        return { status: "ok" };

      case "invoice.payment_succeeded":
        await this.handleInvoicePaymentSucceeded({ subscriptionId });
        return { status: "ok" };

      case "invoice.payment_failed":
        await this.handleInvoicePaymentFailed({ subscriptionId });
        await this.recovery?.paymentFailed({
          invoice: recoveryInvoiceOf(event.data.object as Stripe.Invoice),
        });
        return { status: "ok" };
    }
  }

  private async routeSubscriptionLifecycle(
    event: Stripe.Event & {
      type: "customer.subscription.deleted" | "customer.subscription.updated";
    },
  ): Promise<HandleEventResult> {
    const subscription = event.data.object as Stripe.Subscription;
    if (!subscription.id) {
      logger.info(
        { eventType: event.type, eventId: event.id },
        "[stripeWebhook] Subscription event has no id — skipping",
      );

      return { status: "ok" };
    }

    if (event.type === "customer.subscription.deleted") {
      await this.handleSubscriptionDeleted({
        stripeSubscriptionId: subscription.id,
      });
    } else {
      // Apply what Stripe holds now: a delayed or retried update's body may be older than
      // the state its newer event already wrote.
      await this.lifecycle.handleSubscriptionUpdatedFromStripe({
        stripeSubscriptionId: subscription.id,
      });
    }

    return { status: "ok" };
  }

  async handleCheckoutCompleted(params: {
    subscriptionId: string;
    clientReferenceId: string | null;
    selectedCurrency?: string | null;
  }): Promise<{ earlyReturn: boolean }> {
    return this.checkout.handleCheckoutCompleted(params);
  }

  async handleInvoicePaymentSucceeded({
    subscriptionId,
    throwOnMissing,
  }: {
    subscriptionId: string;
    throwOnMissing?: boolean;
  }): Promise<void> {
    await this.lifecycle.syncInvoicePaymentSuccess({ subscriptionId, throwOnMissing });
  }

  async handleInvoicePaymentFailed({ subscriptionId }: { subscriptionId: string }): Promise<void> {
    await waitForStripeConsistency(this.stripeConsistencyDelayMs);

    const currentSubscription = await this.subscriptionRepository.findByStripeId(subscriptionId);

    if (!currentSubscription) {
      logger.warn(
        { subscriptionId },
        "[stripeWebhook] No subscription record for payment failure, skipping",
      );

      return;
    }

    await this.subscriptionRepository.recordPaymentFailure({
      id: currentSubscription.id,
      currentStatus: currentSubscription.status,
    });
  }

  async handleSubscriptionDeleted(params: { stripeSubscriptionId: string }): Promise<void> {
    await this.lifecycle.handleSubscriptionDeleted(params);
  }

  async handleSubscriptionUpdated(params: { subscription: Stripe.Subscription }): Promise<void> {
    await this.lifecycle.handleSubscriptionUpdated(params);
  }
}
