/**
 * The currency a usage price is quoted in, and the price in it.
 * @see modules/data-privacy/specs/pii-redaction-level-picker.feature
 */
import { describe, expect, it } from "vitest";

import { needsDetectedCurrency, usageCurrencyOf, usagePriceIn } from "../index.ts";

const answered = <Data>(data: Data) => ({ isLoading: false, data });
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
    expect(usageCurrencyOf({ mayReadPlan: true, plan: answered({ type }), detected })).toBe(quotes);
  });

  /** @scenario "The price currency is the subscription's, else the one detected for the reader" */
  it("quotes the detected currency to a reader who may not read the plan", () => {
    const detected = answered({ currency: "EUR" } as const);
    expect(usageCurrencyOf({ mayReadPlan: false, plan: FAILED, detected })).toBe("EUR");
  });

  /** @scenario "The price currency is the subscription's, else the one detected for the reader" */
  it.each([
    { plan: LOADING, detected: FAILED, reads: "loading" },
    { plan: FAILED, detected: FAILED, reads: "unknown" },
    { plan: answered({ type: "FREE" }), detected: LOADING, reads: "loading" },
    { plan: answered({ type: "FREE" }), detected: FAILED, reads: "unknown" },
  ])("quotes no currency, $reads, before an answer", ({ plan, detected, reads }) => {
    expect(usageCurrencyOf({ mayReadPlan: true, plan, detected })).toBe(reads);
  });
});

describe("needsDetectedCurrency()", () => {
  /** @scenario "The price currency is the subscription's, else the one detected for the reader" */
  it("asks for the reader's currency only once the plan names none", () => {
    expect(needsDetectedCurrency({ mayReadPlan: true, plan: LOADING })).toBe(false);
    const growth = answered({ type: "GROWTH_SEAT_USD_MONTHLY" });
    expect(needsDetectedCurrency({ mayReadPlan: true, plan: growth })).toBe(false);
    expect(needsDetectedCurrency({ mayReadPlan: true, plan: answered({ type: "FREE" }) })).toBe(
      true,
    );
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
