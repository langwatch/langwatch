/**
 * @vitest-environment node
 * Auto top-up (ADR-253): writes that land between two steps of another, run in the bad order.
 * @see enterprise/modules/billing/specs/credits-auto-top-up.feature
 */
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { autoTopUpInvoiceMetadataOf } from "../../rules/credit-auto-top-up.rules.ts";
import { ORG, paidOnPage, START, world } from "./credit-auto-top-up.fixture.ts";

describe("a claim is only sent while it still holds the right to charge", () => {
  /** @scenario "A turn-off between the claim and the payment request sends nothing" */
  it("sends no payment request when a turn-off lands after the claim", async () => {
    const { service, turnOn, invoices, store, beforeOnce } = world();
    await turnOn();
    beforeOnce("startAttempt", () => service.turnOff({ organizationId: ORG, byUserId: "user_bo" }));

    await service.check({ organizationId: ORG });

    expect(invoices.autoTopUpCharges).toEqual([]);
    expect(store.autoTopUpAttempts).toMatchObject([{ status: "voided", failureCode: "withdrawn" }]);
    expect(store.autoTopUpAgreements[0]).toMatchObject({
      status: "ended",
      endReason: "turned_off",
    });
  });

  /** @scenario "A replacement between the claim and the payment request sends nothing for the old card" */
  it("sends no payment request for the replaced agreement", async () => {
    const { service, turnOn, invoices, store, beforeOnce } = world();
    await turnOn();
    beforeOnce("startAttempt", () => turnOn({ amountUsdCents: 5000 }, "cs_2"));

    await service.check({ organizationId: ORG });

    expect(invoices.autoTopUpCharges).toEqual([]);
    expect(store.autoTopUpAttempts).toMatchObject([{ status: "voided", failureCode: "withdrawn" }]);
  });

  /** @scenario "A claim whose second balance read failed is checked again before any charge" */
  it("never sends a claim whose second balance read failed, even when the withdrawal fails too", async () => {
    const { service, turnOn, invoices, store, state, failOnce } = world();
    await turnOn();
    state.balanceSequence = [4.2];
    state.balanceUsd = null;
    failOnce("updateAttempt");

    await expect(service.check({ organizationId: ORG })).rejects.toThrow("updateAttempt failed");
    state.balanceUsd = 50;
    await service.check({ organizationId: ORG });
    await service.check({ organizationId: ORG });

    expect(invoices.autoTopUpCharges).toEqual([]);
    expect(store.autoTopUpAttempts).toMatchObject([{ status: "voided", failureCode: "withdrawn" }]);
    expect(store.autoTopUpAgreements[0]?.inFlightAttemptId).toBeNull();
  });
});

describe("one top-up in flight per organisation", () => {
  /** @scenario "A new agreement charges nothing while the one it replaced has a charge unanswered" */
  it("waits for the replaced agreement's unanswered charge before charging again", async () => {
    const { service, turnOn, invoices, store, alerts, advance } = world();
    await turnOn();
    invoices.chargeNextAutoTopUp("no_answer");
    await service.check({ organizationId: ORG });
    await turnOn({ amountUsdCents: 5000, chargedAmountMinor: 5000 }, "cs_2");

    await service.check({ organizationId: ORG });
    expect(invoices.autoTopUpCharges).toHaveLength(1);

    advance({ hours: 24 });
    await service.check({ organizationId: ORG });
    await service.check({ organizationId: ORG });
    expect(invoices.autoTopUpCharges).toHaveLength(1);
    expect(alerts.filter((alert) => alert.event === "auto_top_up_unanswered")).toHaveLength(1);

    const [first] = store.autoTopUpAttempts;
    await service.topUpInvoicePaid({
      eventId: "evt_late",
      invoiceId: "in_late",
      paymentIntentId: "pi_late",
      metadata: autoTopUpInvoiceMetadataOf({ attempt: first! }),
    });
    await service.check({ organizationId: ORG });

    expect(invoices.autoTopUpCharges.map((charge) => charge.amountMinor)).toEqual([2500, 5000]);
  });
});

