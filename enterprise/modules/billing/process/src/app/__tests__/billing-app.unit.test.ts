import type { ContractTerms, LicensingApi } from "@langwatch/enterprise-licensing-contract";
import type { Command, EventingCommandSender } from "@langwatch/eventing";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { billingProcessModule } from "../../billing.module.ts";
import type { BillingSubscriptionNotifier } from "../../channels/billing-subscription-notifier.channel.ts";
import { MemoryBillingWebhookHostChannel } from "../../channels/memory/memory.billing-webhook-host.channel.ts";
import {
  MemoryBillingFixedEmailChannel,
  MemoryPaymentRecoveryEmailChannel,
} from "../../channels/memory/memory.billing.channels.ts";
import { MemoryConnectedInvoicingChannel } from "../../channels/memory/memory.connected-invoicing.channel.ts";
import { MemoryStripeCustomersChannel } from "../../channels/memory/memory.stripe-customers.channel.ts";
import { MemoryStripeInvoicesChannel } from "../../channels/memory/memory.stripe-invoices.channel.ts";
import { MemoryStripeMetersChannel } from "../../channels/memory/memory.stripe-meters.channel.ts";
import { MemoryStripePaymentsChannel } from "../../channels/memory/memory.stripe-payments.channel.ts";
import { MemoryStripePricesChannel } from "../../channels/memory/memory.stripe-prices.channel.ts";
import { MemoryStripeSubscriptionsChannel } from "../../channels/memory/memory.stripe-subscriptions.channel.ts";
import { MemoryStripeWebhooksChannel } from "../../channels/memory/memory.stripe-webhooks.channel.ts";
import type {
  RecordBillingAuditCommandData,
  RecordCreditsPurchasedCommandData,
} from "../../eventing/billing-lifecycle.events.ts";
import {
  ProcessStripeEventCommandHandler,
  type ProcessStripeEventCommandData,
} from "../../eventing/stripe-webhook.pipeline.ts";
import { MemoryBillingOrganizationRepository } from "../../repositories/memory/memory.billing-account-facts.repository.ts";
import { MemoryBillingRepositories } from "../../repositories/memory/memory.billing.repositories.ts";
import { MemoryBillingStore } from "../../repositories/memory/memory.billing.store.ts";
import { MemoryPaymentRecoveryRepository } from "../../repositories/memory/memory.payment-recovery.repository.ts";
import { MemorySeatEventSubscriptionRepository } from "../../repositories/memory/memory.seat-event-subscription.repository.ts";
import { MemoryBillingSubscriptionRepository } from "../../repositories/memory/memory.subscription.repository.ts";
import { creditCheckoutMetadataOf } from "../../rules/credit-checkout.rules.ts";
import { BillingLifecycleAnnouncerService } from "../../services/billing-lifecycle-announcer.service.ts";
import type { ResourceLimitAlertService } from "../../services/resource-limit-alert.service.ts";
import type { UsageReportingService } from "../../services/usage-reporting.service.ts";
import type { UsageWarningService } from "../../services/usage-warning.service.ts";
import { billingStripeWebhookRest } from "../../transport/billing-stripe-webhook.rest.ts";
import { type ConnectedBillingPeers, BillingModule } from "../billing.app.ts";

const ACME = "org-acme";
const STAFF = { id: "user-operator", email: "ops@langwatch.example" };
const VIEWER = { id: "user-viewer", email: "view@langwatch.example" };
const CUSTOMER_ADMIN = { id: "user-customer", email: "admin@acme.example" };

/** The license registry as billing reads it: terms agreed at a fixed commit. */
function licensedAt(commitUsdCents: number) {
  const asked: string[] = [];
  const terms: ContractTerms = {
    commitUsdCents,
    maximumUsdCents: commitUsdCents,
    overageEnabled: false,
    services: ["managed_models"],
    termEndsAt: "2027-10-01T00:00:00Z",
    termStartsAt: "2026-10-01T00:00:00Z",
  };
  const peers: ConnectedBillingPeers = {
    licensing: createApiFixture<ConnectedBillingPeers["licensing"]>({
      getContractTerms: async ({ organizationId }) => {
        asked.push(organizationId);
        return terms;
      },
      getConnectedSeats: async () => ({
        licensed: 10,
        reported: 8,
        lastSyncAt: "2026-11-02T00:00:00Z",
        managedVirtualKeyId: null,
      }),
      countFullSeatsInUse: async () => 0,
      findSeatChanges: async () => [
        {
          licenseRowId: "license-2",
          organizationId: ACME,
          previousSeats: 10,
          seats: 12,
          changedAt: "2026-11-01T00:00:00Z",
        },
      ],
    }),
    authorization: {
      can: async ({ principal, permission, scope }) =>
        principal.type === "user" &&
        scope.type === "platform" &&
        ((principal.id === STAFF.id &&
          (permission === "ops:manage" || permission === "ops:view")) ||
          (principal.id === VIEWER.id && permission === "ops:view")),
    },
  };
  return { asked, peers };
}

