/**
 * The currency a usage price is quoted in, and the price in it.
 * @see modules/data-privacy/specs/pii-redaction-level-picker.feature
 */
import { describe, expect, it } from "vitest";

import {
  needsBilledCurrency,
  needsDetectedCurrency,
  usageCurrencyOf,
  usagePriceIn,
} from "../index.ts";

const answered = <const Data>(data: Data) => ({ isLoading: false, data });
const LOADING = { isLoading: true };
const FAILED = { isLoading: false };

describe("usageCurrencyOf()", () => {
  /** @scenario "The price currency is the subscription's, else the one detected for the reader" */
  it.each([
    { who: "a euro subscription", type: "GROWTH_SEAT_EUR_MONTHLY", country: "USD", quotes: "EUR" },
    { who: "a dollar subscription", type: "GROWTH_SEAT_USD_ANNUAL", country: "EUR", quotes: "USD" },
    { who: "no subscription, in a euro country", type: "FREE", country: "EUR", quotes: "EUR" },
    { who: "no subscription, elsewhere", type: "FREE", country: "USD", quotes: "USD" },
  ] as const)("quotes $quotes to $who", ({ type, country, quotes }) => {
    const detected = answered({ currency: country });
    const plan = answered({ type });
    expect(usageCurrencyOf({ mayReadPlan: true, plan, billed: FAILED, detected })).toBe(quotes);
  });

  /** @scenario "The price currency is the subscription's, else the one detected for the reader" */
  it("quotes the detected currency to a reader who may not read the plan", () => {
    const detected = answered({ currency: "EUR" } as const);
    const reads = { plan: FAILED, billed: FAILED, detected };
    expect(usageCurrencyOf({ mayReadPlan: false, ...reads })).toBe("EUR");
  });

  /** @scenario "The price currency is the subscription's, else the one detected for the reader" */
  it("keeps the plan's currency when a refresh fails", () => {
    const plan = { isLoading: false, isError: true, data: { type: "GROWTH_SEAT_EUR_MONTHLY" } };
    const reads = { plan, billed: FAILED, detected: FAILED };
    expect(usageCurrencyOf({ mayReadPlan: true, ...reads })).toBe("EUR");
  });

  /** @scenario "The price currency of a legacy or Enterprise plan is the one it is billed in" */
  it.each([
    { type: "ACCELERATE", billed: answered({ currency: "EUR" }), quotes: "EUR" },
    { type: "ENTERPRISE", billed: answered({ currency: "USD" }), quotes: "USD" },
    { type: "ENTERPRISE", billed: LOADING, quotes: "loading" },
    { type: "ENTERPRISE", billed: FAILED, quotes: "unknown" },
  ] as const)("quotes $quotes on $type, as billing answers", ({ type, billed, quotes }) => {
    const reads = { plan: answered({ type }), billed, detected: FAILED };
    expect(usageCurrencyOf({ mayReadPlan: true, ...reads })).toBe(quotes);
  });

  /** @scenario "The price currency of a legacy or Enterprise plan is the one it is billed in" */
  it("quotes the detected currency when billing knows none", () => {
    const billed = answered({ currency: null });
    const detected = answered({ currency: "EUR" } as const);
    const reads = { plan: answered({ type: "ENTERPRISE" }), billed, detected };
    expect(usageCurrencyOf({ mayReadPlan: true, ...reads })).toBe("EUR");
  });

  /** @scenario "The price currency is the subscription's, else the one detected for the reader" */
  it.each([
    { plan: LOADING, detected: FAILED, reads: "loading" },
    { plan: FAILED, detected: FAILED, reads: "unknown" },
    { plan: answered({ type: "FREE" }), detected: LOADING, reads: "loading" },
    { plan: answered({ type: "FREE" }), detected: FAILED, reads: "unknown" },
  ])("quotes no currency, $reads, before an answer", ({ plan, detected, reads }) => {
    expect(usageCurrencyOf({ mayReadPlan: true, plan, billed: FAILED, detected })).toBe(reads);
  });
});

describe("needsDetectedCurrency()", () => {
  /** @scenario "The price currency is the subscription's, else the one detected for the reader" */
  it("asks for the reader's currency only once the plan names none", () => {
    const asks = (plan: Parameters<typeof needsDetectedCurrency>[0]["plan"]) =>
      needsDetectedCurrency({ mayReadPlan: true, plan, billed: FAILED });
    expect(asks(LOADING)).toBe(false);
    expect(asks(answered({ type: "GROWTH_SEAT_USD_MONTHLY" }))).toBe(false);
    expect(asks(answered({ type: "ENTERPRISE" }))).toBe(false);
    expect(asks(answered({ type: "FREE" }))).toBe(true);
  });
});

describe("needsBilledCurrency()", () => {
  /** @scenario "The price currency of a legacy or Enterprise plan is the one it is billed in" */
  it.each([
    { type: "ENTERPRISE", asks: true },
    { type: "ACCELERATE", asks: true },
    { type: "FREE", asks: false },
    { type: "GROWTH_SEAT_EUR_MONTHLY", asks: false },
  ])("asks billing on $type: $asks", ({ type, asks }) => {
    expect(needsBilledCurrency({ mayReadPlan: true, plan: answered({ type }) })).toBe(asks);
    expect(needsBilledCurrency({ mayReadPlan: false, plan: answered({ type }) })).toBe(false);
  });
});

describe("usagePriceIn()", () => {
  /** @scenario "The euro price is 0.85 of the dollar rate" */
  it("reads the dollar price, and 0.85 of it in euros, unrounded", () => {
    expect(usagePriceIn({ usd: 0.5, currency: "USD" })).toBe("$0.50");
    expect(usagePriceIn({ usd: 1.25, currency: "USD" })).toBe("$1.25");
    expect(usagePriceIn({ usd: 0.5, currency: "EUR" })).toBe("€0.425");
    expect(usagePriceIn({ usd: 1, currency: "EUR" })).toBe("€0.85");
  });
});
