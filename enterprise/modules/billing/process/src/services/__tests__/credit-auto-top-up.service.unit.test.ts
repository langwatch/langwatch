/**
 * @vitest-environment node
 * Auto top-up (ADR-253): the agreement a paid checkout records, turning it off, and the Credits
 * box row.
 * @see enterprise/modules/billing/specs/credits-auto-top-up.feature
 */
import { AUTO_TOP_UP_TERMS_VERSION } from "@langwatch/enterprise-billing-contract";
import { describe, expect, it } from "vitest";

import { ORG, CUSTOMER, START, world } from "./credit-auto-top-up.fixture.ts";

describe("the agreement a paid checkout records", () => {
  /** @scenario "The paid checkout records the agreement with the card and the wording shown" */
  it("records who, when, the amounts, the card and the exact terms", async () => {
    const { turnOn, store, alerts } = world();

    await turnOn();

    expect(store.autoTopUpAgreements).toEqual([
      expect.objectContaining({
        organizationId: ORG,
        status: "on",
        amountUsdCents: 2500,
        thresholdUsdCents: 500,
        monthlyLimitUsdCents: 10_000,
        stripePaymentMethodId: "pm_visa",
        cardBrand: "visa",
        cardLast4: "4242",
        agreedByUserId: "user_ana",
        agreedAt: START,
        termsVersion: AUTO_TOP_UP_TERMS_VERSION,
        termsText: expect.stringContaining(
          "charges the card you pay with $25 + VAT for $25 of credits",
        ),
      }),
    ]);
    expect(alerts.map((alert) => alert.event)).toEqual(["auto_top_up_on"]);
  });

  /** @scenario "The agreement keeps the exact wording its checkout showed" */
  it("stores the wording the checkout showed, and records nothing for an old version without it", async () => {
    const { turnOn, store } = world();

    await turnOn({ autoTopUpTermsVersion: "2026-12-01" }, "cs_old", START, null);
    await turnOn({ autoTopUpTermsVersion: "2026-12-01" }, "cs_shown", START, "The words shown.");

    expect(
      store.autoTopUpAgreements.map((row) => [row.stripeCheckoutSessionId, row.termsText]),
    ).toEqual([["cs_shown", "The words shown."]]);
  });

  /** @scenario "A replayed checkout records the agreement once" */
  it("records a replayed checkout once", async () => {
    const { turnOn, store, alerts } = world();

    await turnOn();
    await turnOn();

    expect(store.autoTopUpAgreements).toHaveLength(1);
    expect(alerts).toHaveLength(1);
  });

  /** @scenario "A new agreement ends the one before" */
  it("ends the earlier agreement as replaced when another purchase turns it on", async () => {
    const { turnOn, store } = world();

    await turnOn();
    await turnOn({ amountUsdCents: 5000, chargedAmountMinor: 5000 }, "cs_2");

    expect(store.autoTopUpAgreements.map(({ status, endReason }) => [status, endReason])).toEqual([
      ["ended", "replaced"],
      ["on", null],
    ]);
  });

  it("records nothing for a checkout without auto top-up", async () => {
    const { turnOn, store } = world();

    await turnOn({
      autoTopUpThresholdUsdCents: undefined,
      autoTopUpMonthlyLimitUsdCents: undefined,
      autoTopUpTermsVersion: undefined,
    });

    expect(store.autoTopUpAgreements).toHaveLength(0);
  });
});

