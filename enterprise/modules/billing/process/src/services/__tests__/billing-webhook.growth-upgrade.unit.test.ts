/**
 * @vitest-environment node
 *
 * An upgrade from a tiered plan to Growth seats stops the old plan whatever order Stripe's
 * messages arrive in, and a later Growth payment heals an organization billed for both.
 * @see ../../../../specs/stripe-webhook.feature
 */
import type { StripePriceMap } from "@langwatch/enterprise-billing-contract";
import type { LicensingApi, LicenseStatus } from "@langwatch/enterprise-licensing-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import type Stripe from "stripe";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MemoryStripeSubscriptionsChannel } from "../../channels/memory/memory.stripe-subscriptions.channel.ts";
import { MemoryBillingWebhookOrganizationRepository } from "../../repositories/memory/memory.billing-webhook-organization.repository.ts";
import { MemoryBillingWebhookSubscriptionRepository } from "../../repositories/memory/memory.billing-webhook-subscription.repository.ts";
import { MemoryBillingStore } from "../../repositories/memory/memory.billing.store.ts";
import { MemoryBillingSubscriptionRepository } from "../../repositories/memory/memory.subscription.repository.ts";
import type { BillingSubscriptionRecord } from "../../repositories/subscription.repository.ts";
import type { BillingSubscriptionStatus } from "../../rules/billing-stripe-shapes.rules.ts";
import type { BillingLifecycleAnnouncerService } from "../billing-lifecycle-announcer.service.ts";
import { EEWebhookService } from "../billing-stripe-webhook.service.ts";

const ORG = "org_upgrading";
const GROWTH_ROW = "row_growth";
const TIERED_ROW = "row_tiered";
const GROWTH_STRIPE = "sub_growth";
const TIERED_STRIPE = "sub_tiered";
const SEAT_PRICE = "price_growth_seat";

const row = (overrides: Partial<BillingSubscriptionRecord>): BillingSubscriptionRecord => ({
  id: GROWTH_ROW,
  organizationId: ORG,
  status: "PENDING",
  plan: "GROWTH_SEAT_EUR_MONTHLY",
  stripeSubscriptionId: null,
  createdAt: Temporal.Instant.from("2026-09-18T06:51:04Z"),
  startDate: null,
  endDate: null,
  maxMembers: 2,
  maxMembersLite: null,
  maxMembersDeveloper: null,
  maxMessagesPerMonth: null,
  lastPaymentFailedDate: null,
  seatsKept: null,
  seatsKeptUntil: null,
  ...overrides,
});

const atStripe = (id: string, status: BillingSubscriptionStatus = "active") => ({
  subscription: { id, status, canceledAt: null, billingThreshold: null, items: [] },
});

type Harness = {
  webhook: EEWebhookService;
  stripe: MemoryStripeSubscriptionsChannel;
  store: MemoryBillingStore;
  pricingModels: string[];
  activations: string[];
  checkoutsPaid: string[];
  /** The next `pricingModelChanged` throws this, as a refused fact would. */
  refusePricingFact: (error: Error) => void;
};

