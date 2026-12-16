/**
 * @vitest-environment node
 * Auto top-up (ADR-253): the agreement a paid checkout records, the charge a spend under the
 * threshold makes, the limits that stop it, and every way a charge fails without a retry.
 * @see enterprise/modules/billing/specs/credits-auto-top-up.feature
 */
import { Temporal, type Instant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { MemoryStripeInvoicesChannel } from "../../channels/memory/memory.stripe-invoices.channel.ts";
import { MemoryStripePaymentsChannel } from "../../channels/memory/memory.stripe-payments.channel.ts";
import type { CreditAutoTopUpRepository } from "../../repositories/credit-auto-top-up.repository.ts";
import { MemoryBillingStore } from "../../repositories/memory/memory.billing.store.ts";
import { MemoryCreditAutoTopUpRepository } from "../../repositories/memory/memory.credit-auto-top-up.repository.ts";
import { autoTopUpInvoiceMetadataOf } from "../../rules/credit-auto-top-up.rules.ts";
import type { CreditCheckoutMetadata } from "../../rules/credit-checkout.rules.ts";
import type { CreditsPaymentAlert } from "../billing-usage-notice.service.ts";
import type { AutoTopUpMail } from "../credit-auto-top-up-notice.service.ts";
import {
  CreditAutoTopUpService,
  type AutoTopUpRecorded,
  type AutoTopUpRecordInput,
} from "../credit-auto-top-up.service.ts";

const ORG = "org_acme";
const CUSTOMER = "cus_acme";
const NANO_PER_USD = 1_000_000_000;
const START = Temporal.Instant.from("2026-12-15T10:00:00Z");

const CHECKOUT: CreditCheckoutMetadata = {
  purpose: "langwatch_credits",
  organizationId: ORG,
  amountUsdCents: 2500,
  chargedAmountMinor: 2500,
  chargedCurrency: "USD",
  returnTo: "billing",
  purchasedByUserId: "user_ana",
  autoTopUpThresholdUsdCents: 500,
  autoTopUpMonthlyLimitUsdCents: 10_000,
  autoTopUpTermsVersion: "2026-12-15",
};

function world({
  released = true,
  balanceUsd = 4.2,
}: { released?: boolean; balanceUsd?: number | null } = {}) {
  const store = MemoryBillingStore.create();
  const repository = MemoryCreditAutoTopUpRepository.create(store);
  // The memory repository, with one write made to fail once, as a dropped connection would.
  const failing = new Set<keyof CreditAutoTopUpRepository>();
  const refusing = new Set<keyof CreditAutoTopUpRepository>();
  const before = new Map<keyof CreditAutoTopUpRepository, () => Promise<unknown>>();
  const agreements = new Proxy(repository, {
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      const first = before.get(property as keyof CreditAutoTopUpRepository);
      if (first) {
        before.delete(property as keyof CreditAutoTopUpRepository);
        return async (...args: unknown[]) => {
          await first();
          return value.apply(target, args);
        };
      }
      if (failing.delete(property as keyof CreditAutoTopUpRepository)) {
        return async () => {
          throw new Error(`${String(property)} failed`);
        };
      }
      if (refusing.delete(property as keyof CreditAutoTopUpRepository)) return async () => false;
      return value.bind(target);
    },
  });
  const failOnce = (write: keyof CreditAutoTopUpRepository) => failing.add(write);
  /** The next conditional write finds its row changed by someone else and answers false. */
  const missOnce = (write: keyof CreditAutoTopUpRepository) => refusing.add(write);
  /** Runs `step` just before the next call of `write`, as a racing delivery would. */
  const beforeOnce = (write: keyof CreditAutoTopUpRepository, step: () => Promise<unknown>) =>
    before.set(write, step);
  const invoices = MemoryStripeInvoicesChannel.create();
  const payments = MemoryStripePaymentsChannel.create();
  const recorded: AutoTopUpRecordInput[] = [];
  const mails: AutoTopUpMail[] = [];
  const alerts: CreditsPaymentAlert[] = [];
  const state = {
    released,
    balanceUsd,
    now: START as Instant,
    recordedAs: { reversal: "none" } as AutoTopUpRecorded,
    /** Balances the next reads answer, in order, before `balanceUsd` again. */
    balanceSequence: [] as number[],
    /** Emails the mailer refuses before it sends again. */
    mailFailures: 0,
  };
  const service = CreditAutoTopUpService.create({
    agreements,
    released: async () => state.released,
    balance: async () => {
      const usd = state.balanceSequence.shift() ?? state.balanceUsd;
      return { balanceNanoUsd: usd === null ? null : Math.round(usd * NANO_PER_USD) };
    },
    invoices,
    payments,
    recordTopUp: async (input) => {
      recorded.push(input);
      return state.recordedAs;
    },
    mail: async (mail) => {
      if (state.mailFailures > 0) {
        state.mailFailures--;
        throw new Error("mail refused");
      }
      mails.push(mail);
    },
    alerts: {
      sendSlackCreditsPayment: async (alert) => {
        alerts.push(alert);
      },
    },
    publicBaseUrl: "https://app.example.test",
    now: () => state.now,
  });
  payments.saveCard({
    paymentIntentId: "pi_checkout",
    card: { paymentMethodId: "pm_visa", brand: "visa", last4: "4242" },
  });
  const turnOn = (checkout: Partial<CreditCheckoutMetadata> = {}, session = "cs_1") =>
    service.agreementPaid({
      checkout: { ...CHECKOUT, ...checkout },
      checkoutSessionId: session,
      paymentIntentId: "pi_checkout",
      customerId: CUSTOMER,
    });
  const advance = (duration: Parameters<Instant["add"]>[0]) => {
    state.now = state.now.add(duration);
  };
  return {
    service,
    store,
    invoices,
    payments,
    recorded,
    mails,
    alerts,
    state,
    turnOn,
    advance,
    failOnce,
    missOnce,
    beforeOnce,
  };
}

