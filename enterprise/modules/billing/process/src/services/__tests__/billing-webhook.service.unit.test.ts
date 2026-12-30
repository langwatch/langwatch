import { SubscriptionStatus } from "@langwatch/enterprise-billing-contract";
import type { LicensingApi } from "@langwatch/enterprise-licensing-contract";
import { traced } from "@langwatch/observability/node";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { prismaDouble } from "@langwatch/test-harness/client-doubles/prisma";
import { Temporal } from "@langwatch/time";
import type Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";

import { MemoryStripeSubscriptionsChannel } from "../../channels/memory/memory.stripe-subscriptions.channel.ts";
import type { RecordSubscriptionStartedCommandData } from "../../eventing/billing-lifecycle.events.ts";
import { type BillingWebhookHost, type SubscriptionWithOrg } from "../../index.ts";
import { type BillingWebhookOrganizationRepository } from "../../repositories/billing-webhook-organization.repository.ts";
import { type BillingWebhookSubscriptionRepository } from "../../repositories/billing-webhook-subscription.repository.ts";
import { MemoryBillingStore } from "../../repositories/memory/memory.billing.store.ts";
import { MemoryBillingSubscriptionRepository } from "../../repositories/memory/memory.subscription.repository.ts";
import { PrismaBillingSubscriptionRepository } from "../../repositories/prisma/prisma.subscription.repository.ts";
import { type BillingSubscriptionRecord } from "../../repositories/subscription.repository.ts";
import type {
  BillingSubscription,
  BillingSubscriptionItem,
} from "../../rules/billing-stripe-shapes.rules.ts";
import { ANNUAL_EVENTS_BILLING_THRESHOLD } from "../annual-events-billing-threshold.service.ts";
import { BillingLifecycleAnnouncerService } from "../billing-lifecycle-announcer.service.ts";
import { EEWebhookService } from "../billing-stripe-webhook.service.ts";

const mockSendSlackSubscriptionEvent = vi.fn().mockResolvedValue(undefined);
const mockSendSlackBillingThresholdFailureAlert = vi.fn().mockResolvedValue(undefined);

const createMockHost = (): {
  [K in keyof BillingWebhookHost]: Mock<BillingWebhookHost[K]>;
} => ({
  sendSlackSubscriptionEvent: mockSendSlackSubscriptionEvent,
  sendSlackBillingThresholdFailureAlert: mockSendSlackBillingThresholdFailureAlert,
  sendSlackAccountPaymentFailed: vi.fn().mockResolvedValue(undefined),
});

const createMockBillingSubscription = (): {
  [K in keyof BillingWebhookSubscriptionRepository]: Mock<BillingWebhookSubscriptionRepository[K]>;
} => ({
  findLastNonCancelled: vi.fn(),
  createPending: vi.fn(),
  updateStatus: vi.fn(),
  updatePlan: vi.fn(),
  findByStripeId: vi.fn(),
  linkStripeId: vi.fn(),
  activate: vi.fn(),
  recordPaymentFailure: vi.fn(),
  cancel: vi.fn(),
  cancelTrialSubscriptions: vi.fn(),
  findSupersededBySeatEvent: vi.fn(),
  findLiveUnlinkedBeside: vi.fn().mockResolvedValue([]),
  findLiveLinkedBeside: vi.fn().mockResolvedValue([]),
  adoptCheckout: vi.fn(),
  cancelPendingCheckout: vi.fn().mockResolvedValue([]),
  updateQuantities: vi.fn(),
});

const createMockOrganizationRepository = (): {
  [K in keyof BillingWebhookOrganizationRepository]: Mock<BillingWebhookOrganizationRepository[K]>;
} => ({
  findByStripeCustomerId: vi.fn(),
  findNameById: vi.fn(),
  isOnSeatEventPricing: vi.fn().mockResolvedValue(false),
});

const ORGANIZATION_ROW_COMMANDS = [
  "recordPlanLimitAlertSent",
  "recordCheckoutCurrencySelected",
  "recordPricingModelChanged",
  "recordSeatCheckoutPaid",
  "recordSeatCheckoutsAbandoned",
  "recordOverPlanChanged",
  "recordSeatInvoicePaid",
] as const;
type OrganizationRowCommand = (typeof ORGANIZATION_ROW_COMMANDS)[number];

/**
 * A real announcer whose organisation-row facts (R42) are recorded in `sent`; `refuse` names
 * the one sender that rejects, as a lifecycle store that cannot take the fact would.
 */
function recordingAnnouncer(refuse?: OrganizationRowCommand) {
  const sent: { command: OrganizationRowCommand; payload: Record<string, unknown> }[] = [];
  const unused = {
    sendBatch: async () => {},
    close: async () => {},
    waitUntilReady: async () => {},
  };
  const quiet = { send: async () => {}, ...unused };
  const rowSender = (command: OrganizationRowCommand) => ({
    send: async (payload: Record<string, unknown>) => {
      if (command === refuse) throw new Error(`${command} refused`);
      sent.push({ command, payload });
    },
    ...unused,
  });
  const announcer = BillingLifecycleAnnouncerService.create({
    subscriptions: { findActive: async () => null },
    organizations: { findActiveMemberIds: async () => [] },
    resourceLimitAlerts: { notifyResourceLimitReached: async () => {} },
    planLimitAlerts: { notifyPlanLimitReached: async () => {} },
    billingOrganizations: {
      getOrganizationForBilling: async () => ({ outcome: "not_usage_billed" }),
    },
  });
  announcer.connect({
    recordSubscriptionChanged: quiet,
    recordSubscriptionStarted: quiet,
    recordCheckoutCompleted: quiet,
    recordUsageBillingChanged: quiet,
    recordAudit: quiet,
    recordPlanLimitAlertSent: rowSender("recordPlanLimitAlertSent"),
    recordCheckoutCurrencySelected: rowSender("recordCheckoutCurrencySelected"),
    recordPricingModelChanged: rowSender("recordPricingModelChanged"),
    recordSeatCheckoutPaid: rowSender("recordSeatCheckoutPaid"),
    recordSeatCheckoutsAbandoned: rowSender("recordSeatCheckoutsAbandoned"),
    recordOverPlanChanged: rowSender("recordOverPlanChanged"),
    recordSeatInvoicePaid: rowSender("recordSeatInvoicePaid"),
    recordCreditsPurchased: quiet,
  });
  return { announcer, sent };
}

const createMockItemCalculator = () => ({
  calculateQuantityForPrice: vi.fn().mockReturnValue(0),
  prices: {
    PRO: "price_pro",
    GROWTH: "price_growth",
    LAUNCH: "price_launch",
    LAUNCH_ANNUAL: "price_launch_annual",
    ACCELERATE: "price_accelerate",
    ACCELERATE_ANNUAL: "price_acc_annual",
    LAUNCH_USERS: "price_launch_users",
    ACCELERATE_USERS: "price_acc_users",
    LAUNCH_ANNUAL_USERS: "price_launch_annual_users",
    ACCELERATE_ANNUAL_USERS: "price_acc_annual_users",
    LAUNCH_TRACES_10K: "price_launch_traces",
    ACCELERATE_TRACES_100K: "price_acc_traces",
    LAUNCH_ANNUAL_TRACES_10K: "price_launch_annual_traces",
    ACCELERATE_ANNUAL_TRACES_100K: "price_acc_annual_traces",
    GROWTH_SEAT_EUR_MONTHLY: "price_growth_seat_eur_monthly",
    GROWTH_SEAT_EUR_ANNUAL: "price_growth_seat_eur_annual",
    GROWTH_SEAT_USD_MONTHLY: "price_growth_seat_usd_monthly",
    GROWTH_SEAT_USD_ANNUAL: "price_growth_seat_usd_annual",
    GROWTH_EVENTS_EUR_MONTHLY: "price_growth_events_eur_monthly",
    GROWTH_EVENTS_EUR_ANNUAL: "price_growth_events_eur_annual",
    GROWTH_EVENTS_USD_MONTHLY: "price_growth_events_usd_monthly",
    GROWTH_EVENTS_USD_ANNUAL: "price_growth_events_usd_annual",
    GROWTH_EVENTS_EUR_MONTHLY_UNTIL_MAR_2026: "price_growth_events_eur_monthly_until_mar_2026",
    GROWTH_EVENTS_EUR_ANNUAL_UNTIL_MAR_2026: "price_growth_events_eur_annual_until_mar_2026",
    GROWTH_EVENTS_USD_MONTHLY_UNTIL_MAR_2026: "price_growth_events_usd_monthly_until_mar_2026",
    GROWTH_EVENTS_USD_ANNUAL_UNTIL_MAR_2026: "price_growth_events_usd_annual_until_mar_2026",
    DEVELOPER_SEAT_EUR_MONTHLY: "price_developer_seat_eur_monthly",
  },
});

