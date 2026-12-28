import { AUTO_TOP_UP_TERMS_VERSION } from "@langwatch/enterprise-billing-contract";
/**
 * @vitest-environment node
 *
 * The Stripe callback records a paid credits checkout once, at our own clock, and a dispute, a
 * won dispute and a refund stamp the purchase (ADR-250, specs/credits.feature).
 */
import type { LicensingApi, LicenseStatus } from "@langwatch/enterprise-licensing-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal, type Instant } from "@langwatch/time";
import type Stripe from "stripe";
import { beforeEach, describe, expect, it } from "vitest";

import { MemoryStripePaymentsChannel } from "../../channels/memory/memory.stripe-payments.channel.ts";
import { MemoryStripeSubscriptionsChannel } from "../../channels/memory/memory.stripe-subscriptions.channel.ts";
import { MemoryBillingWebhookOrganizationRepository } from "../../repositories/memory/memory.billing-webhook-organization.repository.ts";
import { MemoryBillingWebhookSubscriptionRepository } from "../../repositories/memory/memory.billing-webhook-subscription.repository.ts";
import { MemoryBillingStore } from "../../repositories/memory/memory.billing.store.ts";
import { MemoryCreditPurchaseRepository } from "../../repositories/memory/memory.credit-purchase.repository.ts";
import { MemoryBillingSubscriptionRepository } from "../../repositories/memory/memory.subscription.repository.ts";
import { creditCheckoutMetadataOf } from "../../rules/credit-checkout.rules.ts";
import type { BillingLifecycleAnnouncerService } from "../billing-lifecycle-announcer.service.ts";
import { EEWebhookService } from "../billing-stripe-webhook.service.ts";
import type { CreditsPaymentAlert } from "../billing-usage-notice.service.ts";
import type { CreditAutoTopUpService } from "../credit-auto-top-up.service.ts";
import type { CreditPaymentFailedNoticeService } from "../credit-payment-failed-notice.service.ts";
import { CreditPurchaseWebhookService } from "../credit-purchase-webhook.service.ts";
import { world } from "./credit-auto-top-up.fixture.ts";

const ORGANIZATION = "org_acme";
const STRIPE_PAID_AT = Temporal.Instant.from("2026-12-14T10:00:00Z");
const RECORDED_AT = Temporal.Instant.from("2026-12-14T10:05:00Z");

type Announced = Parameters<BillingLifecycleAnnouncerService["creditsPurchased"]>[0];
type FailedNotice = Parameters<CreditPaymentFailedNoticeService["noticeFailed"]>[0];

const creditsMetadata = creditCheckoutMetadataOf({
  organizationId: ORGANIZATION,
  amountUsdCents: 1000,
  chargedAmountMinor: 850,
  chargedCurrency: "EUR",
  returnTo: "billing",
  purchasedByUserId: "user_ana",
});

function checkoutEvent({
  type = "checkout.session.completed",
  session = {},
  paidAt = STRIPE_PAID_AT,
}: {
  type?: "checkout.session.completed" | "checkout.session.async_payment_succeeded";
  session?: Partial<Stripe.Checkout.Session>;
  paidAt?: Instant;
} = {}): Stripe.Event {
  return createApiFixture<Stripe.Event>({
    id: `evt_${type}_${session.id ?? "cs_credits_1"}`,
    type,
    created: Math.floor(paidAt.epochMilliseconds / 1000),
    data: {
      object: createApiFixture<Stripe.Checkout.Session>({
        id: "cs_credits_1",
        object: "checkout.session",
        mode: "payment",
        payment_status: "paid",
        customer: "cus_acme",
        currency: "eur",
        amount_subtotal: 850,
        amount_total: 1029,
        payment_intent: "pi_credits_1",
        invoice: "in_credits_1",
        subscription: null,
        payment_link: null,
        client_reference_id: `credits_${ORGANIZATION}`,
        metadata: creditsMetadata,
        created: Math.floor(STRIPE_PAID_AT.epochMilliseconds / 1000),
        ...session,
      }) as never,
    },
  } as never);
}

function chargeEvent(
  type:
    | "charge.dispute.created"
    | "charge.dispute.updated"
    | "charge.dispute.funds_withdrawn"
    | "charge.dispute.closed"
    | "charge.refunded",
  object: Record<string, unknown>,
): Stripe.Event {
  return createApiFixture<Stripe.Event>({
    id: `evt_${type}`,
    type,
    created: Math.floor(STRIPE_PAID_AT.epochMilliseconds / 1000),
    data: { object: object as never },
  } as never);
}

