/**
 * @vitest-environment node
 * @see specs/billing/seat-subscription-retention-policy.feature
 * An organization pays for Growth at paymentsim. Stripe's signed messages run through billing's
 * webhook, the real queues and data-retention's subscriber into the saved retention.
 */
import { DataRetentionApi, retentionCategories } from "@langwatch/data-retention-contract";
import { BillingApi, type HandleEventResult } from "@langwatch/enterprise-billing-contract";
import { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { generate } from "@langwatch/ksuid";
import { moduleApi } from "@langwatch/module";
import { OrganizationApi } from "@langwatch/organization-contract";
import { PrismaDriverAdapterService } from "@langwatch/prisma-client";
import { PrismaClient } from "@langwatch/prisma-client/generated";
import { ProjectApi } from "@langwatch/project-contract";
import { UserApi } from "@langwatch/user-contract";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  bootIsolatedLiveWorker,
  ISOLATED_BOOT_TIMEOUT_MS,
  liveStoresConfigured,
  type IsolatedLiveWorker,
} from "./worker-live.fixture.ts";
import {
  goPresent,
  LivePaymentsim,
  type StripeDelivery,
  type StripeEvent,
} from "./worker-paymentsim.fixture.ts";

/** Its own Redis database keeps this worker's jobs from every other test process. */
const REDIS_DB_INDEX = "8";
const POLL = { timeout: 60_000, interval: 250 };
const TEST_TIMEOUT_MS = 240_000;
const LAUNCH_PRICE = "price_1R9LHnIMsTw08cudoc9eO4L8";
const GROWTH = 91;

/** Billing's Stripe callback, which its REST door calls and its contract does not offer peers. */
const BillingStripeCallback = moduleApi<{
  receiveStripeWebhook(input: StripeDelivery): Promise<{ received: true }>;
  processStripeEvent(input: { event: StripeEvent }): Promise<HandleEventResult>;
}>()("billing");

type CheckoutInput = Parameters<BillingApi["createSeatCheckout"]>[0];
type CheckoutChoice = Pick<CheckoutInput, "currency" | "billingInterval" | "retentionDays">;

const everyCategory = (days: number) =>
  Object.fromEntries(retentionCategories.map((category) => [category, days]));