/** Billing's lifecycle pipeline with its senders captured; only the audit facts are kept. */
function lifecycleRecording() {
  const audited: RecordBillingAuditCommandData[] = [];
  const creditsPurchased: RecordCreditsPurchasedCommandData[] = [];
  const ignored = <Payload>(kept: Payload[] = []): EventingCommandSender<Payload> => ({
    send: async (payload) => {
      kept.push(payload);
    },
    sendBatch: async (payloads) => {
      kept.push(...payloads);
    },
    close: async () => {},
    waitUntilReady: async () => {},
  });
  const lifecycle = BillingLifecycleAnnouncerService.create({
    subscriptions: { findActive: async () => null },
    organizations: { findActiveMemberIds: async () => [] },
    resourceLimitAlerts: { notifyResourceLimitReached: async () => {} },
    planLimitAlerts: { notifyPlanLimitReached: async () => {} },
    billingOrganizations: { getOrganizationForBilling: async () => ({ outcome: "not_found" }) },
  });
  lifecycle.connect({
    recordSubscriptionChanged: ignored(),
    recordSubscriptionStarted: ignored(),
    recordCheckoutCompleted: ignored(),
    recordUsageBillingChanged: ignored(),
    recordAudit: ignored(audited),
    recordPlanLimitAlertSent: ignored(),
    recordCheckoutCurrencySelected: ignored(),
    recordPricingModelChanged: ignored(),
    recordSeatCheckoutPaid: ignored(),
    recordSeatCheckoutsAbandoned: ignored(),
    recordOverPlanChanged: ignored(),
    recordSeatInvoicePaid: ignored(),
    recordCreditsPurchased: ignored(creditsPurchased),
  });
  return { lifecycle, audited, creditsPurchased };
}

/** Billing's Stripe as memory twins; the SDK client refuses any call by name. */
function stripeTwins({ webhookSecret }: { webhookSecret: string | undefined }) {
  const channels = {
    webhooks: MemoryStripeWebhooksChannel.create({
      signingSecret: webhookSecret,
      secretKey: "sk_test_memory",
    }),
    customers: MemoryStripeCustomersChannel.create(),
    subscriptions: MemoryStripeSubscriptionsChannel.create(),
    invoices: MemoryStripeInvoicesChannel.create(),
    prices: MemoryStripePricesChannel.create(),
    meters: MemoryStripeMetersChannel.create(),
    payments: MemoryStripePaymentsChannel.create(),
    connectedInvoicing: MemoryConnectedInvoicingChannel.create(),
  };
  return { channels };
}

