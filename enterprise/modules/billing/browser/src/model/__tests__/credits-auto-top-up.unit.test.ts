/**
 * What the Credits box and the Add credits dialog say about auto top-up (ADR-253).
 * Spec: enterprise/modules/billing/specs/credits-auto-top-up.feature and credits-screens.feature
 */
import type { AutoTopUpView, CreditPurchaseView } from "@langwatch/enterprise-billing-contract";
import { describe, expect, it } from "vitest";

import {
  autoTopUpBannerOf,
  autoTopUpDraftOf,
  autoTopUpFieldErrorsOf,
  autoTopUpRowOf,
  creditsChargeNote,
  showsRunningLow,
} from "../credits-auto-top-up.ts";
import { creditPurchaseRow, creditsPromiseOf } from "../credits-box.ts";

const NOON_9_DEC_2026 = Date.UTC(2026, 11, 9, 12);

function view(overrides: Partial<AutoTopUpView> = {}): AutoTopUpView {
  return {
    offered: true,
    status: "on",
    amountUsd: 25,
    charge: { currency: "USD", amountMinor: 2500 },
    thresholdUsd: 5,
    monthlyLimitUsd: 100,
    chargedThisMonthUsd: 25,
    limitReached: false,
    limitResetsAt: null,
    card: { brand: "visa", last4: "4242" },
    endReason: null,
    endedAt: null,
    confirmUrl: null,
    ...overrides,
  };
}

const off = (overrides: Partial<AutoTopUpView> = {}) =>
  view({
    status: "off",
    endReason: "turned_off",
    endedAt: NOON_9_DEC_2026,
    chargedThisMonthUsd: 0,
    ...overrides,
  });

describe("autoTopUpRowOf", () => {
  /** @scenario "The Credits box shows the auto top-up and its state" */
  it("says an agreement that is on with its threshold, charge, limit, this month and card", () => {
    expect(autoTopUpRowOf({ autoTopUp: view(), canBuy: true })).toEqual({
      state: "On",
      tone: "good",
      detail:
        "Below $5, adds $25 of credits (charged $25 + VAT) · up to $100 a month · $25 used this month · Visa ending 4242",
      canTurnOff: true,
    });
  });

  it("shows a euro charge in euros while the credits stay in dollars", () => {
    const euro = view({ charge: { currency: "EUR", amountMinor: 2500 } });

    expect(autoTopUpRowOf({ autoTopUp: euro, canBuy: true })?.detail).toBe(
      "Below $5, adds $25 of credits (charged €25 + VAT) · up to $100 a month · $25 used this month · Visa ending 4242",
    );
  });

  it("says a paused agreement is paused, still with Turn off", () => {
    const row = autoTopUpRowOf({ autoTopUp: view({ status: "paused" }), canBuy: true });

    expect(row).toMatchObject({ state: "Paused", tone: "warning", canTurnOff: true });
  });

  it("offers no Turn off to someone who cannot buy", () => {
    expect(autoTopUpRowOf({ autoTopUp: view(), canBuy: false })?.canTurnOff).toBe(false);
  });

  it.each(["never", "off"] as const)(
    "says %s as Off, with how to turn it on, while it is offered",
    (status) => {
      const autoTopUp = status === "off" ? off() : view({ status: "never" });

      expect(autoTopUpRowOf({ autoTopUp, canBuy: true })).toEqual({
        state: "Off",
        tone: "neutral",
        detail: "Tick Auto top-up when you add credits to turn it on.",
        canTurnOff: false,
      });
    },
  );

  it("gives no hint to someone who cannot buy", () => {
    expect(autoTopUpRowOf({ autoTopUp: off(), canBuy: false })?.detail).toBeNull();
  });

  it("shows no row when it is not offered and was never on", () => {
    const never = view({ offered: false, status: "never" });

    expect(autoTopUpRowOf({ autoTopUp: never, canBuy: true })).toBeNull();
  });

  it("still says Off, without the hint, when it was on but is no longer offered", () => {
    expect(autoTopUpRowOf({ autoTopUp: off({ offered: false }), canBuy: true })).toMatchObject({
      state: "Off",
      detail: null,
    });
  });
});