/** A tiered organization with a Growth seat row and its old tiered row, as a test lays them out. */
function harness({
  growth,
  tiered,
  tieredAtStripe = "active",
  pricingModel = "TIERED",
  licenseRead = async () => ({ hasLicense: false }) as LicenseStatus,
}: {
  growth: Partial<BillingSubscriptionRecord>;
  tiered: Partial<BillingSubscriptionRecord> | null;
  /** `missing` leaves it unknown to Stripe, as a subscription Stripe no longer holds. */
  tieredAtStripe?: BillingSubscriptionStatus | "missing";
  pricingModel?: "TIERED" | "SEAT_EVENT";
  licenseRead?: LicensingApi["getLicenseStatus"];
}): Harness {
  const store = MemoryBillingStore.create();
  store.organizations.set(ORG, {
    id: ORG,
    name: "ACME",
    stripeCustomerId: null,
    pricingModel,
    currency: "EUR",
    selfHostedCustomer: false,
    teamIds: [],
    signupData: {},
  });
  store.subscriptions.push(row(growth));
  if (tiered) store.subscriptions.push(row({ id: TIERED_ROW, plan: "LAUNCH", ...tiered }));

  const stripe = MemoryStripeSubscriptionsChannel.create();
  stripe.seed(atStripe(GROWTH_STRIPE));
  if (tieredAtStripe !== "missing") stripe.seed(atStripe(TIERED_STRIPE, tieredAtStripe));

  const pricingModels: string[] = [];
  const activations: string[] = [];
  const checkoutsPaid: string[] = [];
  let pricingRefusal: Error | null = null;
  const announcer = createApiFixture<BillingLifecycleAnnouncerService>({
    // Organization applies the fact to the row it owns, as its subscriber does.
    pricingModelChanged: async ({ organizationId, pricingModel }) => {
      const refusal = pricingRefusal;
      pricingRefusal = null;
      if (refusal) throw refusal;
      pricingModels.push(pricingModel);
      const organization = store.organizations.get(organizationId);
      if (organization) store.organizations.set(organizationId, { ...organization, pricingModel });
    },
    subscriptionActivated: async ({ subscriptionId }) => {
      activations.push(subscriptionId);
    },
    subscriptionCancelled: async () => {},
    seatCheckoutPaid: async ({ subscriptionId }) => {
      checkoutsPaid.push(subscriptionId);
    },
  });
  const subscriptions = MemoryBillingSubscriptionRepository.create(store);
  const webhook = EEWebhookService.create({
    subscriptionRepository: MemoryBillingWebhookSubscriptionRepository.create({
      subscriptions,
      store,
    }),
    organizationRepository: MemoryBillingWebhookOrganizationRepository.create(store),
    stripeSubscriptions: stripe,
    itemCalculator: {
      calculateQuantityForPrice: () => 0,
      prices: { GROWTH_SEAT_EUR_MONTHLY: SEAT_PRICE } as StripePriceMap,
    },
    licenses: createApiFixture<LicensingApi>({
      getLicenseStatus: licenseRead,
    }),
    host: {
      sendSlackSubscriptionEvent: async () => {},
      sendSlackBillingThresholdFailureAlert: async () => {},
      sendSlackAccountPaymentFailed: async () => {},
    },
    announcer,
  });
  return {
    webhook,
    stripe,
    store,
    pricingModels,
    activations,
    checkoutsPaid,
    refusePricingFact: (error) => {
      pricingRefusal = error;
    },
  };
}

const checkoutCompleted = () =>
  createApiFixture<Stripe.CheckoutSessionCompletedEvent>({
    id: "evt_checkout",
    type: "checkout.session.completed",
    data: {
      object: createApiFixture<Stripe.Checkout.Session>({
        id: "cs_growth",
        mode: "subscription",
        subscription: GROWTH_STRIPE,
        customer: null,
        client_reference_id: `subscription_setup_${GROWTH_ROW}`,
        metadata: {},
        created: 1_789_714_000,
      }),
    },
  });

const subscriptionActive = () =>
  createApiFixture<Stripe.CustomerSubscriptionUpdatedEvent>({
    id: "evt_updated",
    type: "customer.subscription.updated",
    data: {
      object: createApiFixture<Stripe.Subscription>({
        id: GROWTH_STRIPE,
        status: "active",
        ended_at: null,
        items: createApiFixture<Stripe.ApiList<Stripe.SubscriptionItem>>({ data: [] }),
      }),
    },
  });

const paymentSucceeded = (id = "in_growth") =>
  createApiFixture<Stripe.InvoicePaymentSucceededEvent>({
    id: `evt_${id}`,
    type: "invoice.payment_succeeded",
    data: {
      object: createApiFixture<Stripe.Invoice>({
        id,
        subscription: GROWTH_STRIPE,
        customer: null,
        collection_method: "charge_automatically",
        billing_reason: "subscription_create",
        amount_due: 5800,
        currency: "eur",
        number: "LW-0001",
        created: 1_789_714_000,
      }),
    },
  });

const MESSAGES = {
  checkout: checkoutCompleted,
  updated: subscriptionActive,
  payment: () => paymentSucceeded(),
} as const;
type Message = keyof typeof MESSAGES;

const ORDERS: Message[][] = [
  ["checkout", "updated", "payment"],
  ["checkout", "payment", "updated"],
  ["updated", "checkout", "payment"],
  ["updated", "payment", "checkout"],
  ["payment", "checkout", "updated"],
  ["payment", "updated", "checkout"],
];