function billingApp({
  isSaas,
  withStripe,
  commitUsdCents = 100_00,
  webhookSecret,
  withSubscriptions = false,
  creditsReleased,
}: {
  isSaas: boolean;
  withStripe: boolean;
  commitUsdCents?: number;
  webhookSecret?: string;
  /** Composes the subscription door, as a deployment that sells plans does. */
  withSubscriptions?: boolean;
  /** The release flag's answer for prepaid credits; absent, nothing reads it. */
  creditsReleased?: boolean;
}) {
  const registry = licensedAt(commitUsdCents);
  // Acme is a connected self-hosted customer on organization's shared table (C2 B).
  const store = MemoryBillingStore.create();
  store.organizations.set(ACME, {
    id: ACME,
    name: "Acme",
    stripeCustomerId: null,
    pricingModel: null,
    currency: null,
    selfHostedCustomer: true,
    teamIds: [],
    signupData: {},
  });
  const repositories = {
    ...MemoryBillingRepositories.create(),
    organizations: MemoryBillingOrganizationRepository.create(store),
    subscriptions: MemoryBillingSubscriptionRepository.create(store),
    paymentRecovery: MemoryPaymentRecoveryRepository.create(store),
    seatEventSubscriptions: MemorySeatEventSubscriptionRepository.create(store),
  };
  const stripe = withStripe ? stripeTwins({ webhookSecret }) : void 0;
  const { lifecycle, audited, creditsPurchased } = lifecycleRecording();
  const app = BillingModule.assemble({
    lifecycle,
    usageWarnings: createApiFixture<UsageWarningService>({}),
    resourceLimitAlerts: createApiFixture<ResourceLimitAlertService>({}),
    repositories,
    config: {
      bankDetails: undefined,
      licensePaymentLinkId: undefined,
      isSaas,
      nodeEnvironment: "test",
    },
    peers: registry.peers,
    stripe,
    usageReporting: () => createApiFixture<UsageReportingService>({}, "usage meter"),
    ...(withSubscriptions
      ? {
          subscription: {
            notifier: createApiFixture<BillingSubscriptionNotifier>({}),
            facts: lifecycle,
            fixedMail: {
              emails: MemoryBillingFixedEmailChannel.create(),
              publicBaseUrl: "https://app.langwatch.example",
            },
          },
        }
      : {}),
    ...(creditsReleased === undefined
      ? {}
      : {
          credits: {
            publicBaseUrl: "https://app.langwatch.example",
            released: async () => creditsReleased,
          },
        }),
    webhook: {
      host: MemoryBillingWebhookHostChannel.create(),
      licenses: createApiFixture<LicensingApi>({}),
      recovery: {
        emails: MemoryPaymentRecoveryEmailChannel.create(),
        publicBaseUrl: "https://app.langwatch.example",
      },
    },
  });
  // The worker's queue, run inline: each queued event goes through the pipeline's command.
  const queued: string[] = [];
  const processing = ProcessStripeEventCommandHandler.create({
    process: (event) => app.processStripeEvent({ event }),
  });
  app.connectStripeEventHandOff(
    createApiFixture<EventingCommandSender<ProcessStripeEventCommandData>>({
      send: async (data) => {
        queued.push(data.stripeEventId);
        await processing.handle(createApiFixture<Command<ProcessStripeEventCommandData>>({ data }));
      },
    }),
  );
  return {
    app,
    asked: registry.asked,
    audited,
    creditsPurchased,
    repositories,
    stripe,
    store,
    queued,
  };
}

const renewal = (commitUsdCents: number) => ({
  organizationId: ACME,
  termStartsAt: "2027-10-01T00:00:00Z",
  termEndsAt: "2028-10-01T00:00:00Z",
  seats: 10,
  seatRateCents: 50_00,
  seatCurrency: "USD" as const,
  commitUsdCents,
});