describe("autoTopUpBannerOf", () => {
  /** @scenario "The Credits box shows a paused auto top-up with its pay link" */
  it("asks the buyer to confirm a paused top-up on the invoice's page", () => {
    const paused = view({ status: "paused", confirmUrl: "https://invoice.stripe.test/i/1" });

    expect(autoTopUpBannerOf({ autoTopUp: paused, canBuy: true })).toEqual({
      status: "warning",
      text: "Your bank asks you to confirm a $25 + VAT top-up. Auto top-up is paused until then.",
      action: { label: "Confirm payment", url: "https://invoice.stripe.test/i/1" },
    });
  });

  it("names the euro charge on a paused top-up, and gives no link to someone who cannot buy", () => {
    const paused = view({
      status: "paused",
      charge: { currency: "EUR", amountMinor: 2500 },
      confirmUrl: "https://invoice.stripe.test/i/1",
    });

    expect(autoTopUpBannerOf({ autoTopUp: paused, canBuy: false })).toMatchObject({
      text: "Your bank asks you to confirm a €25 + VAT top-up. Auto top-up is paused until then.",
      action: null,
    });
  });

  it("says a declined card turned it off, and how to turn it on again", () => {
    const declined = off({ endReason: "declined" });

    expect(autoTopUpBannerOf({ autoTopUp: declined, canBuy: true })).toEqual({
      status: "error",
      text: "Auto top-up is off: the card was declined. Add credits with Auto top-up ticked to turn it on again.",
      action: null,
    });
  });

  it("says a top-up that could not be charged as agreed turned it off without trying the card", () => {
    const notChargeable = off({ endReason: "not_chargeable" });

    expect(autoTopUpBannerOf({ autoTopUp: notChargeable, canBuy: true })?.text).toBe(
      "Auto top-up is off: the top-up could not be charged as agreed, so the card was not tried. Add credits with Auto top-up ticked to turn it on again.",
    );
  });

  it("says a payment nobody confirmed turned it off", () => {
    const unconfirmed = off({ endReason: "not_confirmed" });

    expect(autoTopUpBannerOf({ autoTopUp: unconfirmed, canBuy: true })?.text).toBe(
      "Auto top-up is off: the payment was not confirmed within 7 days. Add credits with Auto top-up ticked to turn it on again.",
    );
  });

  it("leaves out how to turn it on again when it is not offered", () => {
    const declined = off({ endReason: "declined", offered: false });

    expect(autoTopUpBannerOf({ autoTopUp: declined, canBuy: true })?.text).toBe(
      "Auto top-up is off: the card was declined.",
    );
  });

  it("says the monthly limit is reached and when top-ups resume, in UTC", () => {
    const reached = view({
      limitReached: true,
      limitResetsAt: Date.UTC(2027, 0, 1),
      chargedThisMonthUsd: 100,
    });

    expect(autoTopUpBannerOf({ autoTopUp: reached, canBuy: true })).toEqual({
      status: "info",
      text: "This month's auto top-up limit is reached; top-ups resume on 1 January (UTC).",
      action: null,
    });
  });

  it("keeps the reset day of the month the view was read in, shown after the 1st", () => {
    const december = view({ limitReached: true, limitResetsAt: Date.UTC(2027, 0, 1) });

    expect(autoTopUpBannerOf({ autoTopUp: december, canBuy: true })?.text).toContain(
      "resume on 1 January",
    );
  });

  it.each([
    ["on", view()],
    ["turned off", off()],
    ["replaced", off({ endReason: "replaced" })],
  ])("shows no banner when %s", (_name, autoTopUp) => {
    expect(autoTopUpBannerOf({ autoTopUp, canBuy: true })).toBeNull();
  });
});

describe("showsRunningLow", () => {
  it("hides Running low while auto top-up is on and under its limit", () => {
    expect(showsRunningLow({ runningLow: true, autoTopUp: view() })).toBe(false);
  });

  it.each([
    ["the limit is reached", view({ limitReached: true })],
    ["it is paused", view({ status: "paused" })],
    ["it is off", off()],
  ])("shows Running low when %s", (_name, autoTopUp) => {
    expect(showsRunningLow({ runningLow: true, autoTopUp })).toBe(true);
  });

  /** @scenario "Running low still shows while auto top-up's release flag is off" */
  it("shows Running low when an agreement is on but its release flag is off", () => {
    expect(showsRunningLow({ runningLow: true, autoTopUp: view({ offered: false }) })).toBe(true);
  });

  it("never shows it when the balance is not low", () => {
    expect(showsRunningLow({ runningLow: false, autoTopUp: off() })).toBe(false);
  });
});