/** Starts every event before any finishes, as Stripe's parallel deliveries do. */
async function deliverTogether({ webhook }: Harness, events: Stripe.Event[]) {
  const results = Promise.all(events.map((event) => webhook.handleEvent(event)));
  await vi.advanceTimersByTimeAsync(10_000);
  return results;
}

const rowOf = ({ store }: Harness, id: string) =>
  store.subscriptions.find((subscription) => subscription.id === id);

describe("given out-of-order subscription updates", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const paid = () =>
    harness({
      growth: { status: "ACTIVE", stripeSubscriptionId: GROWTH_STRIPE, maxMembers: 2 },
      tiered: null,
      pricingModel: "SEAT_EVENT",
    });

  function updateAt(quantity: number, created: number) {
    return createApiFixture<Stripe.CustomerSubscriptionUpdatedEvent>({
      id: `evt_${created}`,
      created,
      type: "customer.subscription.updated",
      data: {
        object: createApiFixture<Stripe.Subscription>({
          id: GROWTH_STRIPE,
          status: "active",
          ended_at: null,
          items: createApiFixture<Stripe.ApiList<Stripe.SubscriptionItem>>({
            data: [
              createApiFixture<Stripe.SubscriptionItem>({
                price: createApiFixture<Stripe.Price>({ id: SEAT_PRICE }),
                quantity,
              }),
            ],
          }),
        }),
      },
    });
  }

  function seedSeats({ stripe }: Harness, quantity: number) {
    stripe.seed({
      subscription: {
        ...atStripe(GROWTH_STRIPE).subscription,
        items: [
          {
            id: "si_seats",
            priceId: SEAT_PRICE,
            quantity,
            createdAt: 1,
            unitAmount: null,
            interval: "month",
          },
        ],
      },
    });
  }

  /** @scenario An older subscription update cannot overwrite newer seat quantities */
  it("keeps the current eight seats after a stale three-seat update", async () => {
    const account = paid();
    seedSeats(account, 8);
    expect(await deliverTogether(account, [updateAt(8, 2)])).toEqual([{ status: "ok" }]);
    expect(rowOf(account, GROWTH_ROW)?.maxMembers).toBe(8);

    expect(await deliverTogether(account, [updateAt(3, 1)])).toEqual([{ status: "ok" }]);
    expect(rowOf(account, GROWTH_ROW)?.maxMembers).toBe(8);
  });

  /** @scenario An older active update cannot reactivate a cancelled subscription */
  it("keeps a cancelled subscription cancelled after a stale active update", async () => {
    const account = paid();
    account.stripe.seed(atStripe(GROWTH_STRIPE, "canceled"));
    const deleted = createApiFixture<Stripe.CustomerSubscriptionDeletedEvent>({
      id: "evt_deleted",
      created: 2,
      type: "customer.subscription.deleted",
      data: { object: createApiFixture<Stripe.Subscription>({ id: GROWTH_STRIPE }) },
    });
    expect(await deliverTogether(account, [deleted])).toEqual([{ status: "ok" }]);
    expect(rowOf(account, GROWTH_ROW)?.status).toBe("CANCELLED");

    expect(await deliverTogether(account, [updateAt(3, 1)])).toEqual([{ status: "ok" }]);
    expect(rowOf(account, GROWTH_ROW)?.status).toBe("CANCELLED");
    expect(account.activations).toEqual([]);
  });

  /** @scenario A provider read failure retries the subscription update */
  it("leaves the row unchanged on a failed current-state read and reconciles on retry", async () => {
    const account = paid();
    seedSeats(account, 8);
    account.stripe.refuse({
      operation: "getSubscription",
      error: new Error("Stripe unavailable"),
      times: 1,
    });
    const event = updateAt(3, 1);

    expect(await deliverTogether(account, [event])).toEqual([
      expect.objectContaining({ status: "error", httpStatus: 500 }),
    ]);
    expect(rowOf(account, GROWTH_ROW)?.maxMembers).toBe(2);

    expect(await deliverTogether(account, [event])).toEqual([{ status: "ok" }]);
    expect(rowOf(account, GROWTH_ROW)?.maxMembers).toBe(8);
  });
});