const makeSubscription = (
  overrides: Partial<BillingSubscriptionRecord> = {},
): BillingSubscriptionRecord => ({
  id: "sub_db_1",
  organizationId: "org_123",
  status: SubscriptionStatus.PENDING,
  plan: "LAUNCH",
  stripeSubscriptionId: "sub_stripe_1",
  createdAt: Temporal.Now.instant(),
  startDate: Temporal.Now.instant(),
  endDate: null,
  lastPaymentFailedDate: null,
  seatsKept: null,
  seatsKeptUntil: null,
  maxMembers: null,
  maxMembersLite: null,
  maxMembersDeveloper: null,
  maxMessagesPerMonth: null,
  ...overrides,
});

const makeSubscriptionWithOrg = (
  overrides: Partial<BillingSubscriptionRecord> & {
    organization?: Partial<SubscriptionWithOrg["organization"]>;
  } = {},
): SubscriptionWithOrg => {
  const { organization, ...subscriptionOverrides } = overrides;
  return {
    ...makeSubscription(subscriptionOverrides),
    organization: {
      id: "org_123",
      name: "Acme",
      stripeCustomerId: null,
      ...organization,
    },
  };
};

/** Stripe's subscription as the webhook path reads it: active, no threshold, no items. */
const stripeSubscription = (overrides: Partial<BillingSubscription> = {}): BillingSubscription => ({
  id: "sub_stripe_1",
  status: "active",
  canceledAt: null,
  billingThreshold: null,
  items: [],
  ...overrides,
});

/** A subscription line billing the given price. */
const itemFor = (priceId: string): BillingSubscriptionItem => ({
  id: `si_${priceId}`,
  priceId,
  createdAt: 1_700_000_000,
  unitAmount: null,
  interval: null,
});

/** The subscriptions twin holding the given subscriptions, or the default active one. */
const subscriptionsTwin = (...held: BillingSubscription[]) => {
  const twin = MemoryStripeSubscriptionsChannel.create();
  for (const subscription of held.length > 0 ? held : [stripeSubscription()]) {
    twin.seed({ subscription });
  }
  return twin;
};

/** The organizations licensing reports holding a licence, and those it was asked to clear. */
const licensedOrganizations = new Set<string>();
const clearedLicenses: { organizationId: string }[] = [];
const licenses = createApiFixture<LicensingApi>({
  getLicenseStatus: async (organizationId) =>
    licensedOrganizations.has(organizationId)
      ? { hasLicense: true, valid: false, corrupted: true }
      : { hasLicense: false, valid: false },
  removeLicense: async (organizationId) => {
    clearedLicenses.push({ organizationId });
    return { removed: true };
  },
});