describe("the installed billing application", () => {
  describe("given a deployment that is not LangWatch Cloud and has no payment provider", () => {
    /** @scenario "Onboarding is refused outside LangWatch Cloud" */
    it("refuses connected billing by its handled code", async () => {
      const { app } = billingApp({ isSaas: false, withStripe: false });

      await expect(app.renewConnectedTerm(renewal(100_00), STAFF)).rejects.toMatchObject({
        code: "connected_billing_unavailable",
      });
    });

    /** @scenario "The connected-billing overview is refused outside LangWatch Cloud" */
    it("refuses the overview by the same handled code, reading and auditing nothing", async () => {
      const { app, asked, audited } = billingApp({ isSaas: false, withStripe: false });

      await expect(
        app.getConnectedBillingOverview({ organizationId: ACME }, STAFF),
      ).rejects.toMatchObject({ code: "connected_billing_unavailable" });
      expect(asked).toEqual([]);
      expect(audited).toEqual([]);
    });

    /** @scenario "Seat billing off Cloud refuses the purchase by name" */
    it("refuses a seat bought with a role change by its handled code", async () => {
      const { app } = billingApp({ isSaas: false, withStripe: false });

      await expect(
        app.addFullSeat({
          organizationId: ACME,
          baseUrl: "https://app.example",
          successPath: "/back",
          customerEmail: null,
        }),
      ).rejects.toMatchObject({ code: "seat_billing_unavailable" });
    });

    it("runs no billing tick and no seat invoicing pass at all", async () => {
      const { app, repositories } = billingApp({ isSaas: false, withStripe: false });

      await expect(app.runConnectedBillingTick()).resolves.toBeUndefined();
      await expect(app.invoicePendingSeatChanges()).resolves.toBeUndefined();
      await expect(
        repositories.connectedBilling.findSeatChangesByLicenseRows(["license-2"]),
      ).resolves.toEqual([]);
    });
  });

  describe("given LangWatch Cloud with no payment provider key", () => {
    it("fails as a deployment fault rather than a refusal the customer can act on", async () => {
      const { app } = billingApp({ isSaas: true, withStripe: false });

      const failure = await app
        .renewConnectedTerm(renewal(100_00), STAFF)
        .catch((error: unknown) => error);

      expect(failure).toBeInstanceOf(Error);
      expect(failure).not.toHaveProperty("code");
    });
  });

  describe("given LangWatch Cloud with a payment provider", () => {
    it("checks a renewal's commit against the terms the license registry holds", async () => {
      const { app, asked } = billingApp({
        isSaas: true,
        withStripe: true,
        commitUsdCents: 100_00,
      });

      await expect(app.renewConnectedTerm(renewal(250_00), STAFF)).rejects.toMatchObject({
        code: "connected_billing_commit_mismatch",
      });
      expect(asked).toEqual([ACME]);
    });

    /** @scenario "A deployment that bills composes the real subscription services" */
    it("answers renewals, seat changes and a signed delivery from the composed services", async () => {
      const { app, stripe, queued } = billingApp({
        isSaas: true,
        withStripe: true,
        webhookSecret: "whsec_fixture",
        commitUsdCents: 100_00,
      });
      const payload = JSON.stringify({
        id: "evt_2",
        object: "event",
        livemode: false,
        created: 1,
        type: "account.application.deauthorized",
        data: { object: { id: "ca_1", object: "application" } },
      });
      const signature = MemoryStripeWebhooksChannel.sign({
        payload,
        secret: "whsec_fixture",
      });

      await expect(app.renewConnectedTerm(renewal(250_00), STAFF)).rejects.toMatchObject({
        code: "connected_billing_commit_mismatch",
      });
      await expect(app.invoicePendingSeatChanges()).resolves.toBeUndefined();
      await expect(
        app.receiveStripeWebhook({ rawBody: new TextEncoder().encode(payload), signature }),
      ).resolves.toEqual({ received: true });
      expect(queued).toEqual(["evt_2"]);
      expect(stripe?.channels.connectedInvoicing.raised).toEqual([]);
    });

    /** @scenario "The Billing section shows a seat change until billing decides it" */
    it("shows a recorded seat change as awaiting, then as not onboarded once a pass decided it", async () => {
      const { app } = billingApp({ isSaas: true, withStripe: true });
      const seatChangeState = async () =>
        (await app.getConnectedBillingOverview({ organizationId: ACME }, STAFF)).seatChanges.map(
          (change) => change.state,
        );

      await expect(seatChangeState()).resolves.toEqual(["awaiting"]);
      await app.invoicePendingSeatChanges();
      await expect(seatChangeState()).resolves.toEqual(["not_onboarded"]);
    });
  });

  describe("given the admin console", () => {
    it("shows a staff member a customer never onboarded, with the license's terms and seats", async () => {
      const { app } = billingApp({ isSaas: true, withStripe: true });

      const overview = await app.getConnectedBillingOverview({ organizationId: ACME }, STAFF);

      expect(overview).toEqual({
        account: null,
        grants: [],
        invoices: [],
        spend: { spendAvailable: false, limitUsdCents: 100_00, spentUsdCents: null },
        terms: { commitUsdCents: 100_00, maximumUsdCents: 100_00, overageEnabled: false },
        seats: { licensed: 10, reported: 8, lastSyncAt: "2026-11-02T00:00:00Z" },
        seatChanges: [
          {
            licenseId: "license-2",
            changedAt: "2026-11-01T00:00:00Z",
            addedSeats: 2,
            amountCents: 0,
            currency: null,
            state: "awaiting",
            stripeInvoiceId: null,
          },
        ],
      });
    });

    /** @scenario A platform operator's billing command records an audit fact for audit-log */
    it("records who read a customer's billing, as main's admin console did", async () => {
      const { app, audited } = billingApp({ isSaas: true, withStripe: true });

      await app.getConnectedBillingOverview({ organizationId: ACME }, STAFF);

      expect(audited).toEqual([
        {
          tenantId: ACME,
          occurredAt: expect.any(Number),
          idempotencyKey: expect.stringMatching(/^audit_/),
          userId: STAFF.id,
          action: "connectedBilling.get",
          args: { organizationId: ACME },
          targetKind: "organization",
          targetId: ACME,
        },
      ]);
    });
  });

  describe("given the daily tick on LangWatch Cloud", () => {
    it("reads the pending renewals of every connected customer and leaves one with none alone", async () => {
      const { app, repositories } = billingApp({ isSaas: true, withStripe: true });
      await repositories.connectedBilling.createAccount({
        organizationId: ACME,
        stripeCustomerId: "cus_acme",
        usageSubscriptionId: null,
        usageSubscriptionItemId: null,
        termStartsAt: Temporal.Instant.from("2026-10-01T00:00:00Z"),
        termEndsAt: Temporal.Instant.from("2027-10-01T00:00:00Z"),
        commitUsdCents: 100_00,
        seatCurrency: "USD",
        seatRateCents: 50_00,
        seats: 10,
        bankTransferType: null,
        bankTransferCountry: null,
        billingEmail: "finance@acme.example",
        pendingRenewal: null,
      });

      await expect(app.runConnectedBillingTick()).resolves.toBeUndefined();
      await expect(repositories.connectedBilling.findAccount(ACME)).resolves.toMatchObject({
        pendingRenewal: null,
      });
    });
  });
});

