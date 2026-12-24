// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * The credits purchases' memory twin keeps one purchase per checkout session and stamps once.
 * @see ../../../../../specs/credits.feature
 */
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import type { CreditPurchasePaid } from "../../credit-purchase.repository.ts";
import { MemoryBillingStore } from "../memory.billing.store.ts";
import { MemoryCreditPurchaseRepository } from "../memory.credit-purchase.repository.ts";

const at = (iso: string) => Temporal.Instant.from(iso);

function paid(overrides: Partial<CreditPurchasePaid> = {}): CreditPurchasePaid {
  return {
    organizationId: "org_credits",
    amountUsdCents: 1000,
    chargedAmountMinor: 850,
    chargedCurrency: "EUR",
    stripeCheckoutSessionId: "cs_one",
    stripePaymentIntentId: "pi_one",
    stripeInvoiceId: "in_one",
    purchasedByUserId: "user_owner",
    purchasedAt: at("2026-01-15T10:05:00Z"),
    expiresAt: at("2027-01-15T10:05:00Z"),
    ...overrides,
  };
}

describe("MemoryCreditPurchaseRepository", () => {
  /** @scenario "Recording the same checkout session twice keeps one purchase" */
  it("returns the first purchase for a replayed checkout session and keeps no second", async () => {
    const store = MemoryBillingStore.create();
    const purchases = MemoryCreditPurchaseRepository.create(store);

    const first = await purchases.recordPaid(paid());
    const replay = await purchases.recordPaid(paid({ amountUsdCents: 99_999 }));

    expect(first.recorded).toBe(true);
    expect(replay).toEqual({ purchase: first.purchase, recorded: false });
    expect(store.creditPurchases).toHaveLength(1);
    expect(first.purchase).toMatchObject({ state: "paid", disputedAt: null, amountUsdCents: 1000 });
  });

  it("lists an organization's purchases oldest first, and no other organization's", async () => {
    const purchases = MemoryCreditPurchaseRepository.create(MemoryBillingStore.create());
    await purchases.recordPaid(
      paid({ stripeCheckoutSessionId: "cs_late", purchasedAt: at("2026-03-01T00:00:00Z") }),
    );
    await purchases.recordPaid(
      paid({ stripeCheckoutSessionId: "cs_early", purchasedAt: at("2026-01-01T00:00:00Z") }),
    );
    await purchases.recordPaid(paid({ stripeCheckoutSessionId: "cs_other", organizationId: "x" }));

    const listed = await purchases.findByOrganization({ organizationId: "org_credits" });
    expect(listed.map((each) => each.stripeCheckoutSessionId)).toEqual(["cs_early", "cs_late"]);
  });

  /** @scenario "A purchase's dispute, win and refund are stamped once" */
  it("stamps a dispute, its win and a refund once each", async () => {
    const purchases = MemoryCreditPurchaseRepository.create(MemoryBillingStore.create());
    await purchases.recordPaid(paid());

    const disputed = await purchases.markDisputeOpened({
      stripeDisputeId: "dp_1",
      stripePaymentIntentId: "pi_one",
      at: at("2026-02-05T00:00:00Z"),
    });
    expect(disputed).toMatchObject([{ state: "disputed", disputedAt: at("2026-02-05T00:00:00Z") }]);
    expect(
      await purchases.markDisputeOpened({
        stripeDisputeId: "dp_1",
        stripePaymentIntentId: "pi_one",
        at: at("2026-02-06T00:00:00Z"),
      }),
    ).toEqual([]);

    const kept = await purchases.markDisputeWon({
      stripeDisputeId: "dp_1",
      stripePaymentIntentId: "pi_one",
      at: at("2026-02-09T00:00:00Z"),
    });
    expect(kept).toMatchObject([
      { state: "kept", disputedAt: at("2026-02-05T00:00:00Z"), keptAt: at("2026-02-09T00:00:00Z") },
    ]);

    const refunded = await purchases.markRefunded({
      stripePaymentIntentId: "pi_one",
      at: at("2026-02-10T00:00:00Z"),
    });
    expect(refunded).toMatchObject([{ state: "refunded_by_stripe" }]);
    expect(
      await purchases.markRefunded({
        stripePaymentIntentId: "pi_one",
        at: at("2026-02-11T00:00:00Z"),
      }),
    ).toEqual([]);
    expect(
      await purchases.markDisputeOpened({
        stripeDisputeId: "dp_1",
        stripePaymentIntentId: "pi_other",
        at: at("2026-02-11T00:00:00Z"),
      }),
    ).toEqual([]);
  });

  /** @scenario "A dispute won before its opening event is seen keeps the credit paying" */
  it("stamps a win seen before its dispute as a dispute of no length, which a later opening leaves", async () => {
    const purchases = MemoryCreditPurchaseRepository.create(MemoryBillingStore.create());
    await purchases.recordPaid(paid());

    const kept = await purchases.markDisputeWon({
      stripeDisputeId: "dp_1",
      stripePaymentIntentId: "pi_one",
      at: at("2026-02-01T00:00:00Z"),
    });

    expect(kept).toMatchObject([
      { state: "kept", disputedAt: at("2026-02-01T00:00:00Z"), keptAt: at("2026-02-01T00:00:00Z") },
    ]);
    expect(
      await purchases.markDisputeOpened({
        stripeDisputeId: "dp_1",
        stripePaymentIntentId: "pi_one",
        at: at("2026-02-02T00:00:00Z"),
      }),
    ).toEqual([]);
    expect(await purchases.findByPaymentIntent({ stripePaymentIntentId: "pi_one" })).toMatchObject([
      { state: "kept" },
    ]);
  });

  /** @scenario "Each dispute is stamped once, whatever Stripe sends again" */
  it("stamps a second dispute after a won first one, each once, keeping the first stamps", async () => {
    const purchases = MemoryCreditPurchaseRepository.create(MemoryBillingStore.create());
    await purchases.recordPaid(paid());
    const intent = { stripePaymentIntentId: "pi_one" };
    await purchases.markDisputeOpened({
      ...intent,
      stripeDisputeId: "dp_1",
      at: at("2026-02-05T00:00:00Z"),
    });
    await purchases.markDisputeWon({
      ...intent,
      stripeDisputeId: "dp_1",
      at: at("2026-02-09T00:00:00Z"),
    });

    const second = await purchases.markDisputeOpened({
      ...intent,
      stripeDisputeId: "dp_2",
      at: at("2026-02-20T00:00:00Z"),
    });
    const again = await purchases.markDisputeOpened({
      ...intent,
      stripeDisputeId: "dp_2",
      at: at("2026-02-21T00:00:00Z"),
    });
    const firstAgain = await purchases.markDisputeOpened({
      ...intent,
      stripeDisputeId: "dp_1",
      at: at("2026-02-21T00:00:00Z"),
    });

    expect(second).toMatchObject([{ state: "disputed" }]);
    expect([again, firstAgain]).toEqual([[], []]);
    const [purchase] = await purchases.findByPaymentIntent(intent);
    expect(purchase).toMatchObject({
      state: "disputed",
      disputedAt: at("2026-02-05T00:00:00Z"),
      keptAt: at("2026-02-09T00:00:00Z"),
    });
    expect(purchase?.disputes).toEqual([
      {
        stripeDisputeId: "dp_1",
        disputedAt: at("2026-02-05T00:00:00Z"),
        keptAt: at("2026-02-09T00:00:00Z"),
      },
      { stripeDisputeId: "dp_2", disputedAt: at("2026-02-20T00:00:00Z"), keptAt: null },
    ]);
  });

  it("claims the depletion notice once, and only in the purchase's organization", async () => {
    const purchases = MemoryCreditPurchaseRepository.create(MemoryBillingStore.create());
    const { purchase } = await purchases.recordPaid(paid());
    const now = at("2026-03-01T00:00:00Z");

    expect(
      await purchases.markDepletionNoticeSent({ organizationId: "x", id: purchase.id, at: now }),
    ).toBe(false);
    expect(
      await purchases.markDepletionNoticeSent({
        organizationId: "org_credits",
        id: purchase.id,
        at: now,
      }),
    ).toBe(true);
    expect(
      await purchases.markDepletionNoticeSent({
        organizationId: "org_credits",
        id: purchase.id,
        at: now,
      }),
    ).toBe(false);
  });
});