describe("given the Stripe callback with credits composed", () => {
  let store: MemoryBillingStore;
  let announced: Announced[];
  let failedNotices: FailedNotice[];
  let clock: Instant;
  let payments: MemoryStripePaymentsChannel;
  let host: {
    creditsAlerts: CreditsPaymentAlert[];
    sendSlackCreditsPayment: (alert: CreditsPaymentAlert) => Promise<void>;
  };

  /** What the webhook asked of auto top-up; `failReversal` fails the next turn-off once. */
  let autoTopUpAsked: { agreementPaid: string[]; reversed: { keys: string[]; reason: string }[] };
  let failReversal: boolean;
  /** Fails the next refund write once, through the twin the webhook is given. */
  let failRefund: boolean;
  /** Runs while the agreement is written, as a refund delivered at that moment would. */
  let duringAgreement: (() => Promise<unknown>) | null;
  /** The real auto top-up service, when a test needs the agreement it writes. */
  let autoTopUpService: CreditAutoTopUpService | null;
  const autoTopUp = {
    agreementPaid: async ({ checkoutSessionId }: { checkoutSessionId: string }) => {
      autoTopUpAsked.agreementPaid.push(checkoutSessionId);
      await duringAgreement?.();
    },
    topUpInvoicePaid: async () => "handled" as const,
    purchaseReversed: async ({
      purchases,
      reason,
    }: {
      purchases: readonly { stripeCheckoutSessionId: string }[];
      reason: string;
    }) => {
      if (failReversal) {
        failReversal = false;
        throw new Error("agreement write failed");
      }
      const keys = purchases.map((purchase) => purchase.stripeCheckoutSessionId);
      autoTopUpAsked.reversed.push({ keys, reason });
    },
  };

  const webhook = ({ withCredits = true }: { withCredits?: boolean } = {}) => {
    const subscriptions = MemoryBillingSubscriptionRepository.create(store);
    return EEWebhookService.create({
      subscriptionRepository: MemoryBillingWebhookSubscriptionRepository.create({
        subscriptions,
        store,
      }),
      organizationRepository: MemoryBillingWebhookOrganizationRepository.create(store),
      stripeSubscriptions: MemoryStripeSubscriptionsChannel.create(),
      itemCalculator: { calculateQuantityForPrice: () => 0, prices: {} as never },
      licenses: createApiFixture<LicensingApi>({
        getLicenseStatus: async () => ({ hasLicense: false }) as LicenseStatus,
      }),
      host: {
        sendSlackSubscriptionEvent: async () => {},
        sendSlackBillingThresholdFailureAlert: async () => {},
        sendSlackAccountPaymentFailed: async () => {},
      },
      stripeConsistencyDelayMs: 0,
      ...(withCredits ? { credits: credits() } : {}),
    });
  };

  const purchasesWithFaults = () => {
    const purchases = MemoryCreditPurchaseRepository.create(store);
    const markRefunded = purchases.markRefunded.bind(purchases);
    purchases.markRefunded = async (input) => {
      if (!failRefund) return markRefunded(input);
      failRefund = false;
      throw new Error("refund write failed");
    };
    return purchases;
  };

  const credits = () =>
    CreditPurchaseWebhookService.create({
      purchases: purchasesWithFaults(),
      payments,
      alerts: host,
      failedPayments: {
        noticeFailed: async (input) => {
          failedNotices.push(input);
        },
      },
      announcer: {
        creditsPurchased: async (input) => {
          announced.push(input);
        },
      },
      now: () => clock,
      autoTopUp: () => autoTopUpService ?? autoTopUp,
    });

  beforeEach(() => {
    autoTopUpAsked = { agreementPaid: [], reversed: [] };
    failReversal = false;
    failRefund = false;
    duringAgreement = null;
    autoTopUpService = null;
    store = MemoryBillingStore.create();
    announced = [];
    failedNotices = [];
    clock = RECORDED_AT;
    payments = MemoryStripePaymentsChannel.create();
    const creditsAlerts: CreditsPaymentAlert[] = [];
    host = {
      creditsAlerts,
      sendSlackCreditsPayment: async (alert) => {
        creditsAlerts.push(alert);
      },
    };
  });

  describe("when a paid credits checkout is delivered", () => {
    it("records one purchase for the organisation with its amount and charge", async () => {
      const result = await webhook().handleEvent(checkoutEvent());

      expect(result).toEqual({ status: "ok" });
      expect(store.creditPurchases).toMatchObject([
        {
          organizationId: ORGANIZATION,
          amountUsdCents: 1000,
          chargedAmountMinor: 850,
          chargedCurrency: "EUR",
          stripeCheckoutSessionId: "cs_credits_1",
          stripePaymentIntentId: "pi_credits_1",
          stripeInvoiceId: "in_credits_1",
          purchasedByUserId: "user_ana",
          state: "paid",
        },
      ]);
    });

    /** @scenario "A purchase counts from when we record it, not from Stripe's event time" */
    it("starts the purchase at our clock and ends it 12 months later", async () => {
      await webhook().handleEvent(checkoutEvent());

      const [purchase] = store.creditPurchases;
      expect(purchase?.purchasedAt.toString()).toBe("2026-12-14T10:05:00Z");
      expect(purchase?.expiresAt.toString()).toBe("2027-12-14T10:05:00Z");
    });

    it("keeps one purchase when the same checkout is delivered again", async () => {
      await webhook().handleEvent(checkoutEvent());
      clock = RECORDED_AT.add({ hours: 1 });

      await webhook().handleEvent(checkoutEvent());

      expect(store.creditPurchases).toHaveLength(1);
      expect(store.creditPurchases[0]?.purchasedAt.toString()).toBe("2026-12-14T10:05:00Z");
    });

    it("records the fact once, restated identically on a replay", async () => {
      await webhook().handleEvent(checkoutEvent());
      clock = RECORDED_AT.add({ hours: 1 });
      await webhook().handleEvent(checkoutEvent());

      const [first, second] = announced;
      expect(first).toMatchObject({
        organizationId: ORGANIZATION,
        purchaseId: store.creditPurchases[0]?.id,
        amountUsdCents: 1000,
        chargedAmountMinor: 850,
        chargedCurrency: "EUR",
        purchasedByUserId: "user_ana",
      });
      expect(first?.purchasedAt.toString()).toBe("2026-12-14T10:05:00Z");
      expect(second).toEqual(first);
    });

    it("records an asynchronous payment only once it succeeds", async () => {
      await webhook().handleEvent(checkoutEvent({ session: { payment_status: "unpaid" } }));
      expect(store.creditPurchases).toEqual([]);

      await webhook().handleEvent(
        checkoutEvent({ type: "checkout.session.async_payment_succeeded" }),
      );

      expect(store.creditPurchases).toHaveLength(1);
    });

    it("records nothing when the amount Stripe took is not the one the checkout asked", async () => {
      const result = await webhook().handleEvent(
        checkoutEvent({ session: { amount_subtotal: 1 } }),
      );

      expect(result).toEqual({ status: "ok" });
      expect(store.creditPurchases).toEqual([]);
      expect(announced).toEqual([]);
    });
  });

  describe("when Stripe refunded or disputed the payment before the purchase is recorded", () => {
    /** @scenario "A refund or dispute that comes before the purchase is recorded still stops it" */
    it("stamps the purchase refunded at our clock when the refund came first", async () => {
      payments.standing({
        paymentIntentId: "pi_credits_1",
        standing: { refunded: true, disputes: [] },
      });
      const early = await webhook().handleEvent(
        chargeEvent("charge.refunded", { id: "ch_1", payment_intent: "pi_credits_1" }),
      );

      await webhook().handleEvent(checkoutEvent());

      expect(early).toEqual({ status: "ok" });
      expect(store.creditPurchases[0]).toMatchObject({ state: "refunded_by_stripe" });
      expect(store.creditPurchases[0]?.refundedAt?.toString()).toBe("2026-12-14T10:05:00Z");
    });

    /** @scenario "A refund or dispute that comes before the purchase is recorded still stops it" */
    it("stores the purchase refunded in the same write, before ops hear of it", async () => {
      payments.standing({
        paymentIntentId: "pi_credits_1",
        standing: { refunded: true, disputes: [{ id: "dp_1", status: "needs_response" }] },
      });
      const statesWhenTold: string[] = [];
      host.sendSlackCreditsPayment = async (alert) => {
        host.creditsAlerts.push(alert);
        statesWhenTold.push(store.creditPurchases[0]?.state ?? "none");
      };

      await webhook().handleEvent(checkoutEvent());
      await webhook().handleEvent(checkoutEvent());

      expect(statesWhenTold[0]).toBe("refunded_by_stripe");
      expect(store.creditPurchases[0]).toMatchObject({ state: "refunded_by_stripe" });
      expect(store.creditPurchases[0]?.disputedAt?.toString()).toBe("2026-12-14T10:05:00Z");
      expect(host.creditsAlerts.map((alert) => alert.event)).toEqual([
        "purchase_recorded",
        "dispute_opened",
        "refunded",
      ]);
    });

    /** @scenario "A refund or dispute that comes before the purchase is recorded still stops it" */
    it.each([
      { statuses: ["needs_response"], state: "disputed" },
      { statuses: ["lost"], state: "disputed" },
      { statuses: ["warning_needs_response"], state: "paid" },
      { statuses: ["won"], state: "kept" },
      { statuses: ["won", "needs_response"], state: "disputed" },
    ])(
      "leaves the purchase $state when its dispute already reads $statuses",
      async ({ statuses, state }) => {
        payments.standing({
          paymentIntentId: "pi_credits_1",
          standing: {
            refunded: false,
            disputes: statuses.map((status, index) => ({ id: `dp_${index + 1}`, status })),
          },
        });

        await webhook().handleEvent(checkoutEvent());

        expect(store.creditPurchases[0]).toMatchObject({ state });
      },
    );

    it("answers an error so Stripe retries when the payment cannot be read", async () => {
      payments.refuseStanding({ error: new Error("Stripe is unreachable") });

      const result = await webhook().handleEvent(checkoutEvent());

      expect(result).toMatchObject({ status: "error" });
    });
  });

  describe("when a subscription checkout is delivered", () => {
    it("records no purchase and answers as the subscription path did before", async () => {
      const subscriptionCheckout = () =>
        checkoutEvent({ session: { mode: "subscription", subscription: "sub_1", metadata: {} } });
      const before = await webhook({ withCredits: false }).handleEvent(subscriptionCheckout());

      const after = await webhook().handleEvent(subscriptionCheckout());

      expect(after).toEqual(before);
      expect(store.creditPurchases).toEqual([]);
    });
  });

  describe("when the payment is disputed", () => {
    it("stamps the purchase disputed at our clock", async () => {
      await webhook().handleEvent(checkoutEvent());
      clock = RECORDED_AT.add({ hours: 5 * 24 });

      await webhook().handleEvent(
        chargeEvent("charge.dispute.created", {
          id: "dp_1",
          payment_intent: "pi_credits_1",
          status: "needs_response",
        }),
      );

      expect(store.creditPurchases[0]).toMatchObject({ state: "disputed" });
      expect(store.creditPurchases[0]?.disputedAt?.toString()).toBe("2026-12-19T10:05:00Z");
    });

    it("stamps the purchase kept when the dispute is won, never before", async () => {
      await webhook().handleEvent(checkoutEvent());
      clock = RECORDED_AT.add({ hours: 5 * 24 });
      await webhook().handleEvent(
        chargeEvent("charge.dispute.created", {
          id: "dp_1",
          payment_intent: "pi_credits_1",
          status: "needs_response",
        }),
      );
      clock = RECORDED_AT.add({ hours: 9 * 24 });

      await webhook().handleEvent(
        chargeEvent("charge.dispute.closed", {
          id: "dp_1",
          payment_intent: "pi_credits_1",
          status: "won",
        }),
      );

      const [purchase] = store.creditPurchases;
      expect(purchase).toMatchObject({ state: "kept" });
      expect(purchase?.disputedAt?.toString()).toBe("2026-12-19T10:05:00Z");
      expect(purchase?.keptAt?.toString()).toBe("2026-12-23T10:05:00Z");
    });

    it("keeps the purchase disputed when the dispute is lost", async () => {
      await webhook().handleEvent(checkoutEvent());
      await webhook().handleEvent(
        chargeEvent("charge.dispute.created", {
          id: "dp_1",
          payment_intent: "pi_credits_1",
          status: "needs_response",
        }),
      );

      await webhook().handleEvent(
        chargeEvent("charge.dispute.closed", {
          id: "dp_1",
          payment_intent: "pi_credits_1",
          status: "lost",
        }),
      );

      expect(store.creditPurchases[0]).toMatchObject({ state: "disputed", keptAt: null });
    });

    it("stamps the purchase refunded when Stripe refunds the payment", async () => {
      await webhook().handleEvent(checkoutEvent());

      await webhook().handleEvent(
        chargeEvent("charge.refunded", { id: "ch_1", payment_intent: "pi_credits_1" }),
      );

      expect(store.creditPurchases[0]).toMatchObject({ state: "refunded_by_stripe" });
    });

    /** @scenario "An inquiry that closes without a chargeback never stops the credit" */
    it("leaves the purchase paying through an inquiry that closes as warning_closed", async () => {
      await webhook().handleEvent(checkoutEvent());
      const inquiry = { id: "dp_1", payment_intent: "pi_credits_1" };

      await webhook().handleEvent(
        chargeEvent("charge.dispute.created", { ...inquiry, status: "warning_needs_response" }),
      );
      await webhook().handleEvent(
        chargeEvent("charge.dispute.closed", { ...inquiry, status: "warning_closed" }),
      );

      expect(store.creditPurchases[0]).toMatchObject({
        state: "paid",
        disputedAt: null,
        keptAt: null,
      });
    });

    /** @scenario "An inquiry that turns into a chargeback stops the credit from then" */
    it.each(["charge.dispute.updated", "charge.dispute.funds_withdrawn"] as const)(
      "stamps the purchase disputed at our clock when %s says the inquiry escalated",
      async (type) => {
        await webhook().handleEvent(checkoutEvent());
        const inquiry = { id: "dp_1", payment_intent: "pi_credits_1" };
        await webhook().handleEvent(
          chargeEvent("charge.dispute.created", { ...inquiry, status: "warning_needs_response" }),
        );
        clock = RECORDED_AT.add({ hours: 3 * 24 });

        await webhook().handleEvent(chargeEvent(type, { ...inquiry, status: "needs_response" }));

        expect(store.creditPurchases[0]).toMatchObject({ state: "disputed" });
        expect(store.creditPurchases[0]?.disputedAt?.toString()).toBe("2026-12-17T10:05:00Z");
      },
    );

    it("answers ok for a dispute on a payment that bought no credits", async () => {
      const result = await webhook().handleEvent(
        chargeEvent("charge.dispute.created", {
          id: "dp_2",
          payment_intent: "pi_seat",
          status: "needs_response",
        }),
      );

      expect(result).toEqual({ status: "ok" });
      expect(store.creditPurchases).toEqual([]);
    });
  });

  describe("when the same payment is disputed again after a won dispute", () => {
    const disputeOf = (id: string, status: string) => ({
      id,
      payment_intent: "pi_credits_1",
      status,
      reason: "fraudulent",
    });
    const opened = (id: string, status = "needs_response") =>
      chargeEvent("charge.dispute.created", disputeOf(id, status));
    const closed = (id: string, status: string) =>
      chargeEvent("charge.dispute.closed", disputeOf(id, status));
    const at = (days: number) => RECORDED_AT.add({ hours: days * 24 });
    const stored = async () =>
      (
        await MemoryCreditPurchaseRepository.create(store).findByOrganization({
          organizationId: ORGANIZATION,
        })
      )[0];
    const timesOf = (purchase: Awaited<ReturnType<typeof stored>>) =>
      purchase?.disputes.map(({ stripeDisputeId, disputedAt, keptAt }) => ({
        stripeDisputeId,
        disputedAt: disputedAt.toString(),
        keptAt: keptAt?.toString() ?? null,
      }));

    async function firstDisputeWon() {
      await webhook().handleEvent(checkoutEvent());
      clock = at(5);
      await webhook().handleEvent(opened("dp_1"));
      clock = at(9);
      await webhook().handleEvent(closed("dp_1", "won"));
    }

    /** @scenario "A second chargeback after a won dispute stops the purchase again" */
    it("stops the purchase from when the second chargeback is recorded", async () => {
      await firstDisputeWon();
      clock = at(20);

      await webhook().handleEvent(opened("dp_2"));

      const purchase = await stored();
      expect(purchase?.state).toBe("disputed");
      expect(timesOf(purchase)).toEqual([
        {
          stripeDisputeId: "dp_1",
          disputedAt: "2026-12-19T10:05:00Z",
          keptAt: "2026-12-23T10:05:00Z",
        },
        { stripeDisputeId: "dp_2", disputedAt: "2027-01-03T10:05:00Z", keptAt: null },
      ]);
      expect(host.creditsAlerts.map((alert) => alert.event)).toEqual([
        "purchase_recorded",
        "dispute_opened",
        "dispute_won",
        "dispute_opened",
      ]);
      expect(autoTopUpAsked.reversed.map(({ reason }) => reason)).toContain("disputed");
    });

    /** @scenario "A second dispute we win restores the credit from its win" */
    it("restores the purchase from the second win", async () => {
      await firstDisputeWon();
      clock = at(20);
      await webhook().handleEvent(opened("dp_2"));
      clock = at(25);

      await webhook().handleEvent(closed("dp_2", "won"));

      const purchase = await stored();
      expect(purchase?.state).toBe("kept");
      expect(timesOf(purchase)?.[1]).toEqual({
        stripeDisputeId: "dp_2",
        disputedAt: "2027-01-03T10:05:00Z",
        keptAt: "2027-01-08T10:05:00Z",
      });
    });

    /** @scenario "Each dispute is stamped once, whatever Stripe sends again" */
    it("moves no time and tells ops nothing new when either dispute is delivered again", async () => {
      await firstDisputeWon();
      clock = at(20);
      await webhook().handleEvent(opened("dp_2"));
      const before = timesOf(await stored());
      const alerts = host.creditsAlerts.length;
      clock = at(22);

      await webhook().handleEvent(opened("dp_1"));
      await webhook().handleEvent(closed("dp_1", "won"));
      await webhook().handleEvent(opened("dp_2"));
      await webhook().handleEvent(
        chargeEvent("charge.dispute.updated", disputeOf("dp_2", "under_review")),
      );
      await webhook().handleEvent(
        chargeEvent("charge.dispute.funds_withdrawn", disputeOf("dp_2", "needs_response")),
      );

      expect(timesOf(await stored())).toEqual(before);
      expect((await stored())?.state).toBe("disputed");
      expect(host.creditsAlerts).toHaveLength(alerts);
    });

    /** @scenario "Each dispute is stamped once, whatever Stripe sends again" */
    it("keeps a lost second dispute open from its first opening, posting the loss on each delivery", async () => {
      await firstDisputeWon();
      clock = at(20);
      await webhook().handleEvent(opened("dp_2"));
      clock = at(30);

      await webhook().handleEvent(closed("dp_2", "lost"));
      await webhook().handleEvent(closed("dp_2", "lost"));

      expect(timesOf(await stored())?.[1]).toEqual({
        stripeDisputeId: "dp_2",
        disputedAt: "2027-01-03T10:05:00Z",
        keptAt: null,
      });
      expect(host.creditsAlerts.filter((alert) => alert.event === "dispute_lost")).toHaveLength(2);
    });

    /** @scenario "A second dispute won before its opening is seen stops nothing" */
    it("stamps a second win seen before its opening as a dispute of no length", async () => {
      await firstDisputeWon();
      clock = at(20);
      await webhook().handleEvent(closed("dp_2", "won"));
      clock = at(21);

      await webhook().handleEvent(opened("dp_2"));

      const purchase = await stored();
      expect(purchase?.state).toBe("kept");
      expect(timesOf(purchase)?.[1]).toEqual({
        stripeDisputeId: "dp_2",
        disputedAt: "2027-01-03T10:05:00Z",
        keptAt: "2027-01-03T10:05:00Z",
      });
    });

    /** @scenario "A purchase disputed before each dispute was kept apart reads Stripe on each dispute event and stops only from then" */
    it("reads Stripe's disputes for a purchase stamped before, stamping each at our clock now", async () => {
      await webhook().handleEvent(checkoutEvent());
      const [legacy] = store.creditPurchases;
      store.creditPurchases[0] = {
        ...legacy!,
        state: "kept",
        disputedAt: at(5),
        keptAt: at(9),
      };
      payments.standing({
        paymentIntentId: "pi_credits_1",
        standing: {
          refunded: false,
          disputes: [
            { id: "dp_2", status: "needs_response" },
            { id: "dp_1", status: "won" },
          ],
        },
      });
      clock = at(20);
      const readsBefore = payments.standingReads.length;
      const alertsBefore = host.creditsAlerts.length;

      await webhook().handleEvent(
        chargeEvent("charge.dispute.updated", disputeOf("dp_2", "under_review")),
      );
      clock = at(22);
      await webhook().handleEvent(opened("dp_1"));

      const purchase = await stored();
      expect(purchase?.state).toBe("disputed");
      expect(purchase?.disputedAt?.toString()).toBe("2026-12-19T10:05:00Z");
      expect(purchase?.keptAt?.toString()).toBe("2026-12-23T10:05:00Z");
      expect(timesOf(purchase)).toEqual(
        expect.arrayContaining([
          {
            stripeDisputeId: "dp_1",
            disputedAt: "2027-01-03T10:05:00Z",
            keptAt: "2027-01-03T10:05:00Z",
          },
          { stripeDisputeId: "dp_2", disputedAt: "2027-01-03T10:05:00Z", keptAt: null },
        ]),
      );
      expect(purchase?.disputes).toHaveLength(2);
      expect(payments.standingReads.slice(readsBefore)).toEqual(["pi_credits_1", "pi_credits_1"]);
      // Ops hear of the chargeback found, not again of the win the previous release announced.
      expect(host.creditsAlerts.slice(alertsBefore).map((alert) => alert.event)).toEqual([
        "dispute_opened",
      ]);
    });

    /** @scenario "A purchase disputed before each dispute was kept apart reads Stripe on each dispute event and stops only from then" */
    it("keeps paying when the chargeback Stripe holds for an older purchase was already won", async () => {
      await webhook().handleEvent(checkoutEvent());
      store.creditPurchases[0] = {
        ...store.creditPurchases[0]!,
        state: "kept",
        disputedAt: at(5),
        keptAt: at(9),
      };
      payments.standing({
        paymentIntentId: "pi_credits_1",
        standing: {
          refunded: false,
          disputes: [
            { id: "dp_2", status: "won" },
            { id: "dp_1", status: "won" },
          ],
        },
      });
      clock = at(20);

      await webhook().handleEvent(opened("dp_2"));

      const purchase = await stored();
      expect(purchase?.state).toBe("kept");
      expect(timesOf(purchase)).toEqual(
        expect.arrayContaining([
          {
            stripeDisputeId: "dp_1",
            disputedAt: "2027-01-03T10:05:00Z",
            keptAt: "2027-01-03T10:05:00Z",
          },
          {
            stripeDisputeId: "dp_2",
            disputedAt: "2027-01-03T10:05:00Z",
            keptAt: "2027-01-03T10:05:00Z",
          },
        ]),
      );
      expect(purchase?.disputes).toHaveLength(2);
    });

    /** A purchase the previous release disputed and won: first-dispute stamps, no dispute rows. */
    async function disputedBeforeRows() {
      await webhook().handleEvent(checkoutEvent());
      store.creditPurchases[0] = {
        ...store.creditPurchases[0]!,
        state: "kept",
        disputedAt: at(5),
        keptAt: at(9),
      };
    }
    const alertsAfter = async (event: () => Stripe.Event) => {
      const before = host.creditsAlerts.length;
      await webhook().handleEvent(event());
      return host.creditsAlerts.slice(before).map((alert) => alert.event);
    };

    /** @scenario "A won event sent again for a purchase disputed before disputes were kept apart is not announced again" */
    it("records the re-sent win of an older dispute without announcing it again", async () => {
      await disputedBeforeRows();
      payments.standing({
        paymentIntentId: "pi_credits_1",
        standing: { refunded: false, disputes: [{ id: "dp_1", status: "won" }] },
      });
      clock = at(20);

      const alerts = await alertsAfter(() => closed("dp_1", "won"));

      expect(alerts).toEqual([]);
      expect(timesOf(await stored())).toEqual([
        {
          stripeDisputeId: "dp_1",
          disputedAt: "2027-01-03T10:05:00Z",
          keptAt: "2027-01-03T10:05:00Z",
        },
      ]);
    });

    /** @scenario "A win whose opening was never seen is announced once on a purchase whose disputes are kept apart" */
    it("announces once a win whose opening was never seen on a purchase with dispute rows", async () => {
      await firstDisputeWon();
      payments.standing({
        paymentIntentId: "pi_credits_1",
        standing: {
          refunded: false,
          disputes: [
            { id: "dp_2", status: "won" },
            { id: "dp_1", status: "won" },
          ],
        },
      });
      clock = at(20);

      expect(await alertsAfter(() => closed("dp_2", "won"))).toEqual(["dispute_won"]);
    });

    /** @scenario "The win of a dispute the previous release left open is announced" */
    it("announces the win of a dispute the previous release left open", async () => {
      await webhook().handleEvent(checkoutEvent());
      store.creditPurchases[0] = {
        ...store.creditPurchases[0]!,
        state: "disputed",
        disputedAt: at(5),
      };
      payments.standing({
        paymentIntentId: "pi_credits_1",
        standing: { refunded: false, disputes: [{ id: "dp_1", status: "won" }] },
      });
      clock = at(20);

      expect(await alertsAfter(() => closed("dp_1", "won"))).toEqual(["dispute_won"]);
    });

    /** @scenario "A chargeback the previous release dropped is announced once when a won event is sent again" */
    it("announces once a dropped chargeback found by a re-sent win, and not the win", async () => {
      await disputedBeforeRows();
      payments.standing({
        paymentIntentId: "pi_credits_1",
        standing: {
          refunded: false,
          disputes: [
            { id: "dp_2", status: "needs_response" },
            { id: "dp_1", status: "won" },
          ],
        },
      });
      clock = at(20);

      expect(await alertsAfter(() => closed("dp_1", "won"))).toEqual(["dispute_opened"]);
    });

    /** @scenario "A win the previous release recorded during the rollout is read again from Stripe" */
    it("keeps the win the previous release recorded, so spend it paid from then stays paid", async () => {
      await webhook().handleEvent(checkoutEvent());
      clock = at(5);
      await webhook().handleEvent(opened("dp_1"));
      store.creditPurchases[0] = {
        ...store.creditPurchases[0]!,
        state: "kept",
        keptAt: at(9),
      };
      payments.standing({
        paymentIntentId: "pi_credits_1",
        standing: { refunded: false, disputes: [{ id: "dp_1", status: "won" }] },
      });
      clock = at(12);

      await webhook().handleEvent(opened("dp_1"));

      const purchase = await stored();
      expect(purchase?.state).toBe("kept");
      expect(timesOf(purchase)).toEqual([
        {
          stripeDisputeId: "dp_1",
          disputedAt: "2026-12-19T10:05:00Z",
          keptAt: "2026-12-23T10:05:00Z",
        },
      ]);
    });

    /** @scenario "A chargeback the previous release dropped after our win is read from Stripe" */
    it.each([
      ["a replayed win", () => closed("dp_1", "won")],
      ["an inquiry", () => opened("dp_3", "warning_needs_response")],
      ["a closed inquiry", () => closed("dp_3", "warning_closed")],
    ])("stops the purchase from now when %s finds a dropped chargeback", async (_, event) => {
      await firstDisputeWon();
      payments.standing({
        paymentIntentId: "pi_credits_1",
        standing: {
          refunded: false,
          disputes: [
            { id: "dp_2", status: "needs_response" },
            { id: "dp_1", status: "won" },
          ],
        },
      });
      clock = at(20);

      await webhook().handleEvent(event());

      const purchase = await stored();
      expect(purchase?.state).toBe("disputed");
      expect(timesOf(purchase)?.find(({ stripeDisputeId }) => stripeDisputeId === "dp_2")).toEqual({
        stripeDisputeId: "dp_2",
        disputedAt: "2027-01-03T10:05:00Z",
        keptAt: null,
      });
      expect(purchase?.disputes.map(({ stripeDisputeId }) => stripeDisputeId)).not.toContain(
        "dp_3",
      );
    });

    /** @scenario "A purchase disputed before each dispute was kept apart reads Stripe on each dispute event and stops only from then" */
    it("reads Stripe for an older purchase on an inquiry, stamping nothing for the inquiry", async () => {
      await webhook().handleEvent(checkoutEvent());
      store.creditPurchases[0] = {
        ...store.creditPurchases[0]!,
        state: "kept",
        disputedAt: at(5),
        keptAt: at(9),
      };
      payments.standing({
        paymentIntentId: "pi_credits_1",
        standing: {
          refunded: false,
          disputes: [
            { id: "dp_2", status: "needs_response" },
            { id: "dp_1", status: "won" },
          ],
        },
      });
      clock = at(20);

      await webhook().handleEvent(opened("dp_3", "warning_needs_response"));

      const purchase = await stored();
      expect(purchase?.state).toBe("disputed");
      expect(purchase?.disputes.map(({ stripeDisputeId }) => stripeDisputeId).toSorted()).toEqual([
        "dp_1",
        "dp_2",
      ]);
    });

    /** @scenario "Ops hear of every credits payment event in Slack" */
    it("tells ops of a chargeback found on a replayed checkout even when the refund write fails", async () => {
      await webhook().handleEvent(checkoutEvent());
      payments.standing({
        paymentIntentId: "pi_credits_1",
        standing: { refunded: true, disputes: [{ id: "dp_1", status: "needs_response" }] },
      });
      failRefund = true;
      clock = at(3);

      const result = await webhook().handleEvent(checkoutEvent());

      expect(result).toMatchObject({ status: "error" });
      expect(host.creditsAlerts.map((alert) => alert.event)).toContain("dispute_opened");
    });

    /** @scenario "A purchase whose disputes only Stripe can say waits for Stripe" */
    it("answers an error and changes nothing when Stripe cannot be read for an older purchase", async () => {
      await webhook().handleEvent(checkoutEvent());
      store.creditPurchases[0] = {
        ...store.creditPurchases[0]!,
        state: "kept",
        disputedAt: at(5),
        keptAt: at(9),
      };
      const before = await stored();
      payments.refuseStanding({ error: new Error("Stripe is unreachable") });
      clock = at(20);

      const result = await webhook().handleEvent(opened("dp_2"));

      expect(result).toMatchObject({ status: "error" });

      expect(await stored()).toEqual(before);
    });

    /** @scenario "A replayed win that finds another chargeback at Stripe still ends auto top-up" */
    it("ends auto top-up when a replayed old win finds a later chargeback at Stripe", async () => {
      await webhook().handleEvent(checkoutEvent());
      store.creditPurchases[0] = {
        ...store.creditPurchases[0]!,
        state: "kept",
        disputedAt: at(5),
        keptAt: at(9),
      };
      payments.standing({
        paymentIntentId: "pi_credits_1",
        standing: {
          refunded: false,
          disputes: [
            { id: "dp_2", status: "needs_response" },
            { id: "dp_1", status: "won" },
          ],
        },
      });
      clock = at(20);

      await webhook().handleEvent(closed("dp_1", "won"));

      expect((await stored())?.state).toBe("disputed");
      expect(autoTopUpAsked.reversed).toEqual([{ keys: ["cs_credits_1"], reason: "disputed" }]);
    });

    /** @scenario "A second dispute that opens as an inquiry stops nothing" */
    it("keeps paying through a second dispute that opens as an inquiry", async () => {
      await firstDisputeWon();
      clock = at(20);

      await webhook().handleEvent(opened("dp_2", "warning_needs_response"));

      const purchase = await stored();
      expect(purchase?.state).toBe("kept");
      expect(purchase?.disputes.map(({ stripeDisputeId }) => stripeDisputeId)).toEqual(["dp_1"]);
    });

    /** @scenario "A checkout recorded after a won dispute and a second chargeback stamps both" */
    it("records the purchase with both disputes when Stripe had both before the checkout landed", async () => {
      payments.standing({
        paymentIntentId: "pi_credits_1",
        standing: {
          refunded: false,
          disputes: [
            { id: "dp_2", status: "needs_response" },
            { id: "dp_1", status: "won" },
          ],
        },
      });

      await webhook().handleEvent(checkoutEvent());

      const purchase = await stored();
      expect(purchase?.state).toBe("disputed");
      expect(timesOf(purchase)).toEqual(
        expect.arrayContaining([
          {
            stripeDisputeId: "dp_1",
            disputedAt: "2026-12-14T10:05:00Z",
            keptAt: "2026-12-14T10:05:00Z",
          },
          { stripeDisputeId: "dp_2", disputedAt: "2026-12-14T10:05:00Z", keptAt: null },
        ]),
      );
      expect(host.creditsAlerts.map((alert) => alert.event).toSorted()).toEqual([
        "dispute_opened",
        "dispute_won",
        "purchase_recorded",
      ]);
    });
  });

  describe("when ops are told in Slack", () => {
    const dispute = (status: string) => ({
      id: "dp_1",
      payment_intent: "pi_credits_1",
      status,
      reason: "fraudulent",
    });

    /** @scenario "Ops hear of every credits payment event in Slack" */
    it("posts one purchase alert, not again on a replay", async () => {
      await webhook().handleEvent(checkoutEvent());
      await webhook().handleEvent(checkoutEvent());

      expect(host.creditsAlerts).toEqual([
        {
          event: "purchase_recorded",
          organizationId: ORGANIZATION,
          amount: "$10.00 (EUR 8.50 charged)",
          stripeId: "pi_credits_1",
        },
      ]);
    });

    /** @scenario "Ops hear of every credits payment event in Slack" */
    it("posts a mismatch alert and records nothing when Stripe took another amount", async () => {
      await webhook().handleEvent(checkoutEvent({ session: { amount_subtotal: 100 } }));

      expect(store.creditPurchases).toEqual([]);
      expect(host.creditsAlerts).toMatchObject([
        { event: "amount_mismatch", organizationId: ORGANIZATION, stripeId: "pi_credits_1" },
      ]);
    });

    /** @scenario "Ops hear of every credits payment event in Slack" */
    it.each([
      { status: "won", event: "dispute_won" },
      { status: "lost", event: "dispute_lost" },
    ])(
      "posts opened once, then $event when the dispute closes $status",
      async ({ status, event }) => {
        await webhook().handleEvent(checkoutEvent());
        await webhook().handleEvent(
          chargeEvent("charge.dispute.created", dispute("needs_response")),
        );
        await webhook().handleEvent(
          chargeEvent("charge.dispute.created", dispute("needs_response")),
        );
        await webhook().handleEvent(chargeEvent("charge.dispute.closed", dispute(status)));

        expect(host.creditsAlerts.map((alert) => alert.event)).toEqual([
          "purchase_recorded",
          "dispute_opened",
          event,
        ]);
        expect(host.creditsAlerts[1]).toMatchObject({ reason: "fraudulent" });
      },
    );

    /** @scenario "Ops hear of every credits payment event in Slack" */
    it("posts a refund alert once", async () => {
      await webhook().handleEvent(checkoutEvent());
      const refund = chargeEvent("charge.refunded", { id: "ch_1", payment_intent: "pi_credits_1" });
      await webhook().handleEvent(refund);
      await webhook().handleEvent(refund);

      expect(host.creditsAlerts.map((alert) => alert.event)).toEqual([
        "purchase_recorded",
        "refunded",
      ]);
    });

    it("posts nothing for a dispute on a payment that bought no credits", async () => {
      await webhook().handleEvent(
        chargeEvent("charge.dispute.closed", { ...dispute("lost"), payment_intent: "pi_seat" }),
      );

      expect(host.creditsAlerts).toEqual([]);
    });

    it("still answers ok when Slack refuses the alert", async () => {
      host.sendSlackCreditsPayment = async () => {
        throw new Error("Slack is down");
      };

      await expect(webhook().handleEvent(checkoutEvent())).resolves.toEqual({ status: "ok" });
      expect(store.creditPurchases).toHaveLength(1);
    });
  });

  describe("when the credits payment fails", () => {
    const failedIntent = (metadata: Record<string, string>) =>
      createApiFixture<Stripe.Event>({
        id: "evt_payment_failed",
        type: "payment_intent.payment_failed",
        created: Math.floor(STRIPE_PAID_AT.epochMilliseconds / 1000),
        data: {
          object: {
            id: "pi_credits_1",
            object: "payment_intent",
            metadata,
            status: "requires_payment_method",
            last_payment_error: { code: "card_declined", decline_code: "insufficient_funds" },
          } as never,
        },
      } as never);

    /** @scenario "A declined or failed credits payment records nothing and tells ops" */
    it("records nothing and posts the decline with Stripe's reason", async () => {
      const result = await webhook().handleEvent(failedIntent(creditsMetadata));

      expect(result).toEqual({ status: "ok" });
      expect(store.creditPurchases).toEqual([]);
      expect(failedNotices).toEqual([]);
      expect(host.creditsAlerts).toEqual([
        {
          event: "payment_failed",
          organizationId: ORGANIZATION,
          amount: "$10.00 (EUR 8.50 charged)",
          stripeId: "pi_credits_1",
          reason: "insufficient_funds",
        },
      ]);
    });

    it("leaves a failed payment that bought no credits to the subscription path", async () => {
      await webhook().handleEvent(failedIntent({ purpose: "seat" }));

      expect(host.creditsAlerts).toEqual([]);
    });

    /** @scenario "A declined or failed credits payment records nothing and tells ops" */
    it("records nothing when a delayed payment fails after the checkout completed", async () => {
      await webhook().handleEvent(checkoutEvent({ session: { payment_status: "unpaid" } }));
      const failed = checkoutEvent({ session: { payment_status: "unpaid" } });
      failed.type = "checkout.session.async_payment_failed" as never;

      await expect(webhook().handleEvent(failed)).resolves.toEqual({ status: "ok" });
      expect(store.creditPurchases).toEqual([]);
    });

    /** @scenario "A delayed payment that fails after checkout emails the buyer and billing managers once" */
    it("asks for the buyer's email on each delivery of a delayed payment that failed", async () => {
      const failed = checkoutEvent({ session: { payment_status: "unpaid" } });
      failed.type = "checkout.session.async_payment_failed" as never;

      await webhook().handleEvent(failed);

      expect(store.creditPurchases).toEqual([]);
      expect(failedNotices).toEqual([
        {
          stripeCheckoutSessionId: "cs_credits_1",
          checkout: expect.objectContaining({
            organizationId: ORGANIZATION,
            purchasedByUserId: "user_ana",
          }),
          amountTotalMinor: 1029,
          currency: "eur",
        },
      ]);
    });

    /** @scenario "A card declined at checkout sends no email" */
    it("emails nobody for a card declined at checkout, and still tells ops", async () => {
      await webhook().handleEvent(failedIntent(creditsMetadata));

      expect(failedNotices).toEqual([]);
      expect(host.creditsAlerts.map((alert) => alert.event)).toEqual(["payment_failed"]);
    });
  });

  describe("when Stripe's events arrive out of order or twice", () => {
    /** @scenario "A dispute won before its opening event is seen keeps the credit paying" */
    it("keeps the purchase paying from the win when the win comes before the dispute", async () => {
      await webhook().handleEvent(checkoutEvent());
      clock = RECORDED_AT.add({ hours: 24 });
      const won = { id: "dp_1", payment_intent: "pi_credits_1", status: "won" };
      await webhook().handleEvent(chargeEvent("charge.dispute.closed", won));
      clock = RECORDED_AT.add({ hours: 48 });

      await webhook().handleEvent(
        chargeEvent("charge.dispute.created", { ...won, status: "needs_response" }),
      );

      const [purchase] = store.creditPurchases;
      expect(purchase).toMatchObject({ state: "kept" });
      expect(purchase?.keptAt?.toString()).toBe("2026-12-15T10:05:00Z");
    });

    /** @scenario "A dispute won before the purchase is recorded keeps the credit when the opening comes late" */
    it("records a win Stripe reported first as kept, so a late opening stops nothing", async () => {
      const won = { id: "dp_1", payment_intent: "pi_credits_1", status: "won" };
      await webhook().handleEvent(chargeEvent("charge.dispute.closed", won));
      payments.standing({
        paymentIntentId: "pi_credits_1",
        standing: { refunded: false, disputes: [{ id: "dp_1", status: "won" }] },
      });
      await webhook().handleEvent(checkoutEvent());
      await webhook().handleEvent(checkoutEvent());
      clock = RECORDED_AT.add({ hours: 24 });
      const opening = chargeEvent("charge.dispute.created", { ...won, status: "needs_response" });
      await webhook().handleEvent(opening);
      await webhook().handleEvent(opening);

      expect(store.creditPurchases).toHaveLength(1);
      const [purchase] = store.creditPurchases;
      expect(purchase).toMatchObject({ state: "kept", refundedAt: null });
      expect(purchase?.disputedAt?.toString()).toBe("2026-12-14T10:05:00Z");
      expect(purchase?.keptAt?.toString()).toBe("2026-12-14T10:05:00Z");
      expect(host.creditsAlerts.map((alert) => alert.event)).toEqual([
        "purchase_recorded",
        "dispute_won",
      ]);
    });

    /** @scenario "A dispute won before the purchase is recorded keeps the credit when the opening comes late" */
    it("writes a win read before the purchase with it, so an opening during the write stops nothing", async () => {
      const won = { id: "dp_1", payment_intent: "pi_credits_1", status: "won" };
      const wonStanding = { refunded: false, disputes: [{ id: "dp_1", status: "won" }] };
      payments.standing({ paymentIntentId: "pi_credits_1", standing: wonStanding });
      payments.changeAfterNextRead({
        paymentIntentId: "pi_credits_1",
        standing: wonStanding,
        land: async () =>
          payments.changeAfterNextRead({
            paymentIntentId: "pi_credits_1",
            standing: wonStanding,
            land: async () => {
              clock = RECORDED_AT.add({ seconds: 1 });
              const opening = chargeEvent("charge.dispute.created", {
                ...won,
                status: "needs_response",
              });
              await webhook().handleEvent(opening);
            },
          }),
      });

      await webhook().handleEvent(checkoutEvent());

      const [purchase] = store.creditPurchases;
      expect(purchase).toMatchObject({ state: "kept", refundedAt: null });
      expect(purchase?.disputedAt?.toString()).toBe("2026-12-14T10:05:00Z");
      expect(purchase?.keptAt?.toString()).toBe("2026-12-14T10:05:00Z");
      expect(host.creditsAlerts.map((alert) => alert.event)).toEqual([
        "purchase_recorded",
        "dispute_won",
      ]);
    });

    /** @scenario "A refund or chargeback that lands while the purchase is written still stops it" */
    it.each([
      {
        type: "charge.refunded" as const,
        object: { id: "ch_1", payment_intent: "pi_credits_1" },
        standing: { refunded: true, disputes: [] },
        state: "refunded_by_stripe",
        stamp: "refundedAt" as const,
        alert: "refunded",
      },
      {
        type: "charge.dispute.created" as const,
        object: { id: "dp_1", payment_intent: "pi_credits_1", status: "needs_response" },
        standing: { refunded: false, disputes: [{ id: "dp_1", status: "needs_response" }] },
        state: "disputed",
        stamp: "disputedAt" as const,
        alert: "dispute_opened",
      },
    ])(
      "stamps a $type that lands while the purchase is written, once",
      async ({ type, object, standing, state, stamp, alert }) => {
        const landed: unknown[] = [];
        payments.changeAfterNextRead({
          paymentIntentId: "pi_credits_1",
          standing,
          land: async () => {
            clock = RECORDED_AT.add({ seconds: 1 });
            landed.push(await webhook().handleEvent(chargeEvent(type, object)));
          },
        });

        await webhook().handleEvent(checkoutEvent());
        const stampAfterOneDelivery = store.creditPurchases[0]?.[stamp]?.toString();
        clock = RECORDED_AT.add({ hours: 1 });
        await webhook().handleEvent(checkoutEvent());

        expect(landed).toEqual([{ status: "ok" }]);
        expect(store.creditPurchases).toHaveLength(1);
        const [purchase] = store.creditPurchases;
        expect(purchase).toMatchObject({ state });
        expect(purchase?.[stamp]?.toString()).toBe("2026-12-14T10:05:01Z");
        expect(stampAfterOneDelivery).toBe("2026-12-14T10:05:01Z");
        expect(host.creditsAlerts.map((each) => each.event)).toEqual(["purchase_recorded", alert]);
      },
    );

    /** @scenario "A checkout delivered again reads the payment once and stamps what it finds" */
    it("reads Stripe once on a replay and stamps the refund that read finds", async () => {
      await webhook().handleEvent(checkoutEvent());
      const readsOnFirstDelivery = payments.standingReads.length;
      payments.standing({
        paymentIntentId: "pi_credits_1",
        standing: { refunded: true, disputes: [] },
      });
      clock = RECORDED_AT.add({ hours: 1 });

      await webhook().handleEvent(checkoutEvent());

      expect(readsOnFirstDelivery).toBe(2);
      expect(payments.standingReads).toHaveLength(3);
      const [purchase] = store.creditPurchases;
      expect(purchase).toMatchObject({ state: "refunded_by_stripe" });
      expect(purchase?.refundedAt?.toString()).toBe("2026-12-14T11:05:00Z");
      expect(host.creditsAlerts.map((alert) => alert.event)).toEqual([
        "purchase_recorded",
        "refunded",
      ]);
    });

    it("keeps a purchase whose dispute is won while it is written", async () => {
      payments.standing({
        paymentIntentId: "pi_credits_1",
        standing: { refunded: false, disputes: [{ id: "dp_1", status: "needs_response" }] },
      });
      payments.changeAfterNextRead({
        paymentIntentId: "pi_credits_1",
        standing: { refunded: false, disputes: [{ id: "dp_1", status: "won" }] },
        land: () =>
          webhook().handleEvent(
            chargeEvent("charge.dispute.closed", {
              id: "dp_1",
              payment_intent: "pi_credits_1",
              status: "won",
            }),
          ),
      });

      await webhook().handleEvent(checkoutEvent());
      await webhook().handleEvent(checkoutEvent());

      expect(store.creditPurchases).toMatchObject([{ state: "kept" }]);
      expect(host.creditsAlerts.map((alert) => alert.event)).toEqual([
        "purchase_recorded",
        "dispute_opened",
        "dispute_won",
      ]);
    });

    /** @scenario "A paid checkout whose standing cannot be read records no credit" */
    it("records no credit while Stripe cannot say whether it was refunded", async () => {
      payments.refuseStanding({ error: new Error("Stripe is unreachable") });

      await expect(webhook().handleEvent(checkoutEvent())).resolves.toMatchObject({
        status: "error",
      });
      expect(store.creditPurchases).toEqual([]);
      expect(host.creditsAlerts).toEqual([]);
    });

    /** @scenario "An unknown Stripe event changes nothing" */
    it("answers ok to an event type it does not know and changes nothing", async () => {
      await webhook().handleEvent(checkoutEvent());
      const unknown = createApiFixture<Stripe.Event>({
        id: "evt_unknown",
        type: "radar.early_fraud_warning.created",
        created: 0,
        data: { object: { id: "issfr_1", payment_intent: "pi_credits_1" } as never },
      } as never);

      await expect(webhook().handleEvent(unknown)).resolves.toEqual({ status: "ok" });
      expect(store.creditPurchases).toMatchObject([{ state: "paid" }]);
      expect(host.creditsAlerts).toHaveLength(1);
    });
  });

  describe("when auto top-up is composed", () => {
    /** @scenario "A purchase reversed before its checkout is recorded turns nothing on" */
    it("never turns auto top-up on from a checkout Stripe had already refunded", async () => {
      payments.standing({
        paymentIntentId: "pi_credits_1",
        standing: { refunded: true, disputes: [] },
      });

      await webhook().handleEvent(checkoutEvent());

      expect(autoTopUpAsked.agreementPaid).toEqual([]);
      expect(autoTopUpAsked.reversed).toEqual([{ keys: ["cs_credits_1"], reason: "refunded" }]);
    });

    it("keeps Stripe's paid time and the wording shown, so a late older checkout stays off", async () => {
      const topUps = world();
      autoTopUpService = topUps.service;
      const shown = "Charge my card 50 USD whenever credits fall below 5 USD.";
      type Paid = { id: string; at: Instant; cents: number; terms?: string };
      const paid = ({ id, at, cents, terms }: Paid) => {
        const paymentIntentId = `pi_${id}`;
        const card = { paymentMethodId: `pm_${id}`, brand: "visa", last4: "4242" };
        topUps.payments.saveCard({ paymentIntentId, card });
        const metadata = creditCheckoutMetadataOf({
          organizationId: ORGANIZATION,
          amountUsdCents: cents,
          chargedAmountMinor: cents,
          chargedCurrency: "USD",
          returnTo: "billing",
          purchasedByUserId: "user_ana",
          autoTopUp: {
            thresholdUsdCents: 500,
            monthlyLimitUsdCents: 10_000,
            termsVersion: AUTO_TOP_UP_TERMS_VERSION,
          },
        });
        const shownText = { submit: { message: terms } } as Stripe.Checkout.Session.CustomText;
        const custom_text = terms ? shownText : undefined;
        const session = { id, currency: "usd", amount_subtotal: cents, metadata, custom_text };
        return checkoutEvent({
          paidAt: at,
          session: { ...session, payment_intent: paymentIntentId, invoice: `in_${id}` },
        });
      };

      await webhook().handleEvent(
        paid({ id: "cs_newer", at: STRIPE_PAID_AT, cents: 5000, terms: shown }),
      );
      const older = STRIPE_PAID_AT.subtract({ minutes: 5 });
      await webhook().handleEvent(paid({ id: "cs_older", at: older, cents: 2500 }));

      const stored = topUps.store.autoTopUpAgreements.map((row) => ({
        session: row.stripeCheckoutSessionId,
        status: row.status,
        agreedAt: row.agreedAt.toString(),
      }));
      expect(stored).toEqual([
        { session: "cs_newer", status: "on", agreedAt: STRIPE_PAID_AT.toString() },
        { session: "cs_older", status: "ended", agreedAt: older.toString() },
      ]);
      expect(topUps.store.autoTopUpAgreements[0]?.termsText).toBe(shown);
    });

    it("turns auto top-up on from a paid checkout", async () => {
      await webhook().handleEvent(checkoutEvent());

      expect(autoTopUpAsked.agreementPaid).toEqual(["cs_credits_1"]);
    });

    /** @scenario "A redelivered refund still turns auto top-up off" */
    it("turns auto top-up off on the redelivery when the first delivery's turn-off failed", async () => {
      await webhook().handleEvent(checkoutEvent());
      const refund = chargeEvent("charge.refunded", { id: "ch_1", payment_intent: "pi_credits_1" });
      failReversal = true;

      await expect(webhook().handleEvent(refund)).resolves.toMatchObject({ status: "error" });
      await webhook().handleEvent(refund);

      expect(store.creditPurchases[0]).toMatchObject({ state: "refunded_by_stripe" });
      expect(autoTopUpAsked.reversed).toEqual([{ keys: ["cs_credits_1"], reason: "refunded" }]);
    });

    /** @scenario "A refund stamped while the agreement was written turns it off" */
    it("turns the new agreement off when the refund was stamped while it was written", async () => {
      duringAgreement = () =>
        MemoryCreditPurchaseRepository.create(store).markRefunded({
          stripePaymentIntentId: "pi_credits_1",
          at: clock,
        });

      await webhook().handleEvent(checkoutEvent());

      expect(autoTopUpAsked.agreementPaid).toEqual(["cs_credits_1"]);
      expect(autoTopUpAsked.reversed).toEqual([{ keys: ["cs_credits_1"], reason: "refunded" }]);
    });

    /** @scenario "A chargeback after a refund ends auto top-up as refunded" */
    it("ends it with the reason stored on the purchase, not the later event's", async () => {
      await webhook().handleEvent(checkoutEvent());
      const refund = chargeEvent("charge.refunded", { id: "ch_1", payment_intent: "pi_credits_1" });
      failReversal = true;
      await expect(webhook().handleEvent(refund)).resolves.toMatchObject({ status: "error" });

      await webhook().handleEvent(
        chargeEvent("charge.dispute.created", {
          id: "dp_1",
          payment_intent: "pi_credits_1",
          status: "needs_response",
        }),
      );

      expect(autoTopUpAsked.reversed).toEqual([{ keys: ["cs_credits_1"], reason: "refunded" }]);
    });

    /** @scenario "A chargeback after a refund is still recorded and told to ops" */
    it("still records and tells ops of a chargeback after a refund, and the purchase stays refunded", async () => {
      await webhook().handleEvent(checkoutEvent());
      await webhook().handleEvent(
        chargeEvent("charge.refunded", { id: "ch_1", payment_intent: "pi_credits_1" }),
      );

      await webhook().handleEvent(
        chargeEvent("charge.dispute.created", {
          id: "dp_1",
          payment_intent: "pi_credits_1",
          status: "needs_response",
        }),
      );
      await webhook().handleEvent(
        chargeEvent("charge.dispute.closed", {
          id: "dp_1",
          payment_intent: "pi_credits_1",
          status: "won",
        }),
      );

      const [purchase] = await MemoryCreditPurchaseRepository.create(store).findByOrganization({
        organizationId: ORGANIZATION,
      });
      expect(purchase?.state).toBe("refunded_by_stripe");
      expect(purchase?.disputes.map(({ stripeDisputeId }) => stripeDisputeId)).toEqual(["dp_1"]);
      expect(purchase?.disputes[0]?.keptAt).toBeNull();
      expect(host.creditsAlerts.map((alert) => alert.event)).toEqual([
        "purchase_recorded",
        "refunded",
        "dispute_opened",
      ]);
    });
  });
});
