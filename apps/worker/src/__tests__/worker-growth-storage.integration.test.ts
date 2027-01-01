/**
 * @vitest-environment node
 * @see specs/billing/seat-subscription-retention-policy.feature
 * An organization pays for Growth at paymentsim. Stripe's signed messages run through billing's
 * webhook, the real queues and data-retention's subscriber into the saved retention.
 */
import { DataRetentionApi, retentionCategories } from "@langwatch/data-retention-contract";
import { BillingApi, type HandleEventResult } from "@langwatch/enterprise-billing-contract";
import { generate } from "@langwatch/ksuid";
import { OrganizationApi } from "@langwatch/organization-contract";
import { PrismaDriverAdapterService } from "@langwatch/prisma-client";
import { PrismaClient } from "@langwatch/prisma-client/generated";
import { ProjectApi } from "@langwatch/project-contract";
import { UserApi } from "@langwatch/user-contract";
import { Redis } from "ioredis";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { z } from "zod";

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
/** The shortest Growth pick, which only ever fills a category that still has no rule. */
const SHORTEST_PICK = 35;
/** A held rewrite asks again after five to ten minutes, far past any other wait of the queue. */
const HELD_WAIT_AT_LEAST_MS = 4 * 60_000;

/** Billing's Stripe callback, which its REST door calls and its contract does not offer peers. */
type BillingStripeCallback = BillingApi & {
  receiveStripeWebhook(input: StripeDelivery): Promise<{ received: true }>;
  processStripeEvent(input: { event: StripeEvent }): Promise<HandleEventResult>;
};

type CheckoutInput = Parameters<BillingApi["createSeatCheckout"]>[0];
type CheckoutChoice = Pick<CheckoutInput, "currency" | "billingInterval" | "retentionDays">;

const subscriptionItems = z.object({
  items: z.object({
    data: z.array(
      z.object({
        id: z.string(),
        price: z.looseObject({
          recurring: z.looseObject({ usage_type: z.string().optional() }).nullish(),
        }),
      }),
    ),
  }),
});

const everyCategory = (days: number) =>
  Object.fromEntries(retentionCategories.map((category) => [category, days]));

