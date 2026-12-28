// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * Stripe's credits events out of order and twice, over a real Postgres: whatever the order, the
 * purchase ends the same. @see ../../../../specs/credits.feature
 */
import { randomUUID } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal, type Instant } from "@langwatch/time";
import type Stripe from "stripe";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { MemoryStripePaymentsChannel } from "../../channels/memory/memory.stripe-payments.channel.ts";
import { PrismaCreditPurchaseRepository } from "../../repositories/prisma/prisma.credit-purchase.repository.ts";
import { creditCheckoutMetadataOf } from "../../rules/credit-checkout.rules.ts";
import type { CreditsPaymentAlert } from "../billing-usage-notice.service.ts";
import { CreditPurchaseWebhookService } from "../credit-purchase-webhook.service.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;
const RECORDED_AT = Temporal.Instant.from("2026-12-14T10:05:00Z");

describe.skipIf(!DB_URL)("credits webhook events out of order on Postgres", () => {
  const suffix = randomUUID().slice(0, 8);
  const organizationId = `credit_webhook_${suffix}`;
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:billing:test:credit-webhook"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client;
  const purchases = PrismaCreditPurchaseRepository.create(prisma);
  let payments: MemoryStripePaymentsChannel;
  let alerts: CreditsPaymentAlert[];
  let clock: Instant;
  let service: CreditPurchaseWebhookService;

  beforeEach(() => {
    payments = MemoryStripePaymentsChannel.create();
    alerts = [];
    clock = RECORDED_AT;
    service = CreditPurchaseWebhookService.create({
      purchases,
      payments,
      alerts: {
        sendSlackCreditsPayment: async (alert) => {
          alerts.push(alert);
        },
      },
      now: () => clock,
    });
  });

  afterAll(async () => {
    try {
      await prisma.creditPurchaseDispute.deleteMany({ where: { organizationId } });
      await prisma.creditPurchase.deleteMany({ where: { organizationId } });
    } finally {
      await connection.closeOnce();
    }
  });

  const event = (type: string, object: Record<string, unknown>): Stripe.Event =>
    createApiFixture<Stripe.Event>({
      id: `evt_${type}`,
      type,
      created: 0,
      data: { object: object as never },
    } as never);

  const checkout = (intent: string): Stripe.Event =>
    event("checkout.session.completed", {
      id: `cs_${intent}`,
      object: "checkout.session",
      mode: "payment",
      payment_status: "paid",
      currency: "usd",
      amount_subtotal: 1000,
      payment_intent: intent,
      invoice: null,
      metadata: creditCheckoutMetadataOf({
        organizationId,
        amountUsdCents: 1000,
        chargedAmountMinor: 1000,
        chargedCurrency: "USD",
        returnTo: "billing",
      }),
    });

  const twice = async (stripeEvent: Stripe.Event) => {
    await service.route(stripeEvent);
    await service.route(stripeEvent);
  };

  /** @scenario "A dispute won before the purchase is recorded keeps the credit when the opening comes late" */
  it("ends kept when the win comes before the purchase and the opening after it", async () => {
    const intent = `pi_${suffix}_won_first`;
    const won = { id: `dp_${intent}`, payment_intent: intent, status: "won" };
    await twice(event("charge.dispute.closed", won));
    payments.standing({
      paymentIntentId: intent,
      standing: { refunded: false, disputes: [{ id: won.id, status: "won" }] },
    });
    await twice(checkout(intent));
    clock = RECORDED_AT.add({ hours: 24 });
    await twice(event("charge.dispute.created", { ...won, status: "needs_response" }));

    const rows = await purchases.findByPaymentIntent({ stripePaymentIntentId: intent });
    expect(rows).toMatchObject([{ state: "kept", refundedAt: null }]);
    expect(rows[0]?.disputedAt?.toString()).toBe(RECORDED_AT.toString());
    expect(rows[0]?.keptAt?.toString()).toBe(RECORDED_AT.toString());
    expect(alerts.map((alert) => alert.event)).toEqual(["purchase_recorded", "dispute_won"]);
  });

  /** @scenario "A refund or chargeback that lands while the purchase is written still stops it" */
  it.each([
    {
      type: "charge.refunded",
      standing: { refunded: true, disputes: [] },
      state: "refunded_by_stripe",
      stamp: "refundedAt" as const,
    },
    {
      type: "charge.dispute.created",
      standing: { refunded: false, disputes: [{ id: "dp_1", status: "needs_response" }] },
      state: "disputed",
      stamp: "disputedAt" as const,
    },
  ])(
    "stamps a $type that finds no purchase while it is being written",
    async ({ type, standing, state, stamp }) => {
      const intent = `pi_${suffix}_${type}_mid_write`;
      const landedAt = RECORDED_AT.add({ seconds: 1 });
      const missed: unknown[] = [];
      payments.changeAfterNextRead({
        paymentIntentId: intent,
        standing,
        land: async () => {
          clock = landedAt;
          const reversal = { id: `ch_${intent}`, payment_intent: intent, status: "needs_response" };
          missed.push(await service.route(event(type, reversal)));
          missed.push(await purchases.findByPaymentIntent({ stripePaymentIntentId: intent }));
        },
      });

      await service.route(checkout(intent));
      const [afterOneDelivery] = await purchases.findByPaymentIntent({
        stripePaymentIntentId: intent,
      });
      clock = RECORDED_AT.add({ hours: 1 });
      await service.route(checkout(intent));

      expect(missed[1]).toEqual([]);
      expect(afterOneDelivery?.[stamp]?.toString()).toBe(landedAt.toString());
      const rows = await purchases.findByPaymentIntent({ stripePaymentIntentId: intent });
      expect(rows).toMatchObject([{ state }]);
      expect(rows[0]?.[stamp]?.toString()).toBe(landedAt.toString());
      expect(alerts).toHaveLength(2);
    },
  );
});