describe("the subscription plan billing answers entitlement", () => {
  /** @scenario "Billing answers a Cloud organization's active subscription plan" */
  it("answers the active subscription's plan, lifting limits for an impersonating operator", async () => {
    const { app, repositories } = billingApp({ isSaas: true, withStripe: false });
    const pending = await repositories.subscriptions.createPending({
      organizationId: ACME,
      plan: "LAUNCH",
    });
    await repositories.subscriptions.updateStatus({ id: pending.id, status: "ACTIVE" });

    await expect(
      app.getActiveSubscriptionPlan({
        organizationId: ACME,
        user: { ...CUSTOMER_ADMIN, impersonator: { id: STAFF.id, email: STAFF.email } },
      }),
    ).resolves.toMatchObject({ type: "LAUNCH", free: false, overrideAddingLimitations: true });
    await expect(
      app.getActiveSubscriptionPlan({
        organizationId: ACME,
        user: { ...CUSTOMER_ADMIN, impersonator: { id: VIEWER.id, email: VIEWER.email } },
      }),
    ).resolves.toMatchObject({ overrideAddingLimitations: true });
    await expect(
      app.getActiveSubscriptionPlan({ organizationId: ACME, user: CUSTOMER_ADMIN }),
    ).resolves.toMatchObject({ type: "LAUNCH", overrideAddingLimitations: false });
  });
});