describe("given a tiered organization upgrading to Growth seats", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout"] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** @scenario "An upgrade's checkout, subscription-active and payment messages arrive together in any order and the old plan stops" */
  it.each(ORDERS)(
    "stops the old plan once when the messages arrive %s, %s, %s",
    async (...order) => {
      const upgrade = harness({
        growth: {},
        tiered: { status: "ACTIVE", stripeSubscriptionId: TIERED_STRIPE },
      });

      const results = await deliverTogether(
        upgrade,
        order.map((message) => MESSAGES[message]()),
      );

      expect(results.map((result) => result.status)).toEqual(["ok", "ok", "ok"]);
      expect(upgrade.stripe.cancellations).toEqual([
        { subscriptionId: TIERED_STRIPE, prorate: true },
      ]);
      expect(rowOf(upgrade, TIERED_ROW)?.status).toBe("CANCELLED");
      expect(upgrade.pricingModels).toContain("SEAT_EVENT");
      expect(rowOf(upgrade, GROWTH_ROW)?.status).toBe("ACTIVE");
    },
  );

  /** @scenario "The start of a Growth subscription is told in whatever order Stripe's messages arrive" */
  it.each(ORDERS)(
    "tells the start when the messages arrive %s, %s, %s, and never again on a renewal",
    async (...order) => {
      const purchase = harness({ growth: {}, tiered: null, pricingModel: "SEAT_EVENT" });

      await deliverTogether(
        purchase,
        order.map((message) => MESSAGES[message]()),
      );
      expect(new Set(purchase.activations)).toEqual(new Set([GROWTH_ROW]));

      purchase.activations.length = 0;
      await deliverTogether(purchase, [
        checkoutCompleted(),
        subscriptionActive(),
        paymentSucceeded("in_renewal"),
      ]);
      expect(purchase.activations).toEqual([]);
    },
  );

  /** @scenario "The start of a Growth subscription is told even when its trial licence cannot be cleared" */
  it.each([
    ["subscription-active", subscriptionActive],
    ["payment", () => paymentSucceeded()],
  ])("tells the start when the licence read fails on the %s message", async (_name, message) => {
    const purchase = harness({
      growth: { stripeSubscriptionId: GROWTH_STRIPE },
      tiered: null,
      pricingModel: "SEAT_EVENT",
      licenseRead: async () => {
        throw new Error("licence store down");
      },
    });

    await deliverTogether(purchase, [message()]);

    expect(rowOf(purchase, GROWTH_ROW)?.status).toBe("ACTIVE");
    expect(purchase.activations).toEqual([GROWTH_ROW]);
  });

  /** @scenario "An organization already billed for both plans is healed by its next Growth payment" */
  it("heals an organization billed for both plans on its next Growth payment", async () => {
    const stuck = harness({
      growth: { status: "ACTIVE", stripeSubscriptionId: GROWTH_STRIPE },
      tiered: { status: "ACTIVE", stripeSubscriptionId: TIERED_STRIPE },
    });

    const [result] = await deliverTogether(stuck, [paymentSucceeded("in_renewal")]);

    expect(result?.status).toBe("ok");
    expect(stuck.stripe.cancellations).toEqual([{ subscriptionId: TIERED_STRIPE, prorate: true }]);
    expect(rowOf(stuck, TIERED_ROW)?.status).toBe("CANCELLED");
    expect(stuck.pricingModels).toEqual(["SEAT_EVENT"]);
  });

  /** @scenario "Stripe refusing to cancel the old plan fails the delivery so Stripe sends it again" */
  it("fails the delivery when Stripe refuses the cancel, and the redelivery cancels once", async () => {
    const upgrade = harness({
      growth: { stripeSubscriptionId: GROWTH_STRIPE },
      tiered: { status: "ACTIVE", stripeSubscriptionId: TIERED_STRIPE },
    });
    upgrade.stripe.refuse({
      operation: "cancelSubscription",
      error: new Error("Stripe is unavailable"),
      times: 1,
    });

    const [first] = await deliverTogether(upgrade, [paymentSucceeded()]);

    expect(first?.status).toBe("error");
    expect(rowOf(upgrade, TIERED_ROW)?.status).toBe("ACTIVE");

    const [redelivery] = await deliverTogether(upgrade, [paymentSucceeded()]);

    expect(redelivery?.status).toBe("ok");
    expect(upgrade.stripe.cancellations).toEqual([
      { subscriptionId: TIERED_STRIPE, prorate: true },
    ]);
    expect(rowOf(upgrade, TIERED_ROW)?.status).toBe("CANCELLED");
    expect(upgrade.activations).toEqual([GROWTH_ROW]);
  });

  /** @scenario "A checkout whose old plan Stripe refuses to cancel still records the rest of the checkout" */
  it("lets waiting members in and announces the start when the old plan's cancel is refused", async () => {
    const upgrade = harness({
      growth: {},
      tiered: { status: "ACTIVE", stripeSubscriptionId: TIERED_STRIPE },
    });
    upgrade.stripe.refuse({
      operation: "cancelSubscription",
      error: new Error("Stripe is unavailable"),
    });

    const [result] = await deliverTogether(upgrade, [checkoutCompleted()]);

    expect(result?.status).toBe("error");
    expect(upgrade.checkoutsPaid).toEqual([GROWTH_ROW]);
    expect(upgrade.activations).toEqual([GROWTH_ROW]);
    expect(rowOf(upgrade, TIERED_ROW)?.status).toBe("ACTIVE");
  });

  /** @scenario "A cancel Stripe refuses because a parallel delivery already ended the old plan counts as done" */
  it("counts a cancel refused after a parallel delivery ended the old plan as done", async () => {
    const stuck = harness({
      growth: { status: "ACTIVE", stripeSubscriptionId: GROWTH_STRIPE },
      tiered: { status: "ACTIVE", stripeSubscriptionId: TIERED_STRIPE },
    });
    stuck.stripe.refuse({
      operation: "cancelSubscription",
      error: new Error("This subscription is already canceled"),
      endedElsewhere: true,
    });

    const [result] = await deliverTogether(stuck, [paymentSucceeded("in_renewal")]);

    expect(result?.status).toBe("ok");
    expect(rowOf(stuck, TIERED_ROW)?.status).toBe("CANCELLED");
  });

  /** @scenario "An old plan Stripe already ended is not cancelled at Stripe again" */
  it("does not cancel at Stripe an old plan Stripe already ended", async () => {
    const stuck = harness({
      growth: { status: "ACTIVE", stripeSubscriptionId: GROWTH_STRIPE },
      tiered: { status: "ACTIVE", stripeSubscriptionId: TIERED_STRIPE },
      tieredAtStripe: "canceled",
    });

    const [result] = await deliverTogether(stuck, [paymentSucceeded("in_renewal")]);

    expect(result?.status).toBe("ok");
    expect(stuck.stripe.cancellations).toEqual([]);
    expect(rowOf(stuck, TIERED_ROW)?.status).toBe("CANCELLED");
  });

  /** @scenario "A Growth renewal on seat pricing with no old plan left changes nothing" */
  it("changes nothing on a Growth renewal with no old plan left", async () => {
    const settled = harness({
      growth: { status: "ACTIVE", stripeSubscriptionId: GROWTH_STRIPE },
      tiered: null,
      pricingModel: "SEAT_EVENT",
    });

    const [result] = await deliverTogether(settled, [paymentSucceeded("in_renewal")]);

    expect(result?.status).toBe("ok");
    expect(settled.stripe.cancellations).toEqual([]);
    expect(settled.pricingModels).toEqual([]);
  });

  /** @scenario "An organization left on tiered pricing with no old plan is moved to seat pricing by its next Growth payment" */
  it("moves an organization left on tiered pricing to seat pricing on its next Growth payment", async () => {
    const leftBehind = harness({
      growth: { status: "ACTIVE", stripeSubscriptionId: GROWTH_STRIPE },
      tiered: { status: "CANCELLED", stripeSubscriptionId: TIERED_STRIPE },
      tieredAtStripe: "canceled",
    });

    const [result] = await deliverTogether(leftBehind, [paymentSucceeded("in_renewal")]);

    expect(result?.status).toBe("ok");
    expect(leftBehind.pricingModels).toEqual(["SEAT_EVENT"]);
    expect(leftBehind.stripe.cancellations).toEqual([]);
  });

  /** @scenario "A checkout whose pricing-model change is refused still records the rest of the checkout and is retried" */
  it("records the rest of a checkout whose pricing-model change is refused, then retries it", async () => {
    const upgrade = harness({
      growth: {},
      tiered: { status: "ACTIVE", stripeSubscriptionId: TIERED_STRIPE },
    });
    upgrade.refusePricingFact(new Error("the lifecycle pipeline refused the fact"));

    const [first] = await deliverTogether(upgrade, [checkoutCompleted()]);

    expect(first?.status).toBe("error");
    expect(upgrade.checkoutsPaid).toEqual([GROWTH_ROW]);
    expect(upgrade.activations).toEqual([GROWTH_ROW]);
    expect(rowOf(upgrade, TIERED_ROW)?.status).toBe("ACTIVE");

    const [redelivery] = await deliverTogether(upgrade, [checkoutCompleted()]);

    expect(redelivery?.status).toBe("ok");
    expect(upgrade.pricingModels).toEqual(["SEAT_EVENT"]);
    expect(upgrade.stripe.cancellations).toEqual([
      { subscriptionId: TIERED_STRIPE, prorate: true },
    ]);
    expect(upgrade.activations).toEqual([GROWTH_ROW]);
  });

  /** @scenario "An old plan our records cancelled but Stripe still bills is cancelled at Stripe by the next Growth payment" */
  it("cancels at Stripe an old plan our records already cancelled", async () => {
    const leaking = harness({
      growth: { status: "ACTIVE", stripeSubscriptionId: GROWTH_STRIPE },
      tiered: { status: "CANCELLED", stripeSubscriptionId: TIERED_STRIPE },
      pricingModel: "SEAT_EVENT",
    });

    const [result] = await deliverTogether(leaking, [paymentSucceeded("in_renewal")]);

    expect(result?.status).toBe("ok");
    expect(leaking.stripe.cancellations).toEqual([
      { subscriptionId: TIERED_STRIPE, prorate: true },
    ]);
    expect(leaking.pricingModels).toEqual([]);
  });

  /** @scenario "An old plan Stripe no longer holds does not block the Growth payment" */
  it("does not block the Growth payment on an old plan Stripe no longer holds", async () => {
    const stuck = harness({
      growth: { status: "ACTIVE", stripeSubscriptionId: GROWTH_STRIPE },
      tiered: { status: "ACTIVE", stripeSubscriptionId: TIERED_STRIPE },
      tieredAtStripe: "missing",
      pricingModel: "SEAT_EVENT",
    });

    const [result] = await deliverTogether(stuck, [paymentSucceeded("in_renewal")]);

    expect(result?.status).toBe("ok");
    expect(stuck.stripe.cancellations).toEqual([]);
    expect(rowOf(stuck, TIERED_ROW)?.status).toBe("CANCELLED");
  });

  /** @scenario "A Stripe failure on an old plan our records already cancelled does not fail the Growth payment" */
  it("does not fail a Growth payment on a Stripe failure for a plan our records cancelled", async () => {
    const settled = harness({
      growth: { status: "ACTIVE", stripeSubscriptionId: GROWTH_STRIPE },
      tiered: { status: "CANCELLED", stripeSubscriptionId: TIERED_STRIPE },
      tieredAtStripe: "canceled",
      pricingModel: "SEAT_EVENT",
    });
    // The payment reads the Growth subscription first, then the old plan.
    settled.stripe.refuse({
      operation: "getSubscription",
      error: new Error("Stripe is unavailable"),
      allowed: 1,
      times: 1,
    });

    const [result] = await deliverTogether(settled, [paymentSucceeded("in_renewal")]);
    const [next] = await deliverTogether(settled, [paymentSucceeded("in_next")]);

    expect(result?.status).toBe("ok");
    expect(next?.status).toBe("ok");
    expect(settled.stripe.reads).toEqual([GROWTH_STRIPE, GROWTH_STRIPE, TIERED_STRIPE]);
    expect(settled.stripe.cancellations).toEqual([]);
  });

  /** @scenario "A subscription-active message on its own stops the old plan" */
  it("stops the old plan from the subscription-active message alone", async () => {
    const upgrade = harness({
      growth: { stripeSubscriptionId: GROWTH_STRIPE },
      tiered: { status: "ACTIVE", stripeSubscriptionId: TIERED_STRIPE },
    });

    const [result] = await deliverTogether(upgrade, [subscriptionActive()]);

    expect(result?.status).toBe("ok");
    expect(rowOf(upgrade, GROWTH_ROW)?.status).toBe("ACTIVE");
    expect(upgrade.stripe.cancellations).toEqual([
      { subscriptionId: TIERED_STRIPE, prorate: true },
    ]);
    expect(rowOf(upgrade, TIERED_ROW)?.status).toBe("CANCELLED");
  });
});
