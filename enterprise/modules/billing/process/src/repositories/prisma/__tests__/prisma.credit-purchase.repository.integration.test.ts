// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * Prepaid credits purchases on a real Postgres, through the tenancy guards.
 * @see ../../../../../specs/credits.feature
 */
import { randomUUID } from "node:crypto";

import { createLogger } from "@langwatch/observability";
import {
  PrismaConfigService,
  PrismaConnectionService,
  PrismaTenancyGuardService,
} from "@langwatch/prisma-client";
import { Temporal } from "@langwatch/time";
import { afterAll, describe, expect, it } from "vitest";

import { PrismaCreditPurchaseRepository } from "../prisma.credit-purchase.repository.ts";

const DB_URL = process.env.LANGWATCH_TEST_DATABASE_URL;

const at = (iso: string) => Temporal.Instant.from(iso);

describe.skipIf(!DB_URL)("credits purchases on Postgres", () => {
  const suffix = randomUUID().slice(0, 8);
  const organizationId = `credit_purchase_${suffix}`;
  const connection = PrismaConnectionService.create({
    guard: PrismaTenancyGuardService.create(),
    logger: createLogger("langwatch:billing:test:credit-purchase"),
  }).connect(PrismaConfigService.create().resolve({ databaseUrl: DB_URL ?? "", log: ["error"] }));
  const prisma = connection.client;
  const purchases = PrismaCreditPurchaseRepository.create(prisma);

  afterAll(async () => {
    try {
      await prisma.creditPurchaseDispute.deleteMany({ where: { organizationId } });
      await prisma.creditPurchase.deleteMany({ where: { organizationId } });
    } finally {
      await connection.closeOnce();
    }
  });

  /** @scenario "Purchases are kept on Postgres" */
  it("keeps one row per session, stamps its dispute once and lists oldest first", async () => {
    const paid = {
      organizationId,
      amountUsdCents: 2500,
      chargedAmountMinor: 2125,
      chargedCurrency: "EUR" as const,
      stripeCheckoutSessionId: `cs_${suffix}`,
      stripePaymentIntentId: `pi_${suffix}`,
      stripeInvoiceId: `in_${suffix}`,
      purchasedByUserId: "user_owner",
      purchasedAt: at("2026-03-01T10:05:00Z"),
      expiresAt: at("2027-03-01T10:05:00Z"),
    };
    const [first, replay] = await Promise.all([
      purchases.recordPaid(paid),
      purchases.recordPaid(paid),
    ]);
    expect([first.recorded, replay.recorded].filter(Boolean)).toHaveLength(1);
    expect(replay.purchase.id).toBe(first.purchase.id);

    await purchases.recordPaid({
      ...paid,
      stripeCheckoutSessionId: `cs_${suffix}_early`,
      stripePaymentIntentId: `pi_${suffix}_early`,
      purchasedAt: at("2026-01-01T00:00:00Z"),
    });

    const disputed = await purchases.markDisputeOpened({
      stripeDisputeId: "dp_1",
      stripePaymentIntentId: `pi_${suffix}`,
      at: at("2026-03-05T00:00:00Z"),
    });
    expect(disputed).toMatchObject([{ id: first.purchase.id, state: "disputed" }]);
    expect(
      await purchases.markDisputeOpened({
        stripeDisputeId: "dp_1",
        stripePaymentIntentId: `pi_${suffix}`,
        at: at("2026-03-06T00:00:00Z"),
      }),
    ).toEqual([]);

    const listed = await purchases.findByOrganization({ organizationId });
    expect(listed.map((each) => each.stripeCheckoutSessionId)).toEqual([
      `cs_${suffix}_early`,
      `cs_${suffix}`,
    ]);
    expect(listed[1]).toMatchObject({
      amountUsdCents: 2500,
      chargedAmountMinor: 2125,
      chargedCurrency: "EUR",
      disputedAt: at("2026-03-05T00:00:00Z"),
      keptAt: null,
    });
  });

  /** @scenario "A refund or dispute that comes before the purchase is recorded still stops it" */
  it("writes a standing Stripe reported first in the same row", async () => {
    const recordedAt = at("2026-06-01T00:00:00Z");
    const { purchase, recorded } = await purchases.recordPaid({
      organizationId,
      amountUsdCents: 1000,
      chargedAmountMinor: 1000,
      chargedCurrency: "USD",
      stripeCheckoutSessionId: `cs_${suffix}_refunded_first`,
      stripePaymentIntentId: `pi_${suffix}_refunded_first`,
      stripeInvoiceId: null,
      purchasedByUserId: null,
      purchasedAt: recordedAt,
      expiresAt: at("2027-06-01T00:00:00Z"),
      standing: {
        state: "refunded_by_stripe",
        disputedAt: null,
        keptAt: null,
        refundedAt: recordedAt,
        disputes: [],
      },
    });

    expect(recorded).toBe(true);
    expect(purchase).toMatchObject({
      state: "refunded_by_stripe",
      disputedAt: null,
      refundedAt: recordedAt,
    });
  });

  /** @scenario "A dispute won before the purchase is recorded keeps the credit when the opening comes late" */
  it("writes a win Stripe reported first in the same row, so a late opening stamps nothing", async () => {
    const recordedAt = at("2026-07-01T00:00:00Z");
    const intent = `pi_${suffix}_won_before_record`;
    const { purchase } = await purchases.recordPaid({
      organizationId,
      amountUsdCents: 1000,
      chargedAmountMinor: 1000,
      chargedCurrency: "USD",
      stripeCheckoutSessionId: `cs_${suffix}_won_before_record`,
      stripePaymentIntentId: intent,
      stripeInvoiceId: null,
      purchasedByUserId: null,
      purchasedAt: recordedAt,
      expiresAt: at("2027-07-01T00:00:00Z"),
      standing: {
        state: "kept",
        disputedAt: recordedAt,
        keptAt: recordedAt,
        refundedAt: null,
        disputes: [{ stripeDisputeId: "dp_1", disputedAt: recordedAt, keptAt: recordedAt }],
      },
    });

    expect(purchase).toMatchObject({ state: "kept", refundedAt: null });
    expect(purchase.disputedAt?.toString()).toBe(recordedAt.toString());
    expect(purchase.keptAt?.toString()).toBe(recordedAt.toString());
    expect(
      await purchases.markDisputeOpened({
        stripeDisputeId: "dp_1",
        stripePaymentIntentId: intent,
        at: at("2026-07-02T00:00:00Z"),
      }),
    ).toEqual([]);
  });

  /** @scenario "A dispute won before its opening event is seen keeps the credit paying" */
  it("stamps a win seen before its dispute as a dispute of no length", async () => {
    const intent = `pi_${suffix}_won_first`;
    await purchases.recordPaid({
      organizationId,
      amountUsdCents: 1000,
      chargedAmountMinor: 1000,
      chargedCurrency: "USD",
      stripeCheckoutSessionId: `cs_${suffix}_won_first`,
      stripePaymentIntentId: intent,
      stripeInvoiceId: null,
      purchasedByUserId: null,
      purchasedAt: at("2026-04-01T00:00:00Z"),
      expiresAt: at("2027-04-01T00:00:00Z"),
    });

    const kept = await purchases.markDisputeWon({
      stripeDisputeId: "dp_1",
      stripePaymentIntentId: intent,
      at: at("2026-04-02T00:00:00Z"),
    });

    expect(kept).toMatchObject([
      { state: "kept", disputedAt: at("2026-04-02T00:00:00Z"), keptAt: at("2026-04-02T00:00:00Z") },
    ]);
    expect(
      await purchases.markDisputeOpened({
        stripeDisputeId: "dp_1",
        stripePaymentIntentId: intent,
        at: at("2026-04-03T00:00:00Z"),
      }),
    ).toEqual([]);
    expect(await purchases.findByPaymentIntent({ stripePaymentIntentId: intent })).toMatchObject([
      { state: "kept" },
    ]);
  });

  /** @scenario "A dispute won while its opening event is still being stamped keeps the credit paying" */
  it("keeps a win that races its dispute's opening", async () => {
    const intents = Array.from({ length: 30 }, (_, index) => `pi_${suffix}_race_${index}`);
    for (const intent of intents) {
      await purchases.recordPaid({
        organizationId,
        amountUsdCents: 1000,
        chargedAmountMinor: 1000,
        chargedCurrency: "USD",
        stripeCheckoutSessionId: `cs_${intent}`,
        stripePaymentIntentId: intent,
        stripeInvoiceId: null,
        purchasedByUserId: null,
        purchasedAt: at("2026-05-01T00:00:00Z"),
        expiresAt: at("2027-05-01T00:00:00Z"),
      });
    }

    // A few pairs at a time: enough to interleave, never enough to wait on the connection pool.
    for (let index = 0; index < intents.length; index += 5) {
      await Promise.all(
        intents.slice(index, index + 5).flatMap((intent) => [
          purchases.markDisputeWon({
            stripeDisputeId: "dp_1",
            stripePaymentIntentId: intent,
            at: at("2026-05-03T00:00:00Z"),
          }),
          purchases.markDisputeOpened({
            stripeDisputeId: "dp_1",
            stripePaymentIntentId: intent,
            at: at("2026-05-02T00:00:00Z"),
          }),
        ]),
      );
    }

    const rows = await Promise.all(
      intents.map((intent) => purchases.findByPaymentIntent({ stripePaymentIntentId: intent })),
    );
    expect(rows.flat().filter((row) => row.keptAt === null)).toEqual([]);
  });

  async function purchaseFor(intent: string) {
    await purchases.recordPaid({
      organizationId,
      amountUsdCents: 1000,
      chargedAmountMinor: 1000,
      chargedCurrency: "USD",
      stripeCheckoutSessionId: `cs_${intent}`,
      stripePaymentIntentId: intent,
      stripeInvoiceId: null,
      purchasedByUserId: null,
      purchasedAt: at("2026-08-01T00:00:00Z"),
      expiresAt: at("2027-08-01T00:00:00Z"),
    });
  }

  /** @scenario "Two disputes won at the same time leave the purchase paying" */
  it("ends paying when two open disputes are won at the same time", async () => {
    const intents = Array.from({ length: 20 }, (_, index) => `pi_${suffix}_two_wins_${index}`);
    for (const intent of intents) {
      await purchaseFor(intent);
      const open = { stripePaymentIntentId: intent, at: at("2026-08-02T00:00:00Z") };
      await purchases.markDisputeOpened({ ...open, stripeDisputeId: "dp_1" });
      await purchases.markDisputeOpened({ ...open, stripeDisputeId: "dp_2" });
    }

    for (let index = 0; index < intents.length; index += 5) {
      await Promise.all(
        intents.slice(index, index + 5).flatMap((intent) =>
          ["dp_1", "dp_2"].map((stripeDisputeId) =>
            purchases.markDisputeWon({
              stripePaymentIntentId: intent,
              stripeDisputeId,
              at: at("2026-08-03T00:00:00Z"),
            }),
          ),
        ),
      );
    }

    const rows = (
      await Promise.all(
        intents.map((intent) => purchases.findByPaymentIntent({ stripePaymentIntentId: intent })),
      )
    ).flat();
    expect(rows.map(({ state }) => state)).toEqual(intents.map(() => "kept"));
    expect(rows.filter(({ keptAt }) => keptAt === null)).toEqual([]);
    for (const row of rows) {
      expect(row.disputes.map(({ stripeDisputeId, keptAt }) => [stripeDisputeId, keptAt])).toEqual([
        ["dp_1", at("2026-08-03T00:00:00Z")],
        ["dp_2", at("2026-08-03T00:00:00Z")],
      ]);
    }
  });

  /** @scenario "Disputes read from Stripe are written all or none" */
  it("keeps no dispute when writing a batch fails part way", async () => {
    const intent = `pi_${suffix}_batch_fails`;
    await purchaseFor(intent);
    // Stamped before disputes were kept apart: no rows, so only Stripe can settle it.
    await prisma.creditPurchase.updateMany({
      where: { organizationId, stripePaymentIntentId: intent },
      data: {
        state: "kept",
        disputedAt: new Date("2026-08-03T00:00:00Z"),
        keptAt: new Date("2026-08-05T00:00:00Z"),
      },
    });

    await expect(
      purchases.markDisputes({
        stripePaymentIntentId: intent,
        at: at("2026-08-10T00:00:00Z"),
        disputes: [
          { stripeDisputeId: "dp_1", won: true },
          // Postgres refuses a NUL byte in text, so the second write fails after the first.
          { stripeDisputeId: "dp_\u0000", won: false },
        ],
      }),
    ).rejects.toBeInstanceOf(Error);

    const [stored] = await purchases.findByPaymentIntent({ stripePaymentIntentId: intent });
    expect(stored?.disputes).toEqual([]);
    expect(stored?.disputedAt).toEqual(at("2026-08-03T00:00:00Z"));
    expect(stored?.keptAt).toEqual(at("2026-08-05T00:00:00Z"));
    expect(stored?.state).toBe("kept");
  });

  /** @scenario "A replayed win written while a second dispute opens leaves the second open" */
  it("keeps the second dispute open when the first win is replayed at the same moment", async () => {
    const intents = Array.from({ length: 20 }, (_, index) => `pi_${suffix}_replay_${index}`);
    for (const intent of intents) {
      await purchaseFor(intent);
      await purchases.markDisputeOpened({
        stripePaymentIntentId: intent,
        stripeDisputeId: "dp_1",
        at: at("2026-08-02T00:00:00Z"),
      });
      await purchases.markDisputeWon({
        stripePaymentIntentId: intent,
        stripeDisputeId: "dp_1",
        at: at("2026-08-03T00:00:00Z"),
      });
    }

    for (let index = 0; index < intents.length; index += 5) {
      await Promise.all(
        intents.slice(index, index + 5).flatMap((intent) => [
          purchases.markDisputeWon({
            stripePaymentIntentId: intent,
            stripeDisputeId: "dp_1",
            at: at("2026-08-05T00:00:00Z"),
          }),
          purchases.markDisputeOpened({
            stripePaymentIntentId: intent,
            stripeDisputeId: "dp_2",
            at: at("2026-08-05T00:00:00Z"),
          }),
        ]),
      );
    }

    const rows = (
      await Promise.all(
        intents.map((intent) => purchases.findByPaymentIntent({ stripePaymentIntentId: intent })),
      )
    ).flat();
    expect(rows.map(({ state }) => state)).toEqual(intents.map(() => "disputed"));
    for (const row of rows) {
      expect(row.disputes.map(({ stripeDisputeId, keptAt }) => [stripeDisputeId, keptAt])).toEqual([
        ["dp_1", at("2026-08-03T00:00:00Z")],
        ["dp_2", null],
      ]);
    }
  });
});