describe("EEWebhookService", () => {
  let subRepo: ReturnType<typeof createMockBillingSubscription>;
  let orgRepo: ReturnType<typeof createMockOrganizationRepository>;
  let itemCalculator: ReturnType<typeof createMockItemCalculator>;
  let stripeSubscriptions: MemoryStripeSubscriptionsChannel;
  let host: ReturnType<typeof createMockHost>;
  let service: EEWebhookService;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    clearedLicenses.length = 0;
    licensedOrganizations.clear();
    subRepo = createMockBillingSubscription();
    orgRepo = createMockOrganizationRepository();
    itemCalculator = createMockItemCalculator();
    stripeSubscriptions = subscriptionsTwin();
    host = createMockHost();
    service = EEWebhookService.create({
      licenses,
      subscriptionRepository: subRepo,
      organizationRepository: orgRepo,
      stripeSubscriptions,
      itemCalculator,
      host: host,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("when handling subscription update events", () => {
    const updatedEvent = (overrides: Partial<Stripe.Subscription> = {}) =>
      createApiFixture<Stripe.CustomerSubscriptionUpdatedEvent>({
        id: "evt_subscription_updated",
        type: "customer.subscription.updated",
        data: {
          object: createApiFixture<Stripe.Subscription>({
            id: "sub_stripe_1",
            status: "active",
            ended_at: null,
            items: createApiFixture<Stripe.ApiList<Stripe.SubscriptionItem>>({ data: [] }),
            ...overrides,
          }),
        },
      });

    /** @scenario "A delayed subscription update keeps the state Stripe currently holds" */
    it("applies the provider's newer quantities instead of the event's older ones", async () => {
      subRepo.findByStripeId.mockResolvedValue(
        makeSubscription({ status: SubscriptionStatus.ACTIVE, plan: "LAUNCH" }),
      );
      subRepo.updateQuantities.mockResolvedValue({
        outcome: "updated",
        subscription: makeSubscriptionWithOrg({ status: SubscriptionStatus.ACTIVE }),
      });
      stripeSubscriptions.seed({
        subscription: stripeSubscription({
          items: [
            { ...itemFor("price_launch_users"), quantity: 9 },
            { ...itemFor("price_launch_traces"), quantity: 3 },
          ],
        }),
      });
      itemCalculator.calculateQuantityForPrice
        .mockReturnValueOnce(9) // users
        .mockReturnValueOnce(30_000); // traces

      const promise = service.handleEvent(
        updatedEvent({
          items: createApiFixture<Stripe.ApiList<Stripe.SubscriptionItem>>({
            data: [
              createApiFixture<Stripe.SubscriptionItem>({
                price: createApiFixture<Stripe.Price>({ id: "price_launch_users" }),
                quantity: 2,
              }),
            ],
          }),
        }),
      );
      await vi.advanceTimersByTimeAsync(2000);
      const result = await promise;

      expect(result).toEqual({ status: "ok" });
      expect(itemCalculator.calculateQuantityForPrice).toHaveBeenNthCalledWith(1, {
        priceId: "price_launch_users",
        quantity: 9,
        plan: "LAUNCH",
      });
      expect(subRepo.updateQuantities).toHaveBeenCalledWith({
        id: "sub_db_1",
        maxMembers: 9,
        maxMessagesPerMonth: 30_000,
      });
    });

    /** @scenario "A retried subscription update keeps a cancelled subscription cancelled" */
    it("keeps a cancelled subscription cancelled when an older active update is retried", async () => {
      subRepo.findByStripeId.mockResolvedValue(
        makeSubscription({ status: SubscriptionStatus.CANCELLED }),
      );
      stripeSubscriptions.seed({
        subscription: stripeSubscription({
          status: "canceled",
          canceledAt: 1_700_000_000,
        }),
      });

      const promise = service.handleEvent(updatedEvent({ status: "active" }));
      await vi.advanceTimersByTimeAsync(2000);
      const result = await promise;

      expect(result).toEqual({ status: "ok" });
      expect(subRepo.updateQuantities).not.toHaveBeenCalled();
      expect(subRepo.cancel).not.toHaveBeenCalled();
    });

    /** @scenario "A cancellation racing an active update keeps the subscription cancelled" */
    it("skips activation effects when the subscription was cancelled before the update landed", async () => {
      const recorded = recordingAnnouncer();
      const activated = vi.spyOn(recorded.announcer, "subscriptionActivated");
      const localService = EEWebhookService.create({
        licenses,
        subscriptionRepository: subRepo,
        organizationRepository: orgRepo,
        stripeSubscriptions,
        itemCalculator,
        host,
        announcer: recorded.announcer,
      });
      licensedOrganizations.add("org_123");
      subRepo.findByStripeId.mockResolvedValue(
        makeSubscription({
          status: SubscriptionStatus.ACTIVE,
          plan: "GROWTH_SEAT_USD_MONTHLY",
        }),
      );
      subRepo.updateQuantities.mockResolvedValue({
        outcome: "updated",
        subscription: makeSubscriptionWithOrg({
          status: SubscriptionStatus.CANCELLED,
          plan: "GROWTH_SEAT_USD_MONTHLY",
        }),
      });
      stripeSubscriptions.seed({
        subscription: stripeSubscription({
          items: [{ ...itemFor("price_growth_seat_usd_monthly"), quantity: 4 }],
        }),
      });

      const promise = localService.handleEvent(updatedEvent({ status: "active" }));
      await vi.advanceTimersByTimeAsync(2000);
      const result = await promise;

      expect(result).toEqual({ status: "ok" });
      expect(subRepo.updateQuantities).toHaveBeenCalledWith(
        expect.objectContaining({ id: "sub_db_1", maxMembers: 4, maxMembersDeveloper: 0 }),
      );
      expect(clearedLicenses).toEqual([]);
      expect(mockSendSlackSubscriptionEvent).not.toHaveBeenCalled();
      expect(activated).not.toHaveBeenCalled();
      expect(subRepo.findSupersededBySeatEvent).not.toHaveBeenCalled();
    });

    /** @scenario "A subscription cancelled mid-update is not announced as started" */
    it("does not announce a subscription that resolved cancelled while activating", async () => {
      const recorded = recordingAnnouncer();
      const activated = vi.spyOn(recorded.announcer, "subscriptionActivated");
      const localService = EEWebhookService.create({
        licenses,
        subscriptionRepository: subRepo,
        organizationRepository: orgRepo,
        stripeSubscriptions,
        itemCalculator,
        host,
        announcer: recorded.announcer,
      });
      subRepo.findByStripeId.mockResolvedValue(
        makeSubscription({ status: SubscriptionStatus.PENDING }),
      );
      subRepo.updateQuantities.mockResolvedValue({
        outcome: "updated",
        subscription: makeSubscriptionWithOrg({ status: SubscriptionStatus.CANCELLED }),
      });

      const promise = localService.handleEvent(updatedEvent({ status: "active" }));
      await vi.advanceTimersByTimeAsync(2000);
      const result = await promise;

      expect(result).toEqual({ status: "ok" });
      expect(activated).not.toHaveBeenCalled();
      expect(mockSendSlackSubscriptionEvent).not.toHaveBeenCalled();
    });
  });

  describe("handleCheckoutCompleted()", () => {
    describe("when client reference ID is missing", () => {
      /** @scenario Checkout without a reference ID is ignored */
      it("returns early", async () => {
        const result = await service.handleCheckoutCompleted({
          subscriptionId: "sub_1",
          clientReferenceId: null,
        });

        expect(result.earlyReturn).toBe(true);
        expect(subRepo.linkStripeId).not.toHaveBeenCalled();
      });
    });

    describe("when client reference ID exists", () => {
      it("strips subscription_setup_ prefix and links Stripe subscription", async () => {
        subRepo.linkStripeId.mockResolvedValue({ count: 1 });
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({ status: SubscriptionStatus.PENDING }),
        );
        subRepo.activate.mockResolvedValue({
          outcome: "activated",
          subscription: makeSubscriptionWithOrg({ status: SubscriptionStatus.ACTIVE }),
        });

        const promise = service.handleCheckoutCompleted({
          subscriptionId: "sub_stripe_1",
          clientReferenceId: "subscription_setup_sub_db_1",
        });

        await vi.advanceTimersByTimeAsync(2000);
        const result = await promise;

        expect(result.earlyReturn).toBe(false);
        expect(subRepo.linkStripeId).toHaveBeenCalledWith({
          id: "sub_db_1",
          stripeSubscriptionId: "sub_stripe_1",
        });
      });

      /** @scenario "A checkout completion grants the plan the customer paid for" */
      /** @scenario Successful checkout links and activates the subscription */
      it("activates subscription and cancels trial subscriptions", async () => {
        subRepo.linkStripeId.mockResolvedValue({ count: 1 });
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({ status: SubscriptionStatus.PENDING }),
        );
        subRepo.activate.mockResolvedValue({
          outcome: "activated",
          subscription: makeSubscriptionWithOrg({ status: SubscriptionStatus.ACTIVE }),
        });

        const promise = service.handleCheckoutCompleted({
          subscriptionId: "sub_stripe_1",
          clientReferenceId: "subscription_setup_sub_db_1",
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(subRepo.activate).toHaveBeenCalledWith({
          id: "sub_db_1",
          previousStatus: SubscriptionStatus.PENDING,
        });
        expect(subRepo.cancelTrialSubscriptions).toHaveBeenCalledWith("org_123");
      });

      /** @scenario Checkout fails when no subscription matches the reference */
      it("throws SubscriptionRecordNotFoundError when no subscription matches", async () => {
        subRepo.linkStripeId.mockResolvedValue({ count: 0 });

        // The code is the contract; the sentence beside it is copy.
        await expect(
          service.handleCheckoutCompleted({
            subscriptionId: "sub_stripe_1",
            clientReferenceId: "subscription_setup_sub_db_1",
          }),
        ).rejects.toMatchObject({ code: "subscription_sync_failed" });
      });

      /** @scenario Checkout succeeds even when currency persistence fails */
      /** @scenario A checkout whose follow-up fails still grants the plan and is redelivered */
      /** @scenario "A billing write whose fact cannot be recorded fails its caller" */
      it("still activates, then raises when the currency fact cannot be recorded", async () => {
        service = EEWebhookService.create({
          licenses,
          subscriptionRepository: subRepo,
          organizationRepository: orgRepo,
          stripeSubscriptions,
          itemCalculator,
          host: host,
          announcer: recordingAnnouncer("recordCheckoutCurrencySelected").announcer,
        });
        subRepo.linkStripeId.mockResolvedValue({ count: 1 });
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({ status: SubscriptionStatus.PENDING }),
        );
        subRepo.activate.mockResolvedValue({
          outcome: "activated",
          subscription: makeSubscriptionWithOrg({ status: SubscriptionStatus.ACTIVE }),
        });

        const promise = service.handleCheckoutCompleted({
          subscriptionId: "sub_stripe_1",
          clientReferenceId: "subscription_setup_sub_db_1",
          selectedCurrency: "EUR",
        });
        promise.catch(() => undefined);

        await vi.advanceTimersByTimeAsync(2000);
        await expect(promise).rejects.toThrow("recordCheckoutCurrencySelected refused");

        expect(subRepo.activate).toHaveBeenCalled();
        expect(subRepo.cancelTrialSubscriptions).toHaveBeenCalledWith("org_123");
      });

      /**
       * The webhook service reaches every side effect through the tracing
       * proxy it is published with, so the currency the checkout selected is
       * normalized through that proxy before it is persisted.
       */
      describe("when the service is published as the app publishes it", () => {
        let recorded: ReturnType<typeof recordingAnnouncer>;
        const published = () => {
          recorded = recordingAnnouncer();
          return traced(
            EEWebhookService.create({
              licenses,
              subscriptionRepository: subRepo,
              organizationRepository: orgRepo,
              stripeSubscriptions,
              itemCalculator,
              host: host,
              announcer: recorded.announcer,
            }),
            "EEWebhookService",
          );
        };
        const currencyFacts = () =>
          recorded.sent.filter(({ command }) => command === "recordCheckoutCurrencySelected");

        const completeCheckout = async (selectedCurrency?: string) => {
          subRepo.linkStripeId.mockResolvedValue({ count: 1 });
          subRepo.findByStripeId.mockResolvedValue(
            makeSubscription({ status: SubscriptionStatus.PENDING }),
          );
          subRepo.activate.mockResolvedValue({
            outcome: "activated",
            subscription: makeSubscriptionWithOrg({ status: SubscriptionStatus.ACTIVE }),
          });

          const promise = published().handleCheckoutCompleted({
            subscriptionId: "sub_stripe_1",
            clientReferenceId: "subscription_setup_sub_db_1",
            selectedCurrency,
          });
          await vi.advanceTimersByTimeAsync(2000);
          await promise;
        };

        /** @scenario "A checkout in a chosen currency writes that currency onto the organization" */
        it("records the selected currency as the fact organization applies", async () => {
          await completeCheckout("EUR");

          expect(currencyFacts()).toEqual([
            {
              command: "recordCheckoutCurrencySelected",
              payload: expect.objectContaining({ organizationId: "org_123", currency: "EUR" }),
            },
          ]);
        });

        it("records nothing for a currency it does not accept", async () => {
          await completeCheckout("GBP");

          expect(currencyFacts()).toEqual([]);
        });
      });

      /** @scenario Checkout succeeds even when invite approval fails */
      it("still activates, then raises when the paid-checkout fact cannot be recorded", async () => {
        service = EEWebhookService.create({
          licenses,
          subscriptionRepository: subRepo,
          organizationRepository: orgRepo,
          stripeSubscriptions,
          itemCalculator,
          host: host,
          announcer: recordingAnnouncer("recordSeatCheckoutPaid").announcer,
        });

        subRepo.linkStripeId.mockResolvedValue({ count: 1 });
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({ status: SubscriptionStatus.PENDING }),
        );
        subRepo.activate.mockResolvedValue({
          outcome: "activated",
          subscription: makeSubscriptionWithOrg({ status: SubscriptionStatus.ACTIVE }),
        });

        const promise = service.handleCheckoutCompleted({
          subscriptionId: "sub_stripe_1",
          clientReferenceId: "subscription_setup_sub_db_1",
        });
        promise.catch(() => undefined);

        await vi.advanceTimersByTimeAsync(2000);
        await expect(promise).rejects.toThrow("recordSeatCheckoutPaid refused");

        expect(subRepo.activate).toHaveBeenCalled();
        expect(subRepo.cancelTrialSubscriptions).toHaveBeenCalledWith("org_123");
      });

      /** @scenario Checkout succeeds without an invite approval mechanism */
      it("completes without invite approver", async () => {
        subRepo.linkStripeId.mockResolvedValue({ count: 1 });
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({ status: SubscriptionStatus.PENDING }),
        );
        subRepo.activate.mockResolvedValue({
          outcome: "activated",
          subscription: makeSubscriptionWithOrg({ status: SubscriptionStatus.ACTIVE }),
        });

        const promise = service.handleCheckoutCompleted({
          subscriptionId: "sub_stripe_1",
          clientReferenceId: "subscription_setup_sub_db_1",
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        // No invite approver configured — should not throw
        expect(subRepo.activate).toHaveBeenCalled();
      });
    });

    describe("when the new subscription bills events annually", () => {
      const setupLinkedCheckout = () => {
        subRepo.linkStripeId.mockResolvedValue({ count: 1 });
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({ status: SubscriptionStatus.PENDING }),
        );
        subRepo.activate.mockResolvedValue({
          outcome: "activated",
          subscription: makeSubscriptionWithOrg({ status: SubscriptionStatus.ACTIVE }),
        });
      };

      const annualStripeSubscription = () =>
        stripeSubscription({
          items: [
            itemFor(itemCalculator.prices.GROWTH_SEAT_USD_ANNUAL),
            itemFor(itemCalculator.prices.GROWTH_EVENTS_USD_ANNUAL),
          ],
        });

      /** @scenario An annual subscription gets a billing threshold after checkout completes */
      it("sets the billing threshold on the Stripe subscription", async () => {
        setupLinkedCheckout();
        stripeSubscriptions.seed({ subscription: annualStripeSubscription() });

        const promise = service.handleCheckoutCompleted({
          subscriptionId: "sub_stripe_1",
          clientReferenceId: "subscription_setup_sub_db_1",
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(stripeSubscriptions.updates).toEqual([
          {
            subscriptionId: "sub_stripe_1",
            change: {
              billingThreshold: {
                amountGte: ANNUAL_EVENTS_BILLING_THRESHOLD,
                resetBillingCycleAnchor: false,
              },
            },
          },
        ]);
      });

      /** @scenario "A best-effort side effect that throws does not abandon the webhook" */
      /** @scenario A failure setting the threshold never fails the checkout */
      it("still links and activates when the threshold update fails", async () => {
        setupLinkedCheckout();
        stripeSubscriptions.seed({ subscription: annualStripeSubscription() });
        stripeSubscriptions.refuse({
          operation: "updateSubscription",
          error: new Error("stripe down"),
        });

        const promise = service.handleCheckoutCompleted({
          subscriptionId: "sub_stripe_1",
          clientReferenceId: "subscription_setup_sub_db_1",
        });

        await vi.advanceTimersByTimeAsync(2000);
        const result = await promise;

        expect(result.earlyReturn).toBe(false);
        expect(subRepo.activate).toHaveBeenCalled();
        expect(subRepo.cancelTrialSubscriptions).toHaveBeenCalledWith("org_123");
      });

      /** @scenario A threshold failure raises an alert for manual follow-up */
      it("alerts on Slack when the threshold update fails", async () => {
        setupLinkedCheckout();
        stripeSubscriptions.seed({ subscription: annualStripeSubscription() });
        stripeSubscriptions.refuse({
          operation: "updateSubscription",
          error: new Error("stripe down"),
        });

        const promise = service.handleCheckoutCompleted({
          subscriptionId: "sub_stripe_1",
          clientReferenceId: "subscription_setup_sub_db_1",
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(mockSendSlackBillingThresholdFailureAlert).toHaveBeenCalledWith({
          stripeSubscriptionId: "sub_stripe_1",
          reason: "stripe down",
        });
      });

      /** @scenario An annual subscription gets a billing threshold after checkout completes */
      it("does not alert when the threshold is applied successfully", async () => {
        setupLinkedCheckout();
        stripeSubscriptions.seed({ subscription: annualStripeSubscription() });

        const promise = service.handleCheckoutCompleted({
          subscriptionId: "sub_stripe_1",
          clientReferenceId: "subscription_setup_sub_db_1",
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(mockSendSlackBillingThresholdFailureAlert).not.toHaveBeenCalled();
      });

      /** @scenario A threshold failure raises an alert for manual follow-up */
      it("still completes checkout when the alert itself fails", async () => {
        setupLinkedCheckout();
        stripeSubscriptions.seed({ subscription: annualStripeSubscription() });
        stripeSubscriptions.refuse({
          operation: "updateSubscription",
          error: new Error("stripe down"),
        });
        mockSendSlackBillingThresholdFailureAlert.mockRejectedValueOnce(new Error("slack down"));

        const promise = service.handleCheckoutCompleted({
          subscriptionId: "sub_stripe_1",
          clientReferenceId: "subscription_setup_sub_db_1",
        });

        await vi.advanceTimersByTimeAsync(2000);

        await expect(promise).resolves.toEqual({ earlyReturn: false });
        expect(subRepo.activate).toHaveBeenCalled();
      });
    });

    describe("when the new subscription bills events monthly", () => {
      /** @scenario A monthly subscription is left without a billing threshold */
      it("does not set a billing threshold", async () => {
        subRepo.linkStripeId.mockResolvedValue({ count: 1 });
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({ status: SubscriptionStatus.PENDING }),
        );
        subRepo.activate.mockResolvedValue({
          outcome: "activated",
          subscription: makeSubscriptionWithOrg({ status: SubscriptionStatus.ACTIVE }),
        });
        stripeSubscriptions.seed({
          subscription: stripeSubscription({
            items: [
              itemFor(itemCalculator.prices.GROWTH_SEAT_USD_MONTHLY),
              itemFor(itemCalculator.prices.GROWTH_EVENTS_USD_MONTHLY),
            ],
          }),
        });

        const promise = service.handleCheckoutCompleted({
          subscriptionId: "sub_stripe_1",
          clientReferenceId: "subscription_setup_sub_db_1",
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(stripeSubscriptions.updates).toEqual([]);
      });
    });
  });

  describe("handleInvoicePaymentSucceeded()", () => {
    describe("when no subscription found", () => {
      /** @scenario "A Stripe event naming a subscription we do not know is ignored, not failed" */
      /** @scenario Unrecognized subscription ID is ignored by <handler> */
      it("skips without error", async () => {
        subRepo.findByStripeId.mockResolvedValue(null);

        const promise = service.handleInvoicePaymentSucceeded({
          subscriptionId: "sub_missing",
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(subRepo.activate).not.toHaveBeenCalled();
      });
    });

    describe("when subscription is not previously active", () => {
      /** @scenario First successful payment activates the subscription and clears a trial license */
      it("activates and clears trial license", async () => {
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({ status: SubscriptionStatus.PENDING }),
        );
        subRepo.activate.mockResolvedValue({
          outcome: "activated",
          subscription: makeSubscriptionWithOrg({ status: SubscriptionStatus.ACTIVE }),
        });
        licensedOrganizations.add("org_123");

        const promise = service.handleInvoicePaymentSucceeded({
          subscriptionId: "sub_stripe_1",
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(subRepo.activate).toHaveBeenCalledWith({
          id: "sub_db_1",
          previousStatus: SubscriptionStatus.PENDING,
        });
        expect(clearedLicenses).toEqual([{ organizationId: "org_123" }]);
        expect(mockSendSlackSubscriptionEvent).toHaveBeenCalledWith(
          expect.objectContaining({
            type: "confirmed",
            organizationId: "org_123",
          }),
        );
      });

      /** @scenario "A paid subscription asks organization to retire the trial licence" */
      /** @scenario "A paid subscription asks licensing whether the organization still holds a trial licence" */
      it("asks licensing to remove only that organization's licence", async () => {
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({ status: SubscriptionStatus.PENDING }),
        );
        subRepo.activate.mockResolvedValue({
          outcome: "activated",
          subscription: makeSubscriptionWithOrg({ status: SubscriptionStatus.ACTIVE }),
        });
        licensedOrganizations.add("org_123");

        const promise = service.handleInvoicePaymentSucceeded({ subscriptionId: "sub_stripe_1" });
        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(clearedLicenses).toEqual([{ organizationId: "org_123" }]);
      });

      /** @scenario "A paid subscription asks licensing whether the organization still holds a trial licence" */
      it("removes nothing when licensing reports no licence", async () => {
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({ status: SubscriptionStatus.PENDING }),
        );
        subRepo.activate.mockResolvedValue({
          outcome: "activated",
          subscription: makeSubscriptionWithOrg({ status: SubscriptionStatus.ACTIVE }),
        });

        const promise = service.handleInvoicePaymentSucceeded({ subscriptionId: "sub_stripe_1" });
        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(clearedLicenses).toEqual([]);
      });
    });

    describe("when subscription is already active", () => {
      /** @scenario "The same Stripe event delivered twice changes the plan once" */
      /** @scenario Subsequent payment renewals do not re-notify */
      it("does not set startDate and does not notify", async () => {
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({ status: SubscriptionStatus.ACTIVE }),
        );
        subRepo.activate.mockResolvedValue({
          outcome: "activated",
          subscription: makeSubscriptionWithOrg({ status: SubscriptionStatus.ACTIVE }),
        });

        const promise = service.handleInvoicePaymentSucceeded({
          subscriptionId: "sub_stripe_1",
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(subRepo.activate).toHaveBeenCalledWith({
          id: "sub_db_1",
          previousStatus: SubscriptionStatus.ACTIVE,
        });
        expect(mockSendSlackSubscriptionEvent).not.toHaveBeenCalled();
      });
    });

    describe("when subscription is a growth seat-event plan", () => {
      /** @scenario Upgrade to a seat-event plan migrates old subscriptions */
      it("migrates tiered subscriptions and cancels old Stripe subs", async () => {
        const localStripe = subscriptionsTwin(
          stripeSubscription(),
          stripeSubscription({ id: "sub_old_1" }),
          stripeSubscription({ id: "sub_old_2" }),
        );
        service = EEWebhookService.create({
          licenses,
          subscriptionRepository: subRepo,
          organizationRepository: orgRepo,
          stripeSubscriptions: localStripe,
          itemCalculator,
          host: host,
        });

        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({
            status: SubscriptionStatus.PENDING,
            plan: "GROWTH_SEAT_EUR_MONTHLY",
          }),
        );
        subRepo.activate.mockResolvedValue({
          outcome: "activated",
          subscription: makeSubscriptionWithOrg({
            status: SubscriptionStatus.ACTIVE,
            plan: "GROWTH_SEAT_EUR_MONTHLY",
          }),
        });
        subRepo.findSupersededBySeatEvent.mockResolvedValue([
          { id: "sub_db_old_1", stripeSubscriptionId: "sub_old_1", cancelledInRecords: false },
          { id: "sub_db_old_2", stripeSubscriptionId: "sub_old_2", cancelledInRecords: false },
        ]);

        const promise = service.handleInvoicePaymentSucceeded({
          subscriptionId: "sub_stripe_1",
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(subRepo.findSupersededBySeatEvent).toHaveBeenCalledWith({
          organizationId: "org_123",
          excludeSubscriptionId: "sub_db_1",
        });
        expect(localStripe.cancellations).toEqual([
          { subscriptionId: "sub_old_1", prorate: true },
          { subscriptionId: "sub_old_2", prorate: true },
        ]);
        expect(subRepo.cancel.mock.calls).toEqual([
          [{ id: "sub_db_old_1" }],
          [{ id: "sub_db_old_2" }],
        ]);
      });

      it("fails the delivery and keeps the old row live when Stripe refuses the cancel", async () => {
        const localStripe = subscriptionsTwin(
          stripeSubscription(),
          stripeSubscription({ id: "sub_old_1" }),
        );
        localStripe.refuse({ operation: "cancelSubscription", error: new Error("Stripe error") });
        service = EEWebhookService.create({
          licenses,
          subscriptionRepository: subRepo,
          organizationRepository: orgRepo,
          stripeSubscriptions: localStripe,
          itemCalculator,
          host: host,
        });

        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({
            status: SubscriptionStatus.PENDING,
            plan: "GROWTH_SEAT_EUR_MONTHLY",
          }),
        );
        subRepo.activate.mockResolvedValue({
          outcome: "activated",
          subscription: makeSubscriptionWithOrg({
            status: SubscriptionStatus.ACTIVE,
            plan: "GROWTH_SEAT_EUR_MONTHLY",
          }),
        });
        subRepo.findSupersededBySeatEvent.mockResolvedValue([
          { id: "sub_db_old_1", stripeSubscriptionId: "sub_old_1", cancelledInRecords: false },
        ]);

        const promise = service.handleInvoicePaymentSucceeded({
          subscriptionId: "sub_stripe_1",
        });
        const outcome = promise.then(
          () => "resolved",
          () => "rejected",
        );

        await vi.advanceTimersByTimeAsync(2000);

        expect(await outcome).toBe("rejected");
        expect(subRepo.cancel).not.toHaveBeenCalled();
        expect(mockSendSlackSubscriptionEvent).toHaveBeenCalled();
      });
    });

    describe("when subscription is already CANCELLED in DB and Stripe subscription is canceled", () => {
      /** @scenario $0 invoice on cancellation does not reactivate a cancelled subscription */
      it("does not reactivate a cancelled subscription", async () => {
        stripeSubscriptions.seed({ subscription: stripeSubscription({ status: "canceled" }) });

        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({
            status: SubscriptionStatus.CANCELLED,
            plan: "GROWTH_SEAT_EUR_MONTHLY",
          }),
        );

        const promise = service.handleInvoicePaymentSucceeded({
          subscriptionId: "sub_stripe_1",
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(subRepo.activate).not.toHaveBeenCalled();
        expect(mockSendSlackSubscriptionEvent).not.toHaveBeenCalled();
      });
    });

    describe("when subscription is ACTIVE in DB but Stripe subscription is canceled", () => {
      /** @scenario $0 invoice on cancellation does not reactivate a cancelling subscription */
      it("does not reactivate when Stripe status is canceled", async () => {
        stripeSubscriptions.seed({ subscription: stripeSubscription({ status: "canceled" }) });

        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({
            status: SubscriptionStatus.ACTIVE,
            plan: "GROWTH_SEAT_EUR_MONTHLY",
          }),
        );

        const promise = service.handleInvoicePaymentSucceeded({
          subscriptionId: "sub_stripe_1",
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(subRepo.activate).not.toHaveBeenCalled();
        expect(mockSendSlackSubscriptionEvent).not.toHaveBeenCalled();
      });
    });

    describe("when Stripe subscription status check fails", () => {
      it("proceeds with activation (fail-open)", async () => {
        stripeSubscriptions.refuse({
          operation: "getSubscription",
          error: new Error("Stripe API unreachable"),
        });

        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({ status: SubscriptionStatus.PENDING }),
        );
        subRepo.activate.mockResolvedValue({
          outcome: "activated",
          subscription: makeSubscriptionWithOrg({ status: SubscriptionStatus.ACTIVE }),
        });

        const promise = service.handleInvoicePaymentSucceeded({
          subscriptionId: "sub_stripe_1",
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(subRepo.activate).toHaveBeenCalledWith({
          id: "sub_db_1",
          previousStatus: SubscriptionStatus.PENDING,
        });
        expect(mockSendSlackSubscriptionEvent).toHaveBeenCalledWith(
          expect.objectContaining({
            type: "confirmed",
            organizationId: "org_123",
          }),
        );
      });

      it("skips activation when DB status is CANCELLED", async () => {
        stripeSubscriptions.refuse({
          operation: "getSubscription",
          error: new Error("Stripe API unreachable"),
        });

        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({
            status: SubscriptionStatus.CANCELLED,
            plan: "GROWTH_SEAT_EUR_MONTHLY",
          }),
        );

        const promise = service.handleInvoicePaymentSucceeded({
          subscriptionId: "sub_stripe_1",
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(subRepo.activate).not.toHaveBeenCalled();
        expect(mockSendSlackSubscriptionEvent).not.toHaveBeenCalled();
      });
    });

    describe("when Stripe subscription is active (normal renewal)", () => {
      it("activates the subscription as usual", async () => {
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({ status: SubscriptionStatus.PENDING }),
        );
        subRepo.activate.mockResolvedValue({
          outcome: "activated",
          subscription: makeSubscriptionWithOrg({ status: SubscriptionStatus.ACTIVE }),
        });

        const promise = service.handleInvoicePaymentSucceeded({
          subscriptionId: "sub_stripe_1",
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(subRepo.activate).toHaveBeenCalledWith({
          id: "sub_db_1",
          previousStatus: SubscriptionStatus.PENDING,
        });
        expect(mockSendSlackSubscriptionEvent).toHaveBeenCalledWith(
          expect.objectContaining({
            type: "confirmed",
            organizationId: "org_123",
          }),
        );
      });
    });
  });

  describe("handleInvoicePaymentFailed()", () => {
    describe("when no subscription found", () => {
      it("skips without error", async () => {
        subRepo.findByStripeId.mockResolvedValue(null);

        const promise = service.handleInvoicePaymentFailed({
          subscriptionId: "sub_missing",
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(subRepo.recordPaymentFailure).not.toHaveBeenCalled();
      });
    });

    describe("when subscription is ACTIVE", () => {
      /** @scenario "A failed invoice payment does not immediately remove the plan" */
      /** @scenario "The day a renewal payment fails, the organization keeps its paid plan" */
      /** @scenario Payment failure on an active subscription records the failure */
      it("keeps status as ACTIVE with failed payment date", async () => {
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({ status: SubscriptionStatus.ACTIVE }),
        );

        const promise = service.handleInvoicePaymentFailed({
          subscriptionId: "sub_1",
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(subRepo.recordPaymentFailure).toHaveBeenCalledWith({
          id: "sub_db_1",
          currentStatus: SubscriptionStatus.ACTIVE,
        });
      });
    });

    describe("when subscription is PENDING", () => {
      /** @scenario Payment failure on a pending subscription marks it as failed */
      it("sets status to FAILED", async () => {
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({ status: SubscriptionStatus.PENDING }),
        );

        const promise = service.handleInvoicePaymentFailed({
          subscriptionId: "sub_1",
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(subRepo.recordPaymentFailure).toHaveBeenCalledWith({
          id: "sub_db_1",
          currentStatus: SubscriptionStatus.PENDING,
        });
      });
    });
  });

  describe("handleSubscriptionDeleted()", () => {
    it("waits for Stripe eventual consistency before looking up the subscription", async () => {
      subRepo.findByStripeId.mockResolvedValue(null);

      const promise = service.handleSubscriptionDeleted({
        stripeSubscriptionId: "sub_stripe_1",
      });

      // Repository should not have been called yet — still waiting
      expect(subRepo.findByStripeId).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(2000);
      await promise;

      expect(subRepo.findByStripeId).toHaveBeenCalledWith("sub_stripe_1");
    });

    describe("when no subscription found", () => {
      it("skips without error", async () => {
        subRepo.findByStripeId.mockResolvedValue(null);

        const promise = service.handleSubscriptionDeleted({
          stripeSubscriptionId: "sub_missing",
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(subRepo.cancel).not.toHaveBeenCalled();
      });
    });

    describe("when subscription exists", () => {
      /** @scenario "A deleted subscription returns the organization to the free plan" */
      /** @scenario Subscription deletion cancels the subscription */
      it("cancels and nullifies overrides", async () => {
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({ status: SubscriptionStatus.ACTIVE }),
        );

        const promise = service.handleSubscriptionDeleted({
          stripeSubscriptionId: "sub_stripe_1",
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(subRepo.cancel).toHaveBeenCalledWith({ id: "sub_db_1" });
      });
    });

    describe("when subscription is already cancelled", () => {
      /** @scenario Subscription deletion is idempotent */
      it("is idempotent — skips redundant update", async () => {
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({ status: SubscriptionStatus.CANCELLED }),
        );

        const promise = service.handleSubscriptionDeleted({
          stripeSubscriptionId: "sub_stripe_1",
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(subRepo.cancel).not.toHaveBeenCalled();
      });
    });

    describe("when subscription is active and gets cancelled", () => {
      it("sends a cancelled Slack notification", async () => {
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({
            status: SubscriptionStatus.ACTIVE,
            plan: "GROWTH_SEAT_EUR_MONTHLY",
          }),
        );
        orgRepo.findNameById.mockResolvedValue({ id: "org_123", name: "Acme" });

        const promise = service.handleSubscriptionDeleted({
          stripeSubscriptionId: "sub_stripe_1",
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(mockSendSlackSubscriptionEvent).toHaveBeenCalledWith(
          expect.objectContaining({
            type: "cancelled",
            organizationId: "org_123",
            organizationName: "Acme",
            plan: "GROWTH_SEAT_EUR_MONTHLY",
            subscriptionId: "sub_db_1",
          }),
        );
      });

      it("sends notification with cancellation date", async () => {
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({
            status: SubscriptionStatus.ACTIVE,
            plan: "GROWTH_SEAT_EUR_MONTHLY",
          }),
        );
        orgRepo.findNameById.mockResolvedValue({ id: "org_123", name: "Acme" });

        const promise = service.handleSubscriptionDeleted({
          stripeSubscriptionId: "sub_stripe_1",
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(mockSendSlackSubscriptionEvent).toHaveBeenCalledWith(
          expect.objectContaining({
            type: "cancelled",
            cancellationDate: expect.any(Temporal.Instant),
          }),
        );
      });

      it("still cancels and notifies even when org name lookup fails", async () => {
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({
            status: SubscriptionStatus.ACTIVE,
            plan: "GROWTH_SEAT_EUR_MONTHLY",
          }),
        );
        orgRepo.findNameById.mockResolvedValue(null);

        const promise = service.handleSubscriptionDeleted({
          stripeSubscriptionId: "sub_stripe_1",
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(subRepo.cancel).toHaveBeenCalledWith({ id: "sub_db_1" });
        expect(mockSendSlackSubscriptionEvent).toHaveBeenCalledWith(
          expect.objectContaining({
            type: "cancelled",
            organizationName: "Unknown",
          }),
        );
      });

      it("completes cancellation even when notification throws", async () => {
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({
            status: SubscriptionStatus.ACTIVE,
            plan: "GROWTH_SEAT_EUR_MONTHLY",
          }),
        );
        orgRepo.findNameById.mockRejectedValue(new Error("DB connection lost"));

        const promise = service.handleSubscriptionDeleted({
          stripeSubscriptionId: "sub_stripe_1",
        });

        await vi.advanceTimersByTimeAsync(2000);
        // Should not throw — notification error is caught
        await promise;

        expect(subRepo.cancel).toHaveBeenCalledWith({ id: "sub_db_1" });
      });
    });

    // Retention-removal-on-cancellation is deactivated until the paid-retention
    // feature is released, and `BillingWebhookHost` carries no method for
    // it at all — there is nothing left that could remove a policy here.
    describe("when no active subscription remains", () => {
      /** @scenario Cancelling a subscription leaves the retention policies in place */
      it("cancels the subscription without touching retention policies", async () => {
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({
            status: SubscriptionStatus.ACTIVE,
            plan: "GROWTH_SEAT_EUR_MONTHLY",
          }),
        );
        subRepo.findLastNonCancelled.mockResolvedValue(null);

        const promise = service.handleSubscriptionDeleted({
          stripeSubscriptionId: "sub_stripe_1",
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(subRepo.cancel).toHaveBeenCalledWith({ id: "sub_db_1" });
      });
    });
  });

  describe("handleSubscriptionUpdated()", () => {
    describe("when no subscription found", () => {
      it("skips without error", async () => {
        subRepo.findByStripeId.mockResolvedValue(null);

        const promise = service.handleSubscriptionUpdated({
          subscription: { id: "sub_missing", items: { data: [] } } as any,
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(subRepo.cancel).not.toHaveBeenCalled();
        expect(subRepo.updateQuantities).not.toHaveBeenCalled();
      });
    });

    describe("when Stripe status is not active", () => {
      /** @scenario Subscription marked inactive or ended is cancelled */
      it("cancels with nullified overrides", async () => {
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({ status: SubscriptionStatus.ACTIVE }),
        );

        const promise = service.handleSubscriptionUpdated({
          subscription: {
            id: "sub_stripe_1",
            status: "canceled",
            canceled_at: 1234567890,
            items: { data: [] },
          } as any,
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(subRepo.cancel).toHaveBeenCalledWith({ id: "sub_db_1" });
      });
    });

    describe("when Stripe reports ended", () => {
      /** @scenario Subscription with ended_at is cancelled even if status is active */
      it("cancels with nullified overrides", async () => {
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({ status: SubscriptionStatus.ACTIVE }),
        );

        const promise = service.handleSubscriptionUpdated({
          subscription: {
            id: "sub_stripe_1",
            status: "active",
            ended_at: 1234567890,
            items: { data: [] },
          } as any,
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(subRepo.cancel).toHaveBeenCalledWith({ id: "sub_db_1" });
      });
    });

    describe("when only canceled_at is set (scheduled cancellation)", () => {
      /** @scenario Scheduled cancellation does not cancel immediately */
      it("does NOT cancel — updates quantities as normal", async () => {
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({ status: SubscriptionStatus.ACTIVE }),
        );
        subRepo.updateQuantities.mockResolvedValue({
          outcome: "updated",
          subscription: makeSubscriptionWithOrg({ status: SubscriptionStatus.ACTIVE }),
        });

        const promise = service.handleSubscriptionUpdated({
          subscription: {
            id: "sub_stripe_1",
            status: "active",
            canceled_at: 1234567890,
            ended_at: null,
            items: { data: [] },
          } as any,
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(subRepo.cancel).not.toHaveBeenCalled();
        expect(subRepo.updateQuantities).toHaveBeenCalled();
      });
    });

    describe("when subscription is active", () => {
      /** @scenario "A subscription update recalculates the quantity for every priced item" */
      /** @scenario Active subscription recalculates quantities from Stripe items */
      /** @scenario Active subscription update clears a trial license */
      it("recalculates quantities and updates", async () => {
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({
            status: SubscriptionStatus.ACTIVE,
            plan: "LAUNCH",
          }),
        );
        itemCalculator.calculateQuantityForPrice
          .mockReturnValueOnce(5) // users
          .mockReturnValueOnce(30_000); // traces
        subRepo.updateQuantities.mockResolvedValue({
          outcome: "updated",
          subscription: makeSubscriptionWithOrg({
            status: SubscriptionStatus.ACTIVE,
            maxMembers: 5,
            maxMessagesPerMonth: 30_000,
          }),
        });

        const promise = service.handleSubscriptionUpdated({
          subscription: {
            id: "sub_stripe_1",
            status: "active",
            canceled_at: null,
            ended_at: null,
            items: {
              data: [
                { price: { id: "price_launch_users" }, quantity: 2 },
                { price: { id: "price_launch_traces" }, quantity: 1 },
              ],
            },
          } as any,
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(subRepo.updateQuantities).toHaveBeenCalledWith({
          id: "sub_db_1",
          maxMembers: 5,
          maxMessagesPerMonth: 30_000,
        });
      });

      describe("when the subscription carries Growth seats", () => {
        const updateWithItems = async (items: { price: { id: string }; quantity: number }[]) => {
          subRepo.findByStripeId.mockResolvedValue(
            makeSubscription({
              status: SubscriptionStatus.ACTIVE,
              plan: "GROWTH_SEAT_EUR_MONTHLY",
            }),
          );
          subRepo.updateQuantities.mockResolvedValue({
            outcome: "updated",
            subscription: makeSubscriptionWithOrg({ status: SubscriptionStatus.ACTIVE }),
          });
          const promise = service.handleSubscriptionUpdated({
            subscription: {
              id: "sub_stripe_1",
              status: "active",
              canceled_at: null,
              ended_at: null,
              items: { data: items },
            } as any,
          });
          await vi.advanceTimersByTimeAsync(2000);
          await promise;
        };

        /** @scenario Developer seats bought on Growth become the Developer seat cap */
        it("stores the Developer seat line quantity as the Developer seat cap", async () => {
          await updateWithItems([
            { price: { id: "price_growth_seat_eur_monthly" }, quantity: 5 },
            { price: { id: "price_developer_seat_eur_monthly" }, quantity: 3 },
          ]);

          expect(subRepo.updateQuantities).toHaveBeenCalledWith(
            expect.objectContaining({ id: "sub_db_1", maxMembers: 5, maxMembersDeveloper: 3 }),
          );
        });

        /** @scenario Removing the Developer seat line sets the Developer seat cap to none */
        it("stores a Developer seat cap of 0 when no Developer seat line remains", async () => {
          await updateWithItems([{ price: { id: "price_growth_seat_eur_monthly" }, quantity: 5 }]);

          expect(subRepo.updateQuantities).toHaveBeenCalledWith(
            expect.objectContaining({ maxMembersDeveloper: 0 }),
          );
        });
      });

      /** @scenario A subscription without Growth seats keeps the Developer seat cap Ops set */
      it("leaves the Developer seat cap alone on a tiered subscription", async () => {
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({ status: SubscriptionStatus.ACTIVE, plan: "LAUNCH" }),
        );
        subRepo.updateQuantities.mockResolvedValue({
          outcome: "updated",
          subscription: makeSubscriptionWithOrg({ status: SubscriptionStatus.ACTIVE }),
        });

        const promise = service.handleSubscriptionUpdated({
          subscription: {
            id: "sub_stripe_1",
            status: "active",
            canceled_at: null,
            ended_at: null,
            items: { data: [{ price: { id: "price_launch_users" }, quantity: 2 }] },
          } as any,
        });
        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(subRepo.updateQuantities.mock.calls[0]?.[0]).not.toHaveProperty(
          "maxMembersDeveloper",
        );
      });

      /** @scenario Transition to active triggers a notification */
      it("notifies when transitioning from non-active to active", async () => {
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({
            status: SubscriptionStatus.PENDING,
            plan: "LAUNCH",
          }),
        );
        subRepo.updateQuantities.mockResolvedValue({
          outcome: "updated",
          subscription: makeSubscriptionWithOrg({ status: SubscriptionStatus.ACTIVE }),
        });

        const promise = service.handleSubscriptionUpdated({
          subscription: {
            id: "sub_stripe_1",
            status: "active",
            canceled_at: null,
            ended_at: null,
            items: { data: [] },
          } as any,
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(mockSendSlackSubscriptionEvent).toHaveBeenCalledWith(
          expect.objectContaining({
            type: "confirmed",
            organizationId: "org_123",
          }),
        );
      });

      /** @scenario Already-active subscription does not re-notify */
      it("skips notification when already active", async () => {
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({
            status: SubscriptionStatus.ACTIVE,
            plan: "LAUNCH",
          }),
        );
        subRepo.updateQuantities.mockResolvedValue({
          outcome: "updated",
          subscription: makeSubscriptionWithOrg({ status: SubscriptionStatus.ACTIVE }),
        });

        const promise = service.handleSubscriptionUpdated({
          subscription: {
            id: "sub_stripe_1",
            status: "active",
            canceled_at: null,
            ended_at: null,
            items: { data: [] },
          } as any,
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(mockSendSlackSubscriptionEvent).not.toHaveBeenCalled();
      });
    });

    // Retention-removal-on-cancellation is deactivated until the paid-retention
    // feature is released, and `BillingWebhookHost` carries no method for
    // it at all — there is nothing left that could remove a policy here.
    describe("when a cancel-by-update leaves no active subscription", () => {
      /** @scenario Cancelling a subscription leaves the retention policies in place */
      it("cancels the subscription without touching retention policies", async () => {
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({
            status: SubscriptionStatus.ACTIVE,
            plan: "GROWTH_SEAT_EUR_MONTHLY",
          }),
        );
        subRepo.findLastNonCancelled.mockResolvedValue(null);

        const promise = service.handleSubscriptionUpdated({
          subscription: {
            id: "sub_stripe_1",
            status: "canceled",
            ended_at: 1234567890,
            items: { data: [] },
          } as any,
        });

        await vi.advanceTimersByTimeAsync(2000);
        await promise;

        expect(subRepo.cancel).toHaveBeenCalledWith({ id: "sub_db_1" });
      });
    });
  });
  // #5591: Stripe retries any webhook answered with a 5xx, so a notification
  // that throws does not merely lose a message, it replays a handler that has
  // already written. The rule was previously kept per call site and was kept in
  // one place out of four. These pin it at the boundary that matters: the
  // handler's own promise.
  describe("given a notification that throws", () => {
    const notificationFailure = new Error("slack is down");

    describe("when a subscription is deleted", () => {
      it("still cancels the subscription and resolves", async () => {
        mockSendSlackSubscriptionEvent.mockRejectedValueOnce(notificationFailure);
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({ status: SubscriptionStatus.ACTIVE }),
        );
        subRepo.findLastNonCancelled.mockResolvedValue(null);

        const promise = service.handleSubscriptionDeleted({
          stripeSubscriptionId: "sub_stripe_1",
        });
        await vi.advanceTimersByTimeAsync(2000);

        await expect(promise).resolves.not.toThrow();
        expect(subRepo.cancel).toHaveBeenCalledWith({ id: "sub_db_1" });
        expect(mockSendSlackSubscriptionEvent).toHaveBeenCalled();
      });
    });

    describe("when an invoice payment succeeds", () => {
      it("still activates the subscription and resolves", async () => {
        mockSendSlackSubscriptionEvent.mockRejectedValueOnce(notificationFailure);
        subRepo.findByStripeId.mockResolvedValue(
          makeSubscription({ status: SubscriptionStatus.PENDING }),
        );
        subRepo.activate.mockResolvedValue({
          outcome: "activated",
          subscription: makeSubscriptionWithOrg({ status: SubscriptionStatus.ACTIVE }),
        });

        const promise = service.handleInvoicePaymentSucceeded({
          subscriptionId: "sub_stripe_1",
        });
        await vi.advanceTimersByTimeAsync(2000);

        await expect(promise).resolves.not.toThrow();
        expect(subRepo.activate).toHaveBeenCalled();
        expect(mockSendSlackSubscriptionEvent).toHaveBeenCalled();
      });
    });
  });
});

/** @see specs/analytics/posthog-campaign-conversion.feature */
describe("EEWebhookService with the lifecycle announcer composed", () => {
  let subRepo: ReturnType<typeof createMockBillingSubscription>;
  let service: EEWebhookService;
  let startedRecords: RecordSubscriptionStartedCommandData[];

  const activeStripeSubscription = {
    id: "sub_stripe_1",
    status: "active",
    canceled_at: null,
    ended_at: null,
    items: { data: [] },
  } as any;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    startedRecords = [];
    subRepo = createMockBillingSubscription();
    const active = makeSubscriptionWithOrg({ status: SubscriptionStatus.ACTIVE });
    subRepo.activate.mockResolvedValue({ outcome: "activated", subscription: active });
    subRepo.updateQuantities.mockResolvedValue({ outcome: "updated", subscription: active });

    const unused = {
      sendBatch: async () => {},
      close: async () => {},
      waitUntilReady: async () => {},
    };
    const announcer = BillingLifecycleAnnouncerService.create({
      subscriptions: { findActive: async () => null },
      organizations: { findActiveMemberIds: async () => ["user-1"] },
      resourceLimitAlerts: { notifyResourceLimitReached: async () => {} },
      planLimitAlerts: { notifyPlanLimitReached: async () => {} },
      billingOrganizations: {
        getOrganizationForBilling: async () => ({ outcome: "not_usage_billed" }),
      },
    });
    announcer.connect({
      recordSubscriptionChanged: { send: async () => {}, ...unused },
      recordSubscriptionStarted: {
        send: async (payload) => {
          startedRecords.push(payload);
        },
        ...unused,
      },
      recordCheckoutCompleted: { send: async () => {}, ...unused },
      recordUsageBillingChanged: { send: async () => {}, ...unused },
      recordAudit: { send: async () => {}, ...unused },
      recordPlanLimitAlertSent: { send: async () => {}, ...unused },
      recordCheckoutCurrencySelected: { send: async () => {}, ...unused },
      recordPricingModelChanged: { send: async () => {}, ...unused },
      recordSeatCheckoutPaid: { send: async () => {}, ...unused },
      recordSeatCheckoutsAbandoned: { send: async () => {}, ...unused },
      recordOverPlanChanged: { send: async () => {}, ...unused },
      recordSeatInvoicePaid: { send: async () => {}, ...unused },
      recordCreditsPurchased: { send: async () => {}, ...unused },
    });
    service = EEWebhookService.create({
      licenses,
      subscriptionRepository: subRepo,
      organizationRepository: createMockOrganizationRepository(),
      stripeSubscriptions: subscriptionsTwin(),
      itemCalculator: createMockItemCalculator(),
      host: createMockHost(),
      announcer,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const settled = async (work: Promise<void>) => {
    await vi.advanceTimersByTimeAsync(2000);
    await work;
  };

  const started = [
    expect.objectContaining({
      organizationId: "org_123",
      plan: "LAUNCH",
      memberUserIds: ["user-1"],
    }),
  ];

  describe("when an invoice payment succeeds", () => {
    /** @scenario The first successful payment reports the subscription as started */
    it("reports the subscription as started when it was not active before", async () => {
      subRepo.findByStripeId.mockResolvedValue(
        makeSubscription({ status: SubscriptionStatus.PENDING }),
      );

      await settled(service.handleInvoicePaymentSucceeded({ subscriptionId: "sub_stripe_1" }));

      expect(startedRecords).toEqual(started);
    });

    /** @scenario A renewal payment does not report the subscription as started */
    it("reports nothing when an active subscription renews", async () => {
      subRepo.findByStripeId.mockResolvedValue(
        makeSubscription({ status: SubscriptionStatus.ACTIVE }),
      );

      await settled(service.handleInvoicePaymentSucceeded({ subscriptionId: "sub_stripe_1" }));

      expect(subRepo.activate).toHaveBeenCalledTimes(1);
      expect(startedRecords).toEqual([]);
    });
  });

  describe("when a Growth Seat invoice payment succeeds", () => {
    it("reports the started subscription with its seat plan, which data-retention provisions from", async () => {
      const seat = makeSubscriptionWithOrg({
        status: SubscriptionStatus.ACTIVE,
        plan: "GROWTH_SEAT_EUR_MONTHLY",
      });
      subRepo.findByStripeId.mockResolvedValue(
        makeSubscription({ status: SubscriptionStatus.PENDING, plan: "GROWTH_SEAT_EUR_MONTHLY" }),
      );
      subRepo.activate.mockResolvedValue({ outcome: "activated", subscription: seat });
      subRepo.findSupersededBySeatEvent.mockResolvedValue([]);

      await settled(service.handleInvoicePaymentSucceeded({ subscriptionId: "sub_stripe_1" }));

      expect(startedRecords).toEqual([
        expect.objectContaining({ organizationId: "org_123", plan: "GROWTH_SEAT_EUR_MONTHLY" }),
      ]);
    });

    /** @scenario A renewal does not re-provision the policy */
    it("reports no started subscription for a renewal, so nothing is provisioned", async () => {
      subRepo.findByStripeId.mockResolvedValue(
        makeSubscription({ status: SubscriptionStatus.ACTIVE, plan: "GROWTH_SEAT_EUR_MONTHLY" }),
      );

      await settled(service.handleInvoicePaymentSucceeded({ subscriptionId: "sub_stripe_1" }));

      expect(startedRecords).toEqual([]);
    });
  });

  describe("when Stripe reports the subscription as active", () => {
    /** @scenario A Stripe update that activates a subscription reports it as started */
    it("reports the subscription as started when it was not active before", async () => {
      subRepo.findByStripeId.mockResolvedValue(
        makeSubscription({ status: SubscriptionStatus.PENDING }),
      );

      await settled(service.handleSubscriptionUpdated({ subscription: activeStripeSubscription }));

      expect(startedRecords).toEqual(started);
    });

    /** @scenario A Stripe update on an active subscription does not report it as started */
    it("reports nothing when the subscription was already active", async () => {
      subRepo.findByStripeId.mockResolvedValue(
        makeSubscription({ status: SubscriptionStatus.ACTIVE }),
      );

      await settled(service.handleSubscriptionUpdated({ subscription: activeStripeSubscription }));

      expect(subRepo.updateQuantities).toHaveBeenCalledTimes(1);
      expect(startedRecords).toEqual([]);
    });
  });
});

describe("subscription repository activation guard", () => {
  const cancelledRow = {
    id: "sub_db_1",
    organizationId: "org_123",
    status: SubscriptionStatus.CANCELLED,
    plan: "LAUNCH",
    stripeSubscriptionId: "sub_stripe_1",
    createdAt: new Date("2025-01-01T00:00:00.000Z"),
    startDate: new Date("2025-01-01T00:00:00.000Z"),
    endDate: new Date("2025-02-01T00:00:00.000Z"),
    maxMembers: 5,
    maxMembersLite: null,
    maxMembersDeveloper: null,
    maxMessagesPerMonth: 1_000,
    lastPaymentFailedDate: null,
    seatsKept: null,
    seatsKeptUntil: null,
    maxRetentionDays: null,
    paymentRecoveryInvoiceId: null,
    paymentRecoveryStartedAt: null,
    paymentRecoveryNoticeDay: null,
    organization: { id: "org_123", name: "Acme", stripeCustomerId: null },
  };

  it("keeps a cancelled row cancelled when the Prisma conditional update matches no row", async () => {
    const update = vi.fn();
    const updateMany = vi.fn(async () => ({ count: 0 }));
    const findUniqueOrThrow = vi.fn(async () => cancelledRow);
    const repo = PrismaBillingSubscriptionRepository.create(
      prismaDouble({ subscription: { update, updateMany, findUniqueOrThrow } }),
    );

    const updated = await repo.updateQuantities({
      id: "sub_db_1",
      maxMembers: 99,
      maxMessagesPerMonth: 9_999,
    });

    expect(update).not.toHaveBeenCalled();
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: "sub_db_1", status: { not: SubscriptionStatus.CANCELLED } },
      data: {
        status: SubscriptionStatus.ACTIVE,
        lastPaymentFailedDate: null,
        maxMembers: 99,
        maxMessagesPerMonth: 9_999,
      },
    });
    expect(updated).toMatchObject({
      id: "sub_db_1",
      status: SubscriptionStatus.CANCELLED,
      maxMembers: 5,
      maxMessagesPerMonth: 1_000,
      organization: { id: "org_123", name: "Acme", stripeCustomerId: null },
    });
  });

  it("leaves a cancelled row untouched in the memory repository", async () => {
    const store = MemoryBillingStore.create();
    store.organizations.set("org_123", {
      id: "org_123",
      name: "Acme",
      stripeCustomerId: null,
      pricingModel: null,
      currency: null,
      selfHostedCustomer: false,
      teamIds: [],
      signupData: {},
    });
    store.subscriptions.push(
      makeSubscription({
        status: SubscriptionStatus.CANCELLED,
        maxMembers: 5,
        maxMessagesPerMonth: 1_000,
      }),
    );
    const repo = MemoryBillingSubscriptionRepository.create(store);

    const updated = await repo.updateQuantities({
      id: "sub_db_1",
      maxMembers: 99,
      maxMessagesPerMonth: 9_999,
    });

    expect(updated).toMatchObject({
      status: SubscriptionStatus.CANCELLED,
      maxMembers: 5,
      maxMessagesPerMonth: 1_000,
      organization: { id: "org_123", name: "Acme", stripeCustomerId: null },
    });
  });
});
