/**
 * @vitest-environment node
 * Auto top-up (ADR-253): the charge a spend under the threshold makes, and the limits that stop it.
 * @see enterprise/modules/billing/specs/credits-auto-top-up.feature
 */
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { ORG, CUSTOMER, world, paidOnPage } from "./credit-auto-top-up.fixture.ts";

describe("a check after billable spend", () => {
  /** @scenario "Spend that takes the balance under the threshold charges the amount once" */
  it("charges the amount once with tax, off-session with the saved card, and records the credit", async () => {
    const { service, turnOn, invoices, recorded, store, alerts } = world({ balanceUsd: 4.2 });
    await turnOn();

    await service.check({ organizationId: ORG });

    expect(invoices.autoTopUpCharges).toEqual([
      expect.objectContaining({
        customerId: CUSTOMER,
        paymentMethodId: "pm_visa",
        amountMinor: 2500,
        currency: "usd",
      }),
    ]);
    expect(recorded).toEqual([
      expect.objectContaining({
        organizationId: ORG,
        amountUsdCents: 2500,
        stripeInvoiceId: "in_memory_topup_1",
      }),
    ]);
    expect(store.autoTopUpAttempts.map((attempt) => attempt.status)).toEqual(["paid"]);
    expect(store.autoTopUpAgreements[0]?.inFlightAttemptId).toBeNull();
    expect(alerts.at(-1)).toMatchObject({
      event: "auto_top_up_charged",
      amount: "$25.00 plus $5.25 tax",
    });
  });

  /** @scenario "Spend that leaves the balance above the threshold charges nothing" */
  it("charges nothing while the balance stays at or above the threshold", async () => {
    const { service, turnOn, invoices } = world({ balanceUsd: 12 });
    await turnOn();

    await service.check({ organizationId: ORG });

    expect(invoices.autoTopUpCharges).toHaveLength(0);
  });

  /** @scenario "An expired purchase charges nothing on its own" */
  it("charges nothing on the sweep when expiry alone left the balance under the threshold", async () => {
    const { service, turnOn, invoices, advance } = world({ balanceUsd: 4.2 });
    await turnOn();
    advance({ hours: 24 });

    await service.sweep();

    expect(invoices.autoTopUpCharges).toHaveLength(0);
  });

  /** @scenario "An unreadable balance charges nothing and the check is retried" */
  it("charges nothing and throws for a retry when the balance cannot be read", async () => {
    const { service, turnOn, invoices } = world({ balanceUsd: null });
    await turnOn();

    await expect(service.check({ organizationId: ORG })).rejects.toThrow("balance unreadable");

    expect(invoices.autoTopUpCharges).toHaveLength(0);
  });

  /** @scenario "A check that raced another top-up withdraws its claim without charging" */
  it("withdraws its claim when the balance read again after claiming is back above the threshold", async () => {
    const { service, turnOn, invoices, store, state } = world();
    await turnOn();
    state.balanceSequence = [4.2, 29.2];

    await service.check({ organizationId: ORG });

    expect(invoices.autoTopUpCharges).toHaveLength(0);
    expect(store.autoTopUpAttempts).toMatchObject([{ status: "voided", failureCode: "withdrawn" }]);
    expect(store.autoTopUpAgreements[0]?.inFlightAttemptId).toBeNull();
  });

  /** @scenario "A late paid webhook keeps the month the credit first landed in" */
  it("keeps a top-up paid on 31 December in December when its invoice.paid comes in January", async () => {
    const w = world();
    w.state.now = Temporal.Instant.from("2026-12-31T23:00:00Z");
    await w.turnOn({ autoTopUpMonthlyLimitUsdCents: 2500 });
    await w.service.check({ organizationId: ORG });
    w.advance({ hours: 2 });

    await paidOnPage({ world: w, index: 0 });
    await w.service.check({ organizationId: ORG });

    expect(w.store.autoTopUpAttempts[0]?.settledAt?.toString()).toBe("2026-12-31T23:00:00Z");
    expect(w.invoices.autoTopUpCharges).toHaveLength(2);
  });

  /** @scenario "A top-up started over a week before the month and paid in it still counts" */
  it("counts a top-up started on 24 December and paid on its page on 1 January in January", async () => {
    const w = world();
    w.state.now = Temporal.Instant.from("2026-12-24T23:30:00Z");
    await w.turnOn({ autoTopUpMonthlyLimitUsdCents: 2500 });
    w.invoices.chargeNextAutoTopUp("needs_confirmation");
    await w.service.check({ organizationId: ORG });
    w.state.now = Temporal.Instant.from("2027-01-01T00:05:00Z");
    await paidOnPage({ world: w, index: 0 });

    await w.service.check({ organizationId: ORG });

    expect(w.invoices.autoTopUpCharges).toHaveLength(1);
  });

  /** @scenario "Two checks at once charge once" */
  it("charges once when two checks run at the same time", async () => {
    const { service, turnOn, invoices } = world();
    await turnOn();

    await Promise.all([
      service.check({ organizationId: ORG }),
      service.check({ organizationId: ORG }),
    ]);

    expect(new Set(invoices.autoTopUpCharges.map((charge) => charge.idempotencyKey)).size).toBe(1);
  });

  /** @scenario "A top-up still waiting to be recorded starts no second charge" */
  it("starts no second charge while an attempt is in flight", async () => {
    const { service, turnOn, invoices, store } = world();
    await turnOn();
    invoices.chargeNextAutoTopUp("no_answer");
    await service.check({ organizationId: ORG });

    await service.check({ organizationId: ORG });

    expect(store.autoTopUpAttempts).toHaveLength(1);
  });

  /** @scenario "No answer from Stripe is driven again with the same keys" */
  it("drives an attempt Stripe did not answer again with the same key", async () => {
    const { service, turnOn, invoices, store, recorded } = world();
    await turnOn();
    invoices.chargeNextAutoTopUp("no_answer");
    await service.check({ organizationId: ORG });

    await service.check({ organizationId: ORG });

    const keys = invoices.autoTopUpCharges.map((charge) => charge.idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(store.autoTopUpAttempts.map((attempt) => attempt.status)).toEqual(["paid"]);
    expect(recorded).toHaveLength(1);
  });

  /** @scenario "A top-up that would pass the monthly limit is not charged and mailed once" */
  it("charges nothing past the monthly limit and mails the admins once that month", async () => {
    const { service, turnOn, invoices, mails, advance } = world();
    await turnOn({ autoTopUpMonthlyLimitUsdCents: 5000 });
    await service.check({ organizationId: ORG });
    await service.check({ organizationId: ORG });

    await service.check({ organizationId: ORG });
    await service.check({ organizationId: ORG });

    expect(invoices.autoTopUpCharges).toHaveLength(2);
    expect(mails.map((mail) => mail.email.kind)).toEqual(["limit_reached"]);
    expect(mails[0]?.email).toMatchObject({
      monthlyLimitUsd: "$50.00",
      resumesOn: "1 January 2027",
    });

    advance({ hours: 24 * 20 });
    await service.check({ organizationId: ORG });
    expect(invoices.autoTopUpCharges).toHaveLength(3);
  });

  /** @scenario "A sixth top-up in one day is not charged" */
  it("makes at most five top-ups in a UTC day and tells ops when the fifth is charged", async () => {
    const { service, turnOn, invoices, alerts } = world();
    await turnOn({ autoTopUpMonthlyLimitUsdCents: 1_000_000 });

    for (let check = 0; check < 6; check++) await service.check({ organizationId: ORG });

    expect(invoices.autoTopUpCharges).toHaveLength(5);
    expect(alerts.filter((alert) => alert.event === "auto_top_up_daily_max")).toHaveLength(1);
  });

  /** @scenario "Nothing is charged while the flag is off" */
  it("charges nothing while the flag is off and resumes when it is on again", async () => {
    const { service, turnOn, invoices, state } = world({ released: false });
    await turnOn();

    await service.check({ organizationId: ORG });
    expect(invoices.autoTopUpCharges).toHaveLength(0);

    state.released = true;
    await service.check({ organizationId: ORG });
    expect(invoices.autoTopUpCharges).toHaveLength(1);
  });

  /** @scenario "A monthly limit email that could not be sent goes on a later check" */
  it("sends the limit email on a later check when the first send failed", async () => {
    const { service, turnOn, mails, state } = world();
    await turnOn({ autoTopUpMonthlyLimitUsdCents: 2500 });
    await service.check({ organizationId: ORG });
    state.mailFailures = 1;

    await service.check({ organizationId: ORG });
    expect(mails).toEqual([]);
    await service.check({ organizationId: ORG });
    await service.check({ organizationId: ORG });

    expect(mails.map((mail) => mail.email.kind)).toEqual(["limit_reached"]);
  });

  /** @scenario "A top-up paid in the next month counts in the month its credit lands" */
  it("counts a top-up paid on its page in the month it was paid, not the month it started", async () => {
    const w = world();
    w.state.now = Temporal.Instant.from("2026-12-31T23:00:00Z");
    await w.turnOn({ autoTopUpMonthlyLimitUsdCents: 2500 });
    w.invoices.chargeNextAutoTopUp("needs_confirmation");
    await w.service.check({ organizationId: ORG });
    w.advance({ hours: 2 });
    await paidOnPage({ world: w, index: 0 });

    await w.service.check({ organizationId: ORG });

    expect(w.invoices.autoTopUpCharges).toHaveLength(1);
    expect(w.mails.at(-1)?.email).toMatchObject({ kind: "limit_reached" });
  });

  /** @scenario "The sweep sends no payment request while the flag is off" */
  it("leaves an unanswered charge alone on the sweep while the flag is off", async () => {
    const { service, turnOn, invoices, state, advance } = world();
    await turnOn();
    invoices.chargeNextAutoTopUp("no_answer");
    await service.check({ organizationId: ORG });
    state.released = false;
    advance({ minutes: 2 });

    await service.sweep();

    expect(invoices.autoTopUpCharges).toHaveLength(1);
    state.released = true;
    await service.sweep();
    expect(invoices.autoTopUpCharges).toHaveLength(2);
  });

  /** @scenario "A charge unanswered past Stripe's replay window is never sent again" */
  it("stops replaying a charge after a day without an answer, holds the slot and tells ops once", async () => {
    const { service, turnOn, invoices, store, alerts, advance } = world();
    await turnOn();
    invoices.chargeNextAutoTopUp("no_answer");
    await service.check({ organizationId: ORG });
    advance({ hours: 23 });

    await service.sweep();
    await service.sweep();
    await service.check({ organizationId: ORG });

    expect(invoices.autoTopUpCharges).toHaveLength(1);
    expect(store.autoTopUpAttempts).toMatchObject([
      { status: "charging", failureCode: "no_answer" },
    ]);
    expect(alerts.filter((alert) => alert.event === "auto_top_up_unanswered")).toHaveLength(1);
  });
});