describe("the sweep and the pay link", () => {
  /** @scenario "A pause paid while the sweep expires it stays on and mails nobody" */
  it("keeps a pause paid between the sweep's read and its turn-off", async () => {
    const w = world();
    const { service, turnOn, invoices, store, mails, advance, beforeOnce } = w;
    await turnOn();
    invoices.chargeNextAutoTopUp("needs_confirmation");
    await service.check({ organizationId: ORG });
    advance({ hours: 24 * 8 });
    beforeOnce("findAttempt", () => paidOnPage({ world: w, index: 0 }));

    const outcome = await service.sweep();

    expect(store.autoTopUpAgreements[0]).toMatchObject({ status: "on", endReason: null });
    expect(outcome.voided).toBe(0);
    expect(mails.map((mail) => mail.email.kind)).toEqual(["confirm_payment"]);
  });

  /** @scenario "A pay link email that could not be sent goes with the next sweep" */
  it("sends a pay link the mailer refused on the next sweep, once", async () => {
    const { service, turnOn, invoices, mails, state } = world();
    await turnOn();
    state.mailFailures = 1;
    invoices.chargeNextAutoTopUp("needs_confirmation");
    await service.check({ organizationId: ORG });
    expect(mails).toEqual([]);

    await service.sweep();
    await service.sweep();

    expect(mails.map((mail) => mail.email)).toEqual([
      expect.objectContaining({
        kind: "confirm_payment",
        actionUrl: "https://invoice.memory.test/in_memory_topup_1",
      }),
    ]);
  });

  it("sends no pay link once the pause is paid", async () => {
    const w = world();
    const { service, turnOn, invoices, mails, state } = w;
    await turnOn();
    state.mailFailures = 1;
    invoices.chargeNextAutoTopUp("needs_confirmation");
    await service.check({ organizationId: ORG });
    await paidOnPage({ world: w, index: 0 });

    await service.sweep();

    expect(mails).toEqual([]);
  });
});

describe("what a settled top-up stores", () => {
  /** @scenario "A top-up settles in the month its purchase was recorded" */
  it("settles at the stored purchase's time, not the clock after it", async () => {
    const { service, turnOn, store, advance, beforeOnce } = world();
    await turnOn();
    advance({ hours: 16 * 24 + 13, minutes: 59, seconds: 59 });
    const recordedAt = Temporal.Instant.from("2026-12-31T23:59:59Z");
    beforeOnce("findAttempt", async () => advance({ seconds: 2 }));

    await service.check({ organizationId: ORG });

    expect(store.autoTopUpAttempts[0]?.status).toBe("paid");
    expect(store.autoTopUpAttempts[0]?.settledAt?.toString()).toBe(recordedAt.toString());
  });

  /** @scenario "A paid invoice without its payment intent records the intent Stripe holds" */
  it("reads the payment intent when invoice.paid leaves it out", async () => {
    const w = world();
    const { service, turnOn, invoices, recorded } = w;
    await turnOn();
    invoices.chargeNextAutoTopUp("needs_confirmation");
    await service.check({ organizationId: ORG });

    await paidOnPage({ world: w, index: 0 });

    expect(recorded.at(-1)?.stripePaymentIntentId).toBe("pi_memory_topup_1");
  });
});

describe("which agreement is on", () => {
  /** @scenario "A checkout delivered after a newer one never replaces it" */
  it("keeps the newer consent on when an older checkout arrives late", async () => {
    const { service, turnOn, invoices, store } = world();
    await turnOn({ amountUsdCents: 5000, chargedAmountMinor: 5000 }, "cs_new", START);
    await turnOn({}, "cs_old", START.subtract({ minutes: 5 }));

    await service.check({ organizationId: ORG });

    const states = store.autoTopUpAgreements.map((row) => [
      row.stripeCheckoutSessionId,
      row.status,
    ]);
    expect(states).toEqual([
      ["cs_new", "on"],
      ["cs_old", "ended"],
    ]);
    expect(invoices.autoTopUpCharges.map((charge) => charge.amountMinor)).toEqual([5000]);
  });

  /** @scenario "The agreement on is read first whatever its agreed time" */
  it("reads the agreement on before an ended one agreed later", async () => {
    const { service, turnOn, invoices } = world();
    await turnOn({}, "cs_later", START.add({ hours: 2 }));
    await service.turnOff({ organizationId: ORG, byUserId: "user_ana" });
    await turnOn({ amountUsdCents: 5000, chargedAmountMinor: 5000 }, "cs_earlier", START);

    await service.check({ organizationId: ORG });

    expect((await service.view({ organizationId: ORG, offered: true })).status).toBe("on");
    expect(invoices.autoTopUpCharges.map((charge) => charge.amountMinor)).toEqual([5000]);
  });

  /** @scenario "The Credits box reads a paused agreement and its attempt from one snapshot" */
  it("shows auto top-up on when the pause is paid between the box's reads", async () => {
    const w = world();
    const { service, turnOn, invoices, beforeOnce } = w;
    await turnOn();
    invoices.chargeNextAutoTopUp("needs_confirmation");
    await service.check({ organizationId: ORG });
    beforeOnce("findAttemptsCountingFrom", () => paidOnPage({ world: w, index: 0 }));
    beforeOnce("findOverview", () => paidOnPage({ world: w, index: 0 }));

    const view = await service.view({ organizationId: ORG, offered: true });

    expect(view).toMatchObject({ status: "on", confirmUrl: null });
  });
});