describe("the Stripe callback BillingModule answers", () => {
  const payload = JSON.stringify({
    id: "evt_1",
    object: "event",
    livemode: false,
    created: 1,
    type: "account.application.deauthorized",
    data: { object: { id: "ca_1", object: "application" } },
  });
  const rawBody = new TextEncoder().encode(payload);

  describe("given a hosted deployment with Stripe and its signing secret", () => {
    /** @scenario "A signed delivery is acknowledged" */
    it("acknowledges a delivery signed with that secret", async () => {
      const { app } = billingApp({
        isSaas: true,
        withStripe: true,
        webhookSecret: "whsec_fixture",
      });
      const signature = MemoryStripeWebhooksChannel.sign({
        payload,
        secret: "whsec_fixture",
      });

      await expect(app.receiveStripeWebhook({ rawBody, signature })).resolves.toEqual({
        received: true,
      });
    });

    it("refuses a delivery signed with another secret", async () => {
      const { app } = billingApp({
        isSaas: true,
        withStripe: true,
        webhookSecret: "whsec_fixture",
      });
      const signature = MemoryStripeWebhooksChannel.sign({
        payload,
        secret: "whsec_other",
      });

      await expect(app.receiveStripeWebhook({ rawBody, signature })).rejects.toMatchObject({
        status: 400,
      });
    });
  });

  describe("given the module's declaration and a deployment that bills or does not", () => {
    /** @scenario "The Stripe webhook route is declared on a deployment that bills" */
    it("declares the callback in the module whichever deployment composes it", async () => {
      const billing = billingApp({
        isSaas: true,
        withStripe: true,
        webhookSecret: "whsec_fixture",
      });
      const notBilling = billingApp({ isSaas: false, withStripe: false });
      const signature = MemoryStripeWebhooksChannel.sign({
        payload,
        secret: "whsec_fixture",
      });

      expect(billingProcessModule.transports).toContain(billingStripeWebhookRest);
      await expect(billing.app.receiveStripeWebhook({ rawBody, signature })).resolves.toEqual({
        received: true,
      });
      await expect(
        notBilling.app.receiveStripeWebhook({ rawBody, signature }),
      ).rejects.toMatchObject({ status: 404 });
    });
  });

  describe("given a deployment with no Stripe key", () => {
    it("answers 404, as main did off SaaS", async () => {
      const { app } = billingApp({ isSaas: true, withStripe: false });

      await expect(
        app.receiveStripeWebhook({ rawBody, signature: "t=1,v1=abc" }),
      ).rejects.toMatchObject({ status: 404 });
    });
  });
});

describe("the currency BillingModule detects", () => {
  describe("given LangWatch Cloud", () => {
    /** @scenario "LangWatch Cloud detects the currency a reader's prices are shown in" */
    it("answers from the request, falling back when nothing names a country", () => {
      const { app } = billingApp({ isSaas: true, withStripe: false });

      expect(app.detectCurrency({ headers: {} })).toEqual({ currency: "EUR", country: null });
    });
  });

  describe("given a self-hosted deployment", () => {
    /** @scenario "A self-hosted deployment serves no currency detection" */
    it("serves no detection, as main mounted none", () => {
      const { app } = billingApp({ isSaas: false, withStripe: false });

      expect(() => app.detectCurrency({ headers: {} })).toThrow(
        expect.objectContaining({ code: "not_found", httpStatus: 404 }),
      );
    });
  });
});

describe("the subscription door BillingModule serves", () => {
  describe("given a deployment that composed no subscription door", () => {
    it("answers not found, as main mounted no subscription router there", async () => {
      const { app } = billingApp({ isSaas: false, withStripe: false });

      await expect(app.listInvoices({ organizationId: ACME })).rejects.toMatchObject({
        code: "not_found",
        httpStatus: 404,
      });
    });

    it("says a blocked seat purchase was not kept", async () => {
      const { app } = billingApp({ isSaas: false, withStripe: false });

      await expect(
        app.recordBlockedSeatPurchase({ organizationId: ACME, seats: 1, userId: "user_admin" }),
      ).resolves.toEqual({ recorded: false });
    });
  });

  describe("given a deployment that sells plans", () => {
    it("says a blocked seat purchase was kept", async () => {
      const { app } = billingApp({ isSaas: true, withStripe: true, withSubscriptions: true });

      await expect(
        app.recordBlockedSeatPurchase({ organizationId: ACME, seats: 1, userId: "user_admin" }),
      ).resolves.toEqual({ recorded: true });
    });
  });
});