describe("turning it off", () => {
  /** @scenario "An owner turns auto top-up off" */
  it("ends it, voids the waiting invoice and detaches the card", async () => {
    const { service, turnOn, invoices, payments, store } = world();
    await turnOn();
    invoices.chargeNextAutoTopUp("needs_confirmation");
    await service.check({ organizationId: ORG });

    const result = await service.turnOff({ organizationId: ORG, byUserId: "user_bo" });

    expect(result).toEqual({ status: "off" });
    expect(invoices.voided).toEqual(["in_memory_topup_1"]);
    expect(payments.detachedCards).toEqual(["pm_visa"]);
    expect(store.autoTopUpAgreements[0]).toMatchObject({
      status: "ended",
      endReason: "turned_off",
      endedByUserId: "user_bo",
    });
    expect(store.autoTopUpAttempts[0]?.status).toBe("voided");
  });

  /** @scenario "Turning off still detaches the card when the late-pause read fails" */
  it("detaches the card and reports off when the read for a late pause fails", async () => {
    const { service, turnOn, payments, store, failOnce } = world();
    await turnOn();
    failOnce("findAttemptsCountingFrom");

    const result = await service.turnOff({ organizationId: ORG, byUserId: "user_bo" });

    expect(result).toEqual({ status: "off" });
    expect(payments.detachedCards).toEqual(["pm_visa"]);
    expect(store.autoTopUpAgreements[0]).toMatchObject({ status: "ended" });
  });

  /** @scenario "A dispute of an auto top-up turns it off" */
  it("turns off when a top-up's payment is charged back", async () => {
    const { service, turnOn, store } = world();
    await turnOn();
    await service.check({ organizationId: ORG });

    await service.purchaseReversed({
      reason: "disputed",
      purchases: [{ organizationId: ORG, stripeCheckoutSessionId: "in_memory_topup_1" }],
    });

    expect(store.autoTopUpAgreements[0]).toMatchObject({ status: "ended", endReason: "disputed" });
  });

  /** @scenario "Turning off fails while the waiting invoice cannot be voided, and can be retried" */
  it("stays paused and answers the failure when Stripe refuses the void, then turns off on retry", async () => {
    const { service, turnOn, invoices, store } = world();
    await turnOn();
    invoices.chargeNextAutoTopUp("needs_confirmation");
    await service.check({ organizationId: ORG });
    invoices.refuse({ operation: "voidInvoice", error: new Error("Stripe is down") });

    await expect(service.turnOff({ organizationId: ORG, byUserId: "user_bo" })).rejects.toThrow(
      "Stripe is down",
    );
    expect(store.autoTopUpAgreements[0]?.status).toBe("paused");

    invoices.allow({ operation: "voidInvoice" });
    await expect(service.turnOff({ organizationId: ORG, byUserId: "user_bo" })).resolves.toEqual({
      status: "off",
    });
    expect(invoices.voided).toEqual(["in_memory_topup_1"]);
    expect(store.autoTopUpAttempts[0]?.status).toBe("voided");
  });
});

describe("turning off after an earlier void", () => {
  /** @scenario "Turning off after a void whose record failed reads the invoice and finishes" */
  it("finishes turning off when Stripe refuses a second void of an invoice already void", async () => {
    const { service, turnOn, invoices, store } = world();
    await turnOn();
    invoices.chargeNextAutoTopUp("needs_confirmation");
    await service.check({ organizationId: ORG });
    invoices.seed({
      invoice: {
        id: "in_memory_topup_1",
        customerId: CUSTOMER,
        number: null,
        created: 0,
        amountDue: 0,
        currency: "usd",
        status: "void",
        pdfUrl: null,
        hostedUrl: null,
      },
    });
    invoices.refuse({ operation: "voidInvoice", error: new Error("invoice is already void") });

    await expect(service.turnOff({ organizationId: ORG, byUserId: "user_bo" })).resolves.toEqual({
      status: "off",
    });
    expect(store.autoTopUpAttempts[0]?.status).toBe("voided");
  });
});

describe("the Credits box's auto top-up", () => {
  it("shows the agreement, this month's top-ups and whether the limit is reached", async () => {
    const { service, turnOn } = world();
    await turnOn({ autoTopUpMonthlyLimitUsdCents: 5000 });
    await service.check({ organizationId: ORG });
    await service.check({ organizationId: ORG });

    const view = await service.view({ organizationId: ORG, offered: true });

    expect(view).toEqual({
      offered: true,
      status: "on",
      amountUsd: 25,
      charge: { currency: "USD", amountMinor: 2500 },
      thresholdUsd: 5,
      monthlyLimitUsd: 50,
      chargedThisMonthUsd: 50,
      limitReached: true,
      limitResetsAt: Date.UTC(2027, 0, 1),
      card: { brand: "visa", last4: "4242" },
      endReason: null,
      endedAt: null,
      confirmUrl: null,
    });
  });

  /** @scenario "The Credits box counts this month's top-ups of the agreement now on" */
  it("counts only the agreement now on, as the limit check does", async () => {
    const { service, turnOn } = world();
    await turnOn({ autoTopUpMonthlyLimitUsdCents: 2500 });
    await service.check({ organizationId: ORG });
    await service.turnOff({ organizationId: ORG, byUserId: "user_ana" });
    await turnOn({ autoTopUpMonthlyLimitUsdCents: 2500 }, "cs_2");

    const view = await service.view({ organizationId: ORG, offered: true });

    expect(view).toMatchObject({ status: "on", chargedThisMonthUsd: 0, limitReached: false });
  });
});