/** The invoice.paid a top-up's page sends, for the store's attempt `index`. */
function paidOnPage({ world: { service, store }, index }: { world: World; index: number }) {
  const attempt = store.autoTopUpAttempts[index];
  if (!attempt) throw new Error(`no attempt ${index}`);
  return service.topUpInvoicePaid({
    eventId: `evt_paid_${index}`,
    invoiceId: attempt.stripeInvoiceId ?? "",
    paymentIntentId: null,
    metadata: autoTopUpInvoiceMetadataOf({ attempt }),
  });
}
type World = ReturnType<typeof world>;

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
        termsVersion: "2026-12-15",
        termsText: expect.stringContaining(
          "charges the card you pay with $25 + VAT for $25 of credits",
        ),
      }),
    ]);
    expect(alerts.map((alert) => alert.event)).toEqual(["auto_top_up_on"]);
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
    expect(store.autoTopUpAgreements[0]).toMatchObject({ status: "ended", endReason: "declined" });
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
    const { service, turnOn, store, advance } = world();
    await turnOn();
    const base = store.autoTopUpAgreements[0]!;
    for (let index = 0; index < 500; index++) {
      store.autoTopUpAgreements.push({
        ...base,
        id: `autotopup_0held${String(index).padStart(4, "0")}`,
        organizationId: `organization_held_${index}`,
        stripeCheckoutSessionId: `cs_held_${index}`,
        inFlightAttemptId: `autotopupattempt_held_${index}`,
      });
    }
    store.autoTopUpAgreements.push({
      ...base,
      id: "autotopup_zpaused",
      organizationId: "organization_paused",
      stripeCheckoutSessionId: "cs_paused",
      status: "paused",
      pausedAt: START,
    });
    advance({ hours: 24 * 8 });

    await service.sweep();

    expect(store.autoTopUpAgreements.at(-1)).toMatchObject({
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