describe("the seat price BillingModule quotes", () => {
  describe("given a Cloud organization with five seats and an unpaid renewal", () => {
    async function unpaidGrowth() {
      const world = billingApp({ isSaas: true, withStripe: true, withSubscriptions: true });
      const { subscriptions, paymentRecovery } = world.repositories;
      const row = await subscriptions.createPending({
        organizationId: ACME,
        plan: "GROWTH_SEAT_EUR_MONTHLY",
      });
      await subscriptions.updateStatus({ id: row.id, status: "ACTIVE" });
      await subscriptions.updateQuantities({
        id: row.id,
        maxMembers: 5,
        maxMessagesPerMonth: null,
      });
      await paymentRecovery.open({
        subscriptionId: row.id,
        invoiceId: "in_renewal",
        startedAt: Temporal.Instant.from("2026-11-01T00:00:00Z"),
      });
      return world;
    }

    /** @scenario "While a payment is unpaid, pricing more seats names the failed payment" */
    it("refuses the price of more seats by the hold, and asks the provider for fewer", async () => {
      const { app, stripe } = await unpaidGrowth();

      await expect(
        app.previewProration({ organizationId: ACME, newTotalSeats: 6 }),
      ).rejects.toMatchObject({ code: "seats_held_for_payment" });
      expect(stripe?.channels.subscriptions.reads ?? []).toEqual([]);

      const fewer = await app
        .previewProration({ organizationId: ACME, newTotalSeats: 4 })
        .catch((error: unknown) => error);
      expect(fewer).not.toMatchObject({ code: "seats_held_for_payment" });
    });

    /** @scenario "While a payment is unpaid, buying more seats is refused before the card is charged" */
    it("refuses saving more seats from the drawer, and lets fewer through", async () => {
      const { app } = await unpaidGrowth();
      const save = (totalMembers: number) =>
        app
          .updateSubscriptionItems({
            organizationId: ACME,
            plan: "GROWTH_SEAT_EUR_MONTHLY",
            upgradeMembers: true,
            upgradeTraces: false,
            totalMembers,
            totalTraces: 0,
          })
          .catch((error: unknown) => error);

      expect(await save(6)).toMatchObject({ code: "seats_held_for_payment" });
      expect(await save(4)).not.toMatchObject({ code: "seats_held_for_payment" });
    });
  });
});

describe("a seat change refused for two live subscriptions", () => {
  describe("given a seat-billed organization with two live subscriptions of 5 seats", () => {
    async function twoLive() {
      const world = billingApp({ isSaas: true, withStripe: true, withSubscriptions: true });
      const { subscriptions } = world.repositories;
      const acme = world.store.organizations.get(ACME);
      if (acme) world.store.organizations.set(ACME, { ...acme, pricingModel: "SEAT_EVENT" });
      const row = await subscriptions.createPending({
        organizationId: ACME,
        plan: "GROWTH_SEAT_EUR_MONTHLY",
      });
      await subscriptions.updateStatus({ id: row.id, status: "ACTIVE" });
      await subscriptions.updateQuantities({
        id: row.id,
        maxMembers: 5,
        maxMessagesPerMonth: null,
      });
      await subscriptions.linkStripeId({ id: row.id, stripeSubscriptionId: "sub_live_1" });
      const live = await subscriptions.findByStripeId("sub_live_1");
      // A pair from before the one-live-plan index: the migration leaves the older one outside it.
      if (live) {
        world.store.subscriptions.push({
          ...live,
          id: "sub_db_older",
          stripeSubscriptionId: "sub_live_2",
        });
      }
      const save = (change: { upgradeMembers: boolean; totalMembers: number }) =>
        world.app
          .updateSubscriptionItems({
            organizationId: ACME,
            plan: "GROWTH_SEAT_EUR_MONTHLY",
            upgradeTraces: !change.upgradeMembers,
            totalTraces: 0,
            requestedBy: { userId: "user_admin" },
            ...change,
          })
          .catch((error: unknown) => error);
      return { ...world, save };
    }

    /** @scenario "A refused seat change that buys no seat is not kept" */
    it("keeps the seats added, and nothing for fewer seats or the same seats", async () => {
      const { repositories, save } = await twoLive();

      expect(await save({ upgradeMembers: true, totalMembers: 4 })).toMatchObject({
        code: "subscription_ambiguous",
      });
      expect(await save({ upgradeMembers: true, totalMembers: 5 })).toMatchObject({
        code: "subscription_ambiguous",
      });
      expect(await repositories.blockedSeatChanges.findWaiting()).toEqual([]);

      await save({ upgradeMembers: true, totalMembers: 7 });
      expect(await repositories.blockedSeatChanges.findWaiting()).toEqual([
        expect.objectContaining({
          userId: "user_admin",
          seats: 2,
          attempt: { kind: "seat_purchase", seats: 2 },
        }),
      ]);
    });
  });
});