describe.skipIf(!liveStoresConfigured || !goPresent)(
  "given organizations on Free and the worker on paymentsim",
  () => {
    let worker: IsolatedLiveWorker;
    let paymentsim: LivePaymentsim;
    let prisma: PrismaClient;
    let redis: Redis;

    const billing = () => worker.application.service(BillingApi);
    const stripeCallback = () => billing() as BillingStripeCallback;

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

    /** The rewrites of the organization's stored rows its queue keeps for a held switch. */
    async function waitingRewrites(organizationId: string): Promise<number> {
      const project = await prisma.project.findFirstOrThrow({
        where: { team: { organizationId } },
        select: { id: true },
      });
      const groups = await redis.keys(
        `*:gq:group:${project.id}/command/applyRetentionExtension/*:jobs`,
      );
      const waiting = await Promise.all(
        groups.map((group) => redis.zcount(group, Date.now() + HELD_WAIT_AT_LEAST_MS, "+inf")),
      );
      return waiting.reduce((sum, count) => sum + count, 0);
    }

    async function payForGrowth(organizationId: string, choice: CheckoutChoice = {}) {
      const checkout = await openCheckout(organizationId, choice);
      await paymentsim.pay(checkout);
      return checkout.subscriptionId;
    }

    /** Hands billing the customer's messages from the given one on, each after the last. */
    async function handleMessages({ customerId, from = 0 }: { customerId: string; from?: number }) {
      const events = await paymentsim.eventsOf({ customerId });
      for (const event of events.slice(from)) {
        expect(await stripeCallback().processStripeEvent({ event })).toMatchObject({
          status: "ok",
        });
      }
      return events.map(({ type }) => type);
    }

    beforeAll(async () => {
      paymentsim = await LivePaymentsim.start();
      worker = await bootIsolatedLiveWorker({
        redisDbIndex: REDIS_DB_INDEX,
        environment: paymentsim.environment,
      });
      paymentsim.deliverTo((delivery) => stripeCallback().receiveStripeWebhook(delivery));
      prisma = new PrismaClient({
        adapter: PrismaDriverAdapterService.create().create(worker.databaseUrl).adapter,
      });
      redis = new Redis(process.env.LANGWATCH_TEST_REDIS_URL ?? "", { db: Number(REDIS_DB_INDEX) });
    }, ISOLATED_BOOT_TIMEOUT_MS);

    afterAll(async () => {
      await redis?.quit();
      await prisma?.$disconnect();
      await worker?.close();
      await paymentsim?.close();
    });

    afterEach(() => paymentsim.holdDeliveries(false));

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
          const organizationId = await organizationOnFree();

          const subscriptionId = await payForGrowth(organizationId);

          expect(await savedAfterPaying(organizationId)).toEqual(everyCategory(GROWTH));
          expect((await planOf(subscriptionId)).status).toBe("ACTIVE");
          await vi.waitFor(
            async () =>
              expect(await waitingRewrites(organizationId)).toBeGreaterThanOrEqual(
                retentionCategories.length,
              ),
            POLL,
          );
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
          await paymentsim.holdDeliveries(true);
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
          const launch = await handleMessages({ customerId: customer.id });
          expect((await planOf(pending.id)).status).toBe("ACTIVE");

          // Every Launch message is handled, so its own Growth start comes after Launch's. That
          // one fills only what has no rule.
          await payForGrowth(organizationId, { retentionDays: SHORTEST_PICK });
          await handleMessages({ customerId: customer.id, from: launch.length });
          expect(await savedAfterPaying(organizationId)).toEqual(everyCategory(SHORTEST_PICK));
        },
        TEST_TIMEOUT_MS,
      );
    });

    describe("when an existing Growth organization changes seats, renews and hears every message again", () => {
      /** Buys two more seats on the subscription, as Stripe is told by a seat change. */
      async function changeSeats(stripeSubscriptionId: string) {
        const subscription = await paymentsim.stripe(`/subscriptions/${stripeSubscriptionId}`);
        const { items } = subscriptionItems.parse(subscription);
        const seat = items.data.find(({ price }) => price.recurring?.usage_type !== "metered");
        if (!seat) throw new Error("the subscription has no seat line");
        await paymentsim.stripe(`/subscriptions/${stripeSubscriptionId}`, {
          "items[0][id]": seat.id,
          "items[0][quantity]": "4",
        });
      }

      /** @scenario "An existing Growth organization keeps its retention on later billing messages" */
      it(
        "leaves 49 days at 49 and a missing rule missing",
        async () => {
          await paymentsim.holdDeliveries(true);
          const organizationId = await organizationOnFree();
          const subscriptionId = await payForGrowth(organizationId);
          const { stripeCustomerId: customerId } = await prisma.organization.findUniqueOrThrow({
            where: { id: organizationId },
            select: { stripeCustomerId: true },
          });
          if (!customerId) throw new Error("the organization has no Stripe customer");
          await handleMessages({ customerId });
          expect(await savedAfterPaying(organizationId)).toEqual(everyCategory(GROWTH));
          // As one that paid earlier stands: two rules at 49 days, and one category with none.
          await prisma.retentionPolicy.updateMany({
            where: { organizationId },
            data: { retentionDays: 49 },
          });
          await prisma.retentionPolicy.deleteMany({
            where: { organizationId, category: "experiments" },
          });

          const { stripeSubscriptionId } = await planOf(subscriptionId);
          await changeSeats(String(stripeSubscriptionId));
          await paymentsim.passDays(32);
          const types = await handleMessages({ customerId });
          expect(types).toContain("checkout.session.completed");
          expect(types).toContain("customer.subscription.updated");
          expect(
            types.filter((type) => type === "invoice.payment_succeeded").length,
          ).toBeGreaterThan(1);

          // Its next start is handled after all of those, and fills only what has no rule.
          await prisma.subscription.update({
            where: { id: subscriptionId },
            data: { status: "CANCELLED" },
          });
          await payForGrowth(organizationId, { retentionDays: SHORTEST_PICK });
          await handleMessages({ customerId, from: types.length });
          expect(await savedAfterPaying(organizationId)).toEqual({
            ...everyCategory(49),
            experiments: SHORTEST_PICK,
          });
        },
        TEST_TIMEOUT_MS,
      );
    });
  },
);
