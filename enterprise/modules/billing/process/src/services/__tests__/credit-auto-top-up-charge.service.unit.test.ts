/**
 * @vitest-environment node
 * Auto top-up (ADR-253): every way a charge fails, never retried.
 * @see enterprise/modules/billing/specs/credits-auto-top-up.feature
 */
import { describe, expect, it } from "vitest";

import { ORG, world, paidOnPage } from "./credit-auto-top-up.fixture.ts";

describe("a failed charge is never retried", () => {
  /** @scenario "A declined top-up turns auto top-up off" */
  it("voids the invoice, turns auto top-up off, detaches the card and mails once", async () => {
    const { service, turnOn, invoices, payments, store, mails, alerts } = world();
    await turnOn();
    invoices.chargeNextAutoTopUp("declined");

    await service.check({ organizationId: ORG });
    await service.check({ organizationId: ORG });

    expect(invoices.voided).toEqual(["in_memory_topup_1"]);
    expect(invoices.autoTopUpCharges).toHaveLength(1);
    expect(store.autoTopUpAgreements[0]).toMatchObject({ status: "ended", endReason: "declined" });
    expect(payments.detachedCards).toEqual(["pm_visa"]);
    expect(mails.map((mail) => mail.email)).toEqual([
      expect.objectContaining({ kind: "turned_off", reason: "declined", charge: "$25.00" }),
    ]);
    expect(alerts.at(-1)).toMatchObject({ event: "auto_top_up_off", reason: "insufficient_funds" });
  });

  it("turns off without charging when Stripe cannot place the customer for tax", async () => {
    const { service, turnOn, invoices, store, recorded } = world();
    await turnOn();
    invoices.chargeNextAutoTopUp("not_taxable");

    await service.check({ organizationId: ORG });

    expect(invoices.deletedDrafts).toEqual(["in_memory_topup_1"]);
    expect(recorded).toHaveLength(0);
    expect(store.autoTopUpAgreements[0]).toMatchObject({
      status: "ended",
      endReason: "not_chargeable",
    });
  });

  /** @scenario "A top-up that cannot be charged as agreed turns auto top-up off without trying the card" */
  it("voids an invoice Stripe would charge more than agreed and says the card was not tried", async () => {
    const { service, turnOn, invoices, store, recorded, mails } = world();
    await turnOn();
    invoices.chargeNextAutoTopUp("not_chargeable");

    await service.check({ organizationId: ORG });
    await service.check({ organizationId: ORG });

    expect(invoices.voided).toEqual(["in_memory_topup_1"]);
    expect(invoices.autoTopUpCharges).toHaveLength(1);
    expect(recorded).toHaveLength(0);
    expect(store.autoTopUpAgreements[0]).toMatchObject({
      status: "ended",
      endReason: "not_chargeable",
    });
    expect(mails.map((mail) => mail.email)).toEqual([
      expect.objectContaining({ kind: "turned_off", reason: "not_chargeable" }),
    ]);
  });

  /** @scenario "A bank asking for the cardholder pauses auto top-up with a pay link" */
  it("pauses and mails the invoice's page when the bank asks for the cardholder", async () => {
    const { service, turnOn, invoices, store, mails } = world();
    await turnOn();
    invoices.chargeNextAutoTopUp("needs_confirmation");

    await service.check({ organizationId: ORG });
    await service.check({ organizationId: ORG });

    expect(invoices.autoTopUpCharges).toHaveLength(1);
    expect(store.autoTopUpAgreements[0]?.status).toBe("paused");
    expect(mails.map((mail) => mail.email)).toEqual([
      expect.objectContaining({
        kind: "confirm_payment",
        actionUrl: "https://invoice.memory.test/in_memory_topup_1",
        confirmBy: "22 December 2026",
      }),
    ]);
  });

  /** @scenario "A paused top-up paid on its page turns auto top-up back on" */
  it("records the purchase and turns back on when the waiting invoice is paid", async () => {
    const { service, turnOn, invoices, store, recorded } = world();
    await turnOn();
    invoices.chargeNextAutoTopUp("needs_confirmation");
    await service.check({ organizationId: ORG });
    const [attempt] = store.autoTopUpAttempts;

    const outcome = await service.topUpInvoicePaid({
      eventId: "evt_paid",
      invoiceId: "in_memory_topup_1",
      paymentIntentId: "pi_memory_topup_1",
      metadata: {
        purpose: "langwatch_credits_auto_top_up",
        organizationId: ORG,
        agreementId: attempt!.agreementId,
        attemptId: attempt!.id,
        amountUsdCents: "2500",
        chargedAmountMinor: "2500",
        chargedCurrency: "USD",
      },
    });

    expect(outcome).toBe("handled");
    expect(recorded).toHaveLength(1);
    expect(store.autoTopUpAgreements[0]).toMatchObject({ status: "on", inFlightAttemptId: null });
    expect(store.autoTopUpAttempts[0]?.status).toBe("paid");
  });

  /** @scenario "The paid answer and invoice.paid record one purchase" */
  it("hands one invoice to the recorder however often its paid event arrives", async () => {
    const { service, turnOn, store, recorded } = world();
    await turnOn();
    await service.check({ organizationId: ORG });
    const [attempt] = store.autoTopUpAttempts;
    const paid = () =>
      service.topUpInvoicePaid({
        eventId: "evt_paid",
        invoiceId: "in_memory_topup_1",
        paymentIntentId: "pi_memory_topup_1",
        metadata: {
          purpose: "langwatch_credits_auto_top_up",
          organizationId: ORG,
          agreementId: attempt!.agreementId,
          attemptId: attempt!.id,
          amountUsdCents: "2500",
          chargedAmountMinor: "2500",
          chargedCurrency: "USD",
        },
      });

    await paid();
    await paid();

    expect(new Set(recorded.map((input) => input.stripeInvoiceId))).toEqual(
      new Set(["in_memory_topup_1"]),
    );
    expect(store.autoTopUpAgreements[0]?.inFlightAttemptId).toBeNull();
  });

  /** @scenario "A paused top-up unpaid for 7 days is voided and turned off" */
  it("voids a top-up unconfirmed for 7 days and turns auto top-up off", async () => {
    const { service, turnOn, invoices, store, mails, advance } = world();
    await turnOn();
    invoices.chargeNextAutoTopUp("needs_confirmation");
    await service.check({ organizationId: ORG });

    advance({ hours: 24 * 6 });
    await service.sweep();
    expect(store.autoTopUpAgreements[0]?.status).toBe("paused");

    advance({ hours: 24 + 1 });
    await service.sweep();
    expect(invoices.voided).toEqual(["in_memory_topup_1"]);
    expect(store.autoTopUpAgreements[0]).toMatchObject({
      status: "ended",
      endReason: "not_confirmed",
    });
    expect(mails.at(-1)?.email).toMatchObject({ kind: "turned_off", reason: "not_confirmed" });
  });

  /** @scenario "The sweep reaches every due agreement, however many it holds" */
  it("pages past a full page of held agreements to void a paused one", async () => {
    const { service, turnOn, invoices, store, advance } = world();
    await turnOn();
    invoices.chargeNextAutoTopUp("needs_confirmation");
    await service.check({ organizationId: ORG });
    // The paused one sorts after a full page of agreements whose charge Stripe never answered.
    const paused = { ...store.autoTopUpAgreements[0]!, id: "autotopup_zpaused" };
    store.autoTopUpAgreements[0] = paused;
    store.autoTopUpAttempts[0] = { ...store.autoTopUpAttempts[0]!, agreementId: paused.id };
    for (let index = 0; index < 500; index++) {
      const organizationId = `organization_held_${index}`;
      const attemptId = `autotopupattempt_held_${index}`;
      store.autoTopUpAgreements.push({
        ...paused,
        id: `autotopup_0held${String(index).padStart(4, "0")}`,
        organizationId,
        stripeCheckoutSessionId: `cs_held_${index}`,
        status: "on",
        pausedAt: null,
        confirmMailPending: false,
        inFlightAttemptId: attemptId,
      });
      store.autoTopUpAttempts.push({
        ...store.autoTopUpAttempts[0]!,
        id: attemptId,
        organizationId,
        status: "charging",
        stripeInvoiceId: null,
        failureCode: "no_answer",
      });
    }
    advance({ hours: 24 * 8 });

    await service.sweep();

    const held = store.autoTopUpAgreements.filter((row) => row.id.startsWith("autotopup_0held"));
    expect(held.every((row) => row.inFlightAttemptId !== null)).toBe(true);
    expect(invoices.voided).toEqual(["in_memory_topup_1"]);
    expect(store.autoTopUpAttempts[0]?.status).toBe("voided");
    expect(store.autoTopUpAgreements[0]).toMatchObject({
      status: "ended",
      endReason: "not_confirmed",
    });
  });

  it("drives an unanswered attempt from the sweep when no spend comes", async () => {
    const { service, turnOn, invoices, store, advance } = world();
    await turnOn();
    invoices.chargeNextAutoTopUp("no_answer");
    await service.check({ organizationId: ORG });

    advance({ minutes: 2 });
    await service.sweep();

    expect(store.autoTopUpAttempts.map((attempt) => attempt.status)).toEqual(["paid"]);
  });

  /** @scenario "A decline whose turn-off failed is finished, never charged again" */
  it("finishes turning off a declined agreement on the sweep instead of freeing its slot", async () => {
    const { service, turnOn, invoices, store, failOnce, advance } = world();
    await turnOn();
    invoices.chargeNextAutoTopUp("declined");
    failOnce("end");
    await expect(service.check({ organizationId: ORG })).rejects.toThrow("end failed");
    advance({ minutes: 2 });

    await service.sweep();
    await service.check({ organizationId: ORG });

    expect(invoices.autoTopUpCharges).toHaveLength(1);
    expect(store.autoTopUpAgreements[0]).toMatchObject({ status: "ended", endReason: "declined" });
  });

  /** @scenario "A late payment of an earlier top-up leaves a newer pause in place" */
  it("keeps the pause of a newer top-up when an earlier top-up's payment arrives again", async () => {
    const w = world();
    await w.turnOn();
    w.invoices.chargeNextAutoTopUp("needs_confirmation");
    await w.service.check({ organizationId: ORG });
    await paidOnPage({ world: w, index: 0 });
    w.invoices.chargeNextAutoTopUp("needs_confirmation");
    await w.service.check({ organizationId: ORG });

    await paidOnPage({ world: w, index: 0 });

    const newer = w.store.autoTopUpAttempts[1];
    expect(w.store.autoTopUpAgreements[0]).toMatchObject({
      status: "paused",
      inFlightAttemptId: newer?.id,
    });
  });

  /** @scenario "A reversed top-up whose turn-off failed blocks the next charge until it ends" */
  it("keeps the slot until a reversed top-up's turn-off succeeds, then ends without charging again", async () => {
    const { service, turnOn, invoices, store, state, failOnce } = world();
    await turnOn();
    state.recordedAs = { reversal: "refunded" };
    failOnce("end");
    await expect(service.check({ organizationId: ORG })).rejects.toThrow("end failed");

    await service.check({ organizationId: ORG });

    expect(invoices.autoTopUpCharges).toHaveLength(1);
    expect(store.autoTopUpAgreements[0]).toMatchObject({ status: "ended", endReason: "refunded" });
  });

  /** @scenario "A charge answered after a turn-off voids its invoice and mails nobody" */
  it("voids the invoice and sends no pay link when the agreement ended while the charge ran", async () => {
    const { service, turnOn, invoices, store, mails, missOnce } = world();
    await turnOn();
    invoices.chargeNextAutoTopUp("needs_confirmation");
    missOnce("pauseForConfirmation");

    await service.check({ organizationId: ORG });

    expect(invoices.voided).toEqual(["in_memory_topup_1"]);
    expect(store.autoTopUpAttempts[0]?.status).toBe("voided");
    expect(mails).toEqual([]);
  });

  /** @scenario "A top-up paid before its pause is written stays paid and on" */
  it("leaves a top-up paid on its page before the pause on, unvoided and unmailed", async () => {
    const w = world();
    await w.turnOn();
    w.invoices.chargeNextAutoTopUp("needs_confirmation");
    w.beforeOnce("pauseForConfirmation", () => paidOnPage({ world: w, index: 0 }));

    await w.service.check({ organizationId: ORG });

    expect(w.invoices.voided).toEqual([]);
    expect(w.store.autoTopUpAttempts[0]?.status).toBe("paid");
    expect(w.store.autoTopUpAgreements[0]).toMatchObject({ status: "on", inFlightAttemptId: null });
    expect(w.mails).toEqual([]);
  });

  /** @scenario "A pause that failed to be written is written by the sweep" */
  it("asks the same charge again on the sweep and pauses once with one pay link", async () => {
    const { service, turnOn, invoices, store, mails, failOnce, advance } = world();
    await turnOn();
    invoices.chargeNextAutoTopUp("needs_confirmation");
    failOnce("pauseForConfirmation");
    await expect(service.check({ organizationId: ORG })).rejects.toThrow(
      "pauseForConfirmation failed",
    );
    expect(store.autoTopUpAttempts[0]?.status).toBe("charging");

    advance({ minutes: 2 });
    await service.sweep();

    const keys = invoices.autoTopUpCharges.map((charge) => charge.idempotencyKey);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(store.autoTopUpAgreements[0]?.status).toBe("paused");
    expect(store.autoTopUpAttempts[0]?.status).toBe("needs_confirmation");
    expect(mails.map((mail) => mail.email.kind)).toEqual(["confirm_payment"]);
  });

  /** @scenario "A top-up already refunded when recorded turns auto top-up off" */
  it("turns off when the paid top-up is recorded already refunded", async () => {
    const { service, turnOn, store, state } = world();
    await turnOn();
    state.recordedAs = { reversal: "refunded" };

    await service.check({ organizationId: ORG });

    expect(store.autoTopUpAgreements[0]).toMatchObject({ status: "ended", endReason: "refunded" });
  });
});