describe("autoTopUpFieldErrorsOf", () => {
  it("passes the prefilled threshold and limit through as the request", () => {
    expect(autoTopUpFieldErrorsOf({ amountUsd: 25, threshold: "5", monthlyLimit: "100" })).toEqual({
      threshold: null,
      monthlyLimit: null,
      request: { thresholdUsd: 5, monthlyLimitUsd: 100 },
    });
  });

  it("names the range of a threshold above the amount", () => {
    expect(autoTopUpFieldErrorsOf({ amountUsd: 25, threshold: "30", monthlyLimit: "100" })).toEqual(
      {
        threshold: "Enter an amount from $5 up to $25.",
        monthlyLimit: null,
        request: null,
      },
    );
  });

  it("names the range of a limit below the amount, and of one that is not a number", () => {
    expect(
      autoTopUpFieldErrorsOf({ amountUsd: 25, threshold: "5", monthlyLimit: "20" }).monthlyLimit,
    ).toBe("Enter a monthly limit from $25 up to $50,000.");
    expect(
      autoTopUpFieldErrorsOf({ amountUsd: 25, threshold: "five", monthlyLimit: "" }),
    ).toMatchObject({
      threshold: "Enter an amount from $5 up to $25.",
      monthlyLimit: "Enter a monthly limit from $25 up to $50,000.",
    });
  });
});

describe("creditsChargeNote", () => {
  it("says charged once when auto top-up is unticked", () => {
    expect(creditsChargeNote({ amountUsd: 25, currency: "USD", autoTopUp: false })).toBe(
      "Adds $25.00 of credits, charged $25.00 + VAT once, receipt by email.",
    );
  });

  it("says charged now, and leaves the top-ups to the terms, when it is ticked", () => {
    const note = creditsChargeNote({ amountUsd: 25, currency: "EUR", autoTopUp: true });

    expect(note).toBe("Adds $25.00 of credits, charged €25.00 + VAT now, receipt by email.");
    expect(note).not.toContain("once");
  });
});

describe("creditsPromiseOf", () => {
  it("stops saying charged once while auto top-up is on", () => {
    expect(creditsPromiseOf({ strict: true, models: false, autoTopUpOn: true })).toBe(
      "Prepaid credits pay for Strict PII checks first. From $10, with a VAT receipt for every charge.",
    );
    expect(creditsPromiseOf({ strict: true, models: false })).toContain(
      "charged once with a VAT receipt",
    );
  });
});

describe("creditPurchaseRow", () => {
  const purchase: CreditPurchaseView = {
    id: "p-auto",
    amountUsd: 25,
    chargedAmountMinor: 2500,
    chargedCurrency: "USD",
    purchasedAt: NOON_9_DEC_2026,
    expiresAt: NOON_9_DEC_2026 + 365 * 86_400_000,
    remainingUsd: 25,
    status: "active",
    checkoutSessionId: "in_auto",
    source: "auto_top_up",
  };

  /** @scenario "The Credits box shows the auto top-up and its state" */
  it("tags an auto top-up purchase and keeps the built row", () => {
    expect(creditPurchaseRow(purchase)).toMatchObject({
      title: "Bought 9 Dec 2026",
      tag: "Auto top-up",
      value: "$25.00 of $25.00 left",
    });
  });

  it("tags no bought purchase", () => {
    expect(creditPurchaseRow({ ...purchase, source: "purchase" }).tag).toBeNull();
  });
});

describe("autoTopUpDraftOf in euros", () => {
  it.each([10, 25, 50, 100, 37.5])("charges €%s + VAT for the same number of dollars", (amount) => {
    const draft = autoTopUpDraftOf({
      amountUsd: amount,
      currency: "EUR",
      threshold: "5",
      typedLimit: "200",
    });
    const euros = new Intl.NumberFormat("en-IE", {
      style: "currency",
      currency: "EUR",
      minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
    }).format(amount);

    expect(draft.request).toEqual({ thresholdUsd: 5, monthlyLimitUsd: 200 });
    const dollars = euros.replace("€", "$");
    expect(draft.terms).toContain(`with ${euros} + VAT for ${dollars} of credits`);
    expect(draft.terms).toContain("below $5,");
    expect(draft.terms).toContain("up to $200 of credits a month");
    expect(creditsChargeNote({ amountUsd: amount, currency: "EUR", autoTopUp: true })).toContain(
      `charged €${amount.toFixed(2)} + VAT now`,
    );
  });
});