describe("given a deployment off LangWatch Cloud whose organization holds a live linked plan", () => {
  describe("when another module asks to activate a second linked plan for it", () => {
    /** @scenario "Billing refuses another module's write that would start a second live plan" */
    it("refuses with subscription_already_active naming the live plan, as the index does", async () => {
      const { app, repositories } = billingApp({ isSaas: false, withStripe: false });
      const live = await repositories.subscriptions.createPending({
        organizationId: ACME,
        plan: "GROWTH_SEAT_EUR_MONTHLY",
      });
      await repositories.subscriptions.linkStripeId({ id: live.id, stripeSubscriptionId: "s_1" });
      await repositories.subscriptions.updateStatus({ id: live.id, status: "ACTIVE" });

      await expect(
        app.assertSubscriptionWriteAllowed({
          writes: [
            {
              organizationId: ACME,
              status: "ACTIVE",
              plan: "ENTERPRISE",
              stripeSubscriptionId: "s_2",
            },
          ],
        }),
      ).rejects.toMatchObject({
        code: "subscription_already_active",
        meta: { organizationId: ACME, liveSubscriptionIds: [live.id] },
      });
      await expect(
        app.assertSubscriptionWriteAllowed({ writes: [{ id: live.id, status: "ACTIVE" }] }),
      ).resolves.toBeUndefined();
    });
  });
});

describe("given prepaid credits on LangWatch Cloud", () => {
  const buy = { organizationId: ACME, amountUsd: 25, customerEmail: "ana@acme.test" };

  it("opens the one-off checkout once the release flag is on", async () => {
    const { app, stripe } = billingApp({
      isSaas: true,
      withStripe: true,
      withSubscriptions: true,
      creditsReleased: true,
    });

    const { url } = await app.buyCredits(buy);

    const [session] = stripe?.channels.payments.checkoutSessions ?? [];
    expect(url).toBe(session?.url);
    expect(session?.request.successUrl).toBe(
      "https://app.langwatch.example/settings/subscription?credits=paid&session_id={CHECKOUT_SESSION_ID}",
    );
  });

  it("refuses with credits_unavailable while the release flag is off", async () => {
    const { app, stripe } = billingApp({
      isSaas: true,
      withStripe: true,
      withSubscriptions: true,
      creditsReleased: false,
    });

    await expect(app.buyCredits(buy)).rejects.toMatchObject({
      code: "credits_unavailable",
      meta: { reason: "not_released" },
    });
    expect(stripe?.channels.payments.checkoutSessions).toEqual([]);
  });

  it("refuses with credits_unavailable when nothing composed the release flag", async () => {
    const { app } = billingApp({ isSaas: true, withStripe: true, withSubscriptions: true });

    await expect(app.buyCredits(buy)).rejects.toMatchObject({ code: "credits_unavailable" });
  });

  it("refuses with credits_unavailable off LangWatch Cloud", async () => {
    const { app } = billingApp({ isSaas: false, withStripe: true, creditsReleased: true });

    await expect(app.buyCredits(buy)).rejects.toMatchObject({
      code: "credits_unavailable",
      meta: { reason: "not_cloud" },
    });
  });

  it("records the paid checkout its Stripe callback delivers, and its fact", async () => {
    const { app, repositories, creditsPurchased } = billingApp({
      isSaas: true,
      withStripe: true,
      webhookSecret: "whsec_fixture",
    });
    const payload = JSON.stringify({
      id: "evt_credits",
      object: "event",
      livemode: false,
      created: 1,
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_credits",
          object: "checkout.session",
          mode: "payment",
          payment_status: "paid",
          currency: "usd",
          amount_subtotal: 2500,
          payment_intent: "pi_credits",
          invoice: "in_credits",
          metadata: creditCheckoutMetadataOf({
            organizationId: ACME,
            amountUsdCents: 2500,
            chargedAmountMinor: 2500,
            chargedCurrency: "USD",
            returnTo: "billing",
          }),
        },
      },
    });
    const signature = MemoryStripeWebhooksChannel.sign({ payload, secret: "whsec_fixture" });

    await expect(
      app.receiveStripeWebhook({ rawBody: new TextEncoder().encode(payload), signature }),
    ).resolves.toEqual({ received: true });

    expect(
      await repositories.creditPurchases.findByOrganization({ organizationId: ACME }),
    ).toMatchObject([{ amountUsdCents: 2500, stripeCheckoutSessionId: "cs_credits" }]);
    expect(creditsPurchased).toMatchObject([
      { organizationId: ACME, amountUsdCents: 2500, chargedCurrency: "USD" },
    ]);
  });
});
