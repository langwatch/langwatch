/**
 * @vitest-environment node
 *
 * The Stripe callback settles a paid seat invoice itself, raising the seat line it bought, then
 * announces it, so the role change or approval waiting on it settles with no browser tab open.
 * @see ../../../../../../../specs/licensing/role-change-seat.feature
 */
import { AmbiguousSubscriptionError } from "@langwatch/enterprise-billing-contract";
import type { LicensingApi, LicenseStatus } from "@langwatch/enterprise-licensing-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type Stripe from "stripe";
import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";

import { MemoryStripeSubscriptionsChannel } from "../../channels/memory/memory.stripe-subscriptions.channel.ts";
import { MemoryBillingWebhookOrganizationRepository } from "../../repositories/memory/memory.billing-webhook-organization.repository.ts";
import { MemoryBillingWebhookSubscriptionRepository } from "../../repositories/memory/memory.billing-webhook-subscription.repository.ts";
import { MemoryBillingStore } from "../../repositories/memory/memory.billing.store.ts";
import { MemoryBillingSubscriptionRepository } from "../../repositories/memory/memory.subscription.repository.ts";
import { seatInvoiceMetadata } from "../../rules/seat-invoice.rules.ts";
import type { BillingLifecycleAnnouncerService } from "../billing-lifecycle-announcer.service.ts";
import { EEWebhookService } from "../billing-stripe-webhook.service.ts";
import type { SeatPurchaseService } from "../seat-purchase.service.ts";

const paidEvent = (invoice: Partial<Stripe.Invoice>): Stripe.Event =>
  createApiFixture<Stripe.InvoicePaidEvent>({
    id: `evt_${invoice.id}`,
    type: "invoice.paid",
    data: {
      object: createApiFixture<Stripe.Invoice>({
        subscription: null,
        customer: "cus_acme",
        collection_method: "charge_automatically",
        amount_due: 519,
        currency: "usd",
        number: null,
        created: 1_793_000_000,
        metadata: {},
        ...invoice,
      }),
    },
  });

const seatInvoicePaid = (id = "in_seat_1") =>
  paidEvent({
    id,
    billing_reason: "manual",
    metadata: seatInvoiceMetadata({
      subscriptionId: "sub_stripe_1",
      seats: 3,
      periodEnd: 4_100_000_000,
    }),
  });

describe("given the Stripe callback with the lifecycle announcer composed", () => {
  let announced: Mock<BillingLifecycleAnnouncerService["seatInvoicePaid"]>;
  let settle: Mock<SeatPurchaseService["settle"]>;
  let steps: string[];
  let store: MemoryBillingStore;

  const webhookWith = ({ seatPurchases = true }: { seatPurchases?: boolean } = {}) => {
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
      announcer: createApiFixture<BillingLifecycleAnnouncerService>({
        seatInvoicePaid: announced,
      }),
      ...(seatPurchases ? { seatPurchases: { settle } } : {}),
    });
  };

  beforeEach(() => {
    store = MemoryBillingStore.create();
    store.organizations.set("org_acme", {
      id: "org_acme",
      name: "ACME",
      stripeCustomerId: "cus_acme",
      pricingModel: "SEAT_EVENT",
      currency: "USD",
      selfHostedCustomer: false,
      teamIds: [],
      signupData: {},
    });
    steps = [];
    announced = vi.fn<BillingLifecycleAnnouncerService["seatInvoicePaid"]>(async () => {
      steps.push("announced");
    });
    settle = vi.fn<SeatPurchaseService["settle"]>(async () => {
      steps.push("settled");
      return { status: "paid" };
    });
  });

  describe("when a seat invoice billed outside the cycle is paid", () => {
    /** @scenario "A paid seat invoice raises the seat line with no tab and no waiting change" */
    it("settles the seats its metadata names, then announces it", async () => {
      expect(await webhookWith().handleEvent(seatInvoicePaid())).toEqual({ status: "ok" });

      expect(settle).toHaveBeenCalledWith({
        organizationId: "org_acme",
        payment: { kind: "invoice", invoiceId: "in_seat_1", seats: 3 },
      });
      expect(announced).toHaveBeenCalledWith({
        organizationId: "org_acme",
        invoiceId: "in_seat_1",
        seats: 3,
      });
      expect(steps).toEqual(["settled", "announced"]);
    });

    /** @scenario "A paid seat payment hands back the purpose its purchase kept on it" */
    it("hands the purpose the invoice kept back on the paid fact", async () => {
      const purpose = { for: "seat_request", request: "seatrequest_1", by: "user_ada" };
      const event = paidEvent({
        id: "in_seat_2",
        billing_reason: "manual",
        metadata: seatInvoiceMetadata({
          subscriptionId: "sub_stripe_1",
          seats: 3,
          periodEnd: 4_100_000_000,
          for: purpose,
        }),
      });

      expect(await webhookWith().handleEvent(event)).toEqual({ status: "ok" });

      expect(announced).toHaveBeenCalledWith({
        organizationId: "org_acme",
        invoiceId: "in_seat_2",
        seats: 3,
        purpose,
      });
    });

    /** @scenario "The paid invoice applies the change, then the return changes nothing" */
    it("still announces it where no subscription door settles seats", async () => {
      expect(await webhookWith({ seatPurchases: false }).handleEvent(seatInvoicePaid())).toEqual({
        status: "ok",
      });
      expect(announced).toHaveBeenCalledTimes(1);
    });
  });

  describe("when the seat line is busy with another change", () => {
    /** @scenario "A paid seat invoice whose seat line is busy is delivered again" */
    it("answers an error so Stripe delivers it again, and announces nothing yet", async () => {
      settle.mockResolvedValue({ status: "open" });

      expect(await webhookWith().handleEvent(seatInvoicePaid())).toMatchObject({
        status: "error",
        httpStatus: 500,
      });
      expect(announced).not.toHaveBeenCalled();
    });
  });

  describe("when billing refuses to settle it by name", () => {
    /** @scenario "A paid seat invoice raises the seat line with no tab and no waiting change" */
    it("still announces the fact, so organization settles what it can", async () => {
      settle.mockRejectedValue(new AmbiguousSubscriptionError(2));

      expect(await webhookWith().handleEvent(seatInvoicePaid())).toEqual({ status: "ok" });
      expect(announced).toHaveBeenCalledTimes(1);
    });
  });

  describe("when a mid-period change invoice from before seat invoices is paid", () => {
    it("announces it and leaves the seat line to Stripe", async () => {
      const event = paidEvent({ id: "in_held", billing_reason: "subscription_update" });

      expect(await webhookWith().handleEvent(event)).toEqual({ status: "ok" });
      expect(settle).not.toHaveBeenCalled();
      expect(announced).toHaveBeenCalledWith({ organizationId: "org_acme", invoiceId: "in_held" });
    });
  });

  it("settles and announces nothing for a paid one-off invoice that buys no seat", async () => {
    const event = paidEvent({ id: "in_other", billing_reason: "manual" });

    expect(await webhookWith().handleEvent(event)).toEqual({ status: "ok" });
    expect(settle).not.toHaveBeenCalled();
    expect(announced).not.toHaveBeenCalled();
  });
});