describe.skipIf(!liveStoresConfigured || !goPresent)(
  "given organizations on Free and the worker on paymentsim",
  () => {
    let worker: IsolatedLiveWorker;
    let paymentsim: LivePaymentsim;
    let prisma: PrismaClient;

    const billing = () => worker.application.service(BillingApi);

    /** A Free organization with one project. */
    async function organizationOnFree(): Promise<string> {
      const name = `ACME ${generate("test").toString()}`;
      const email = `${generate("test").toString()}@acme.test`;
      const user = await worker.application.service(UserApi).create({ name: "Ana", email });
      const { organization, team } = await worker.application
        .service(OrganizationApi)
        .createAndAssign({ orgName: name }, { id: user.id });
      await worker.application.service(ProjectApi).create(
        {
          organizationId: organization.id,
          teamId: team.id,
          name: "ACME project",
          language: "python",
          framework: "openai",
        },
        { id: user.id },
      );
      return organization.id;
    }

    async function openCheckout(organizationId: string, choice: CheckoutChoice = {}) {
      const { url, subscriptionId } = await billing().createSeatCheckout({
        organizationId,
        baseUrl: "http://langwatch.test",
        membersToAdd: 2,
        customerEmail: "ana@acme.test",
        currency: "EUR",
        billingInterval: "monthly",
        ...choice,
      });
      if (!url) throw new Error("the checkout has no link");
      return { url, subscriptionId };
    }

    const planOf = (subscriptionId: string) =>
      prisma.subscription.findUniqueOrThrow({
        where: { id: subscriptionId },
        select: { plan: true, status: true, stripeSubscriptionId: true },
      });

    /** The organization's saved rules, category to days; empty where it has none. */
    async function savedRetention(organizationId: string): Promise<Record<string, number>> {
      const rows = await prisma.retentionPolicy.findMany({ where: { organizationId } });
      return Object.fromEntries(rows.map((row) => [row.category, row.retentionDays]));
    }

    /** The saved rules once every category has one, which the activation leaves behind. */
    async function savedAfterPaying(organizationId: string): Promise<Record<string, number>> {
      await vi.waitFor(async () => {
        const saved = await savedRetention(organizationId);
        expect(Object.keys(saved)).toHaveLength(retentionCategories.length);
      }, POLL);
      return savedRetention(organizationId);
    }

    async function payForGrowth(organizationId: string, choice: CheckoutChoice = {}) {
      const checkout = await openCheckout(organizationId, choice);
      await paymentsim.pay(checkout);
      return checkout.subscriptionId;
    }

    /** The Stripe customer and subscription of an organization whose Growth plan is active. */
    async function atStripe({
      organizationId,
      subscriptionId,
    }: {
      organizationId: string;
      subscriptionId: string;
    }) {
      const { stripeCustomerId } = await prisma.organization.findUniqueOrThrow({
        where: { id: organizationId },
        select: { stripeCustomerId: true },
      });
      const { stripeSubscriptionId } = await planOf(subscriptionId);
      if (!stripeCustomerId || !stripeSubscriptionId) throw new Error("the plan is not at Stripe");
      return { customerId: stripeCustomerId, stripeSubscriptionId };
    }

    beforeAll(async () => {
      paymentsim = await LivePaymentsim.start();
      worker = await bootIsolatedLiveWorker({
        redisDbIndex: REDIS_DB_INDEX,
        environment: paymentsim.environment,
      });
      paymentsim.deliverTo((delivery) =>
        worker.application.service(BillingStripeCallback).receiveStripeWebhook(delivery),
      );
      prisma = new PrismaClient({
        adapter: PrismaDriverAdapterService.create().create(worker.databaseUrl).adapter,
      });
    }, ISOLATED_BOOT_TIMEOUT_MS);

    afterAll(async () => {
      await prisma?.$disconnect();
      await worker?.close();
      await paymentsim?.close();
    });

    describe("when the payment carries no retention pick", () => {
      /** @scenario "Paying for Growth without a retention pick keeps data for 91 days" */
      it.each([
        ["GROWTH_SEAT_EUR_MONTHLY", "EUR", "monthly"],
        ["GROWTH_SEAT_EUR_ANNUAL", "EUR", "annual"],
        ["GROWTH_SEAT_USD_MONTHLY", "USD", "monthly"],
        ["GROWTH_SEAT_USD_ANNUAL", "USD", "annual"],
      ] as const)(
        "saves 91 days for every category on %s",
        async (plan, currency, billingInterval) => {
          const organizationId = await organizationOnFree();

          const subscriptionId = await payForGrowth(organizationId, { currency, billingInterval });

          expect(await savedAfterPaying(organizationId)).toEqual(everyCategory(GROWTH));
          expect(await planOf(subscriptionId)).toMatchObject({ plan, status: "ACTIVE" });
        },
        TEST_TIMEOUT_MS,
      );
    });

    describe("when the payment carries a retention Growth does not offer", () => {
      /** @scenario "Paying for Growth with a retention Growth does not offer keeps data for 91 days" */
      it(
        "saves 91 days for every category",
        async () => {
          const organizationId = await organizationOnFree();

          await payForGrowth(organizationId, { retentionDays: 40 });

          expect(await savedAfterPaying(organizationId)).toEqual(everyCategory(GROWTH));
        },
        TEST_TIMEOUT_MS,
      );
    });

    describe("when a first checkout is left unpaid and a second one is paid", () => {
      /** @scenario "A Growth checkout paid after an abandoned one keeps data for 91 days" */
      it(
        "saves 91 days for every category",
        async () => {
          const organizationId = await organizationOnFree();
          const abandoned = await openCheckout(organizationId);

          const paid = await payForGrowth(organizationId);

          expect(await savedAfterPaying(organizationId)).toEqual(everyCategory(GROWTH));
          expect((await planOf(abandoned.subscriptionId)).status).toBe("CANCELLED");
          expect((await planOf(paid)).status).toBe("ACTIVE");
        },
        TEST_TIMEOUT_MS,
      );
    });

    describe("when the organization set its own retention before paying", () => {
      /** @scenario "A retention set before paying for Growth is kept" */
      it(
        "keeps its 63 days and fills the categories that had no rule",
        async () => {
          const organizationId = await organizationOnFree();
          await worker.application.service(DataRetentionApi).setForScope({
            organizationId,
            scope: { scopeType: "ORGANIZATION", scopeId: organizationId },
            category: "traces",
            retentionDays: 63,
          });

          await payForGrowth(organizationId);

          expect(await savedAfterPaying(organizationId)).toEqual({
            ...everyCategory(GROWTH),
            traces: 63,
          });
        },
        TEST_TIMEOUT_MS,
      );
    });

    describe("when rewrites of stored retention are held", () => {
      /** @scenario "A held rewrite of stored data never delays the new retention" */
      it(
        "activates the plan and saves 91 days while the stored rows wait",
        async () => {
          const held = await worker.application
            .service(FeatureFlagApi)
            .resolveEnabledState("ops_stored_retention_rewrites_held", { kind: "system" });
          expect(held).toBe("on");
          const organizationId = await organizationOnFree();

          const subscriptionId = await payForGrowth(organizationId);

          expect(await savedAfterPaying(organizationId)).toEqual(everyCategory(GROWTH));
          expect((await planOf(subscriptionId)).status).toBe("ACTIVE");
          const statuses = await prisma.retentionApplyStatus.findMany({
            where: { organizationId },
          });
          expect(statuses.filter((row) => row.appliedAt !== null || row.raisedAt !== null)).toEqual(
            [],
          );
        },
        TEST_TIMEOUT_MS,
      );
    });

    describe("when an organization pays for a plan that is not Growth", () => {
      /** @scenario "Paying for another plan sets no retention" */
      it(
        "activates the plan and saves no rule",
        async () => {
          const organizationId = await organizationOnFree();
          const customer = await paymentsim.stripe("/customers", { name: "ACME Launch" });
          await prisma.organization.update({
            where: { id: organizationId },
            data: { stripeCustomerId: customer.id },
          });
          const pending = await prisma.subscription.create({
            data: { organizationId, plan: "LAUNCH", status: "PENDING" },
          });
          const session = await paymentsim.stripe("/checkout/sessions", {
            mode: "subscription",
            customer: customer.id,
            success_url: "http://langwatch.test/settings/subscription",
            client_reference_id: `subscription_setup_${pending.id}`,
            "line_items[0][price]": LAUNCH_PRICE,
            "line_items[0][quantity]": "1",
          });
          await paymentsim.pay({ url: String(session.url) });
          await vi.waitFor(
            async () => expect((await planOf(pending.id)).status).toBe("ACTIVE"),
            POLL,
          );

          // A Growth payment made after it has its rules once the queues have moved past Launch.
          const later = await organizationOnFree();
          await payForGrowth(later);
          expect(await savedAfterPaying(later)).toEqual(everyCategory(GROWTH));

          expect(await savedRetention(organizationId)).toEqual({});
        },
        TEST_TIMEOUT_MS,
      );
    });

    describe("when existing Growth organizations change seats, renew and hear every message again", () => {
      /** @scenario "An existing Growth organization keeps its retention on later billing messages" */
      it(
        "leaves 49 days at 49 and a missing rule missing",
        async () => {
          const at49 = await organizationOnFree();
          const withoutRule = await organizationOnFree();
          const customers: string[] = [];
          for (const organizationId of [at49, withoutRule]) {
            const subscriptionId = await payForGrowth(organizationId);
            expect(await savedAfterPaying(organizationId)).toEqual(everyCategory(GROWTH));
            const { customerId, stripeSubscriptionId } = await atStripe({
              organizationId,
              subscriptionId,
            });
            customers.push(customerId);
            const subscription = await paymentsim.stripe(`/subscriptions/${stripeSubscriptionId}`);
            const { data: items } = subscription.items as {
              data: { id: string; price: { recurring?: { usage_type?: string } } }[];
            };
            const seat = items.find(({ price }) => price.recurring?.usage_type !== "metered");
            if (!seat) throw new Error("the subscription has no seat line");
            await paymentsim.stripe(`/subscriptions/${stripeSubscriptionId}`, {
              "items[0][id]": seat.id,
              "items[0][quantity]": "5",
            });
          }
          // As the two kinds of organization stand that paid before Growth's own days were saved.
          await prisma.retentionPolicy.updateMany({
            where: { organizationId: at49 },
            data: { retentionDays: 49 },
          });
          await prisma.retentionPolicy.deleteMany({ where: { organizationId: withoutRule } });

          await paymentsim.passDays(32);
          for (const customerId of customers) {
            const events = await paymentsim.eventsOf({ customerId });
            const types = events.map(({ type }) => type);
            expect(types).toContain("customer.subscription.updated");
            expect(types).toContain("checkout.session.completed");
            expect(
              types.filter((type) => type === "invoice.payment_succeeded").length,
            ).toBeGreaterThan(1);
            const results = await Promise.all(
              events.map((event) =>
                worker.application.service(BillingStripeCallback).processStripeEvent({ event }),
              ),
            );
            expect(results.filter(({ status }) => status !== "ok")).toEqual([]);
          }

          // A payment made after them has its rules once the queues have moved past their messages.
          const later = await organizationOnFree();
          await payForGrowth(later);
          expect(await savedAfterPaying(later)).toEqual(everyCategory(GROWTH));

          expect(await savedRetention(at49)).toEqual(everyCategory(49));
          expect(await savedRetention(withoutRule)).toEqual({});
        },
        TEST_TIMEOUT_MS,
      );
    });
  },
);
