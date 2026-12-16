/**
 * The Instant Evals metered price on a Growth subscription: provisioned per
 * Stripe mode by hand, so the interesting case is the window where the name
 * resolves to nothing and a checkout still has to work.
 * @see modules/instant-eval/specs/instant-eval-billing.feature
 * @see enterprise/modules/billing/specs/euro-usage-prices.feature
 */

import { describe, expect, it } from "vitest";

import {
  createCheckoutLineItems,
  GROWTH_INSTANT_EVAL_PRICE_NAMES,
  GROWTH_PII_REDACTION_PRICE_NAMES,
  isGrowthInstantEvalPriceProvisioned,
  pickGrowthInstantEvalPriceId,
  type StripePriceMap,
  usagePriceNames,
} from "../index.ts";

const prices = {
  GROWTH_SEAT_EUR_ANNUAL: "price_seat_eur_annual",
  GROWTH_SEAT_EUR_MONTHLY: "price_seat_eur_monthly",
  GROWTH_SEAT_USD_MONTHLY: "price_seat_usd_monthly",
  GROWTH_EVENTS_EUR_ANNUAL: "price_events_eur_annual",
  GROWTH_EVENTS_EUR_MONTHLY: "price_events_eur_monthly",
  GROWTH_EVENTS_USD_MONTHLY: "price_events_usd_monthly",
  GROWTH_INSTANT_EVAL_USD: "price_instant_eval_usd",
  GROWTH_INSTANT_EVAL_EUR: "price_instant_eval_eur",
} as StripePriceMap;

describe("given a Stripe mode where both currencies' Instant Evals prices are provisioned", () => {
  describe("when a Growth checkout in dollars is built", () => {
    /** @scenario "The meter is named langwatch_instant_eval_usd" */
    /** @scenario "A Growth checkout in dollars keeps the dollar Instant Evals and PII redaction prices" */
    it("carries the dollar Instant Evals item with no quantity, and no euro one", () => {
      const items = createCheckoutLineItems({
        coreMembers: 4,
        currency: "USD",
        interval: "monthly",
        prices,
      });

      expect(items).toEqual([
        { price: "price_seat_usd_monthly", quantity: 4 },
        { price: "price_events_usd_monthly" },
        // No quantity: Stripe aggregates the meter's own events.
        { price: "price_instant_eval_usd" },
      ]);
    });
  });

  describe("when a Growth checkout in euros is built", () => {
    /** @scenario "A Growth checkout in euros carries the euro Instant Evals and PII redaction prices" */
    it("carries the euro Instant Evals item with no quantity, and no dollar one", () => {
      const items = createCheckoutLineItems({
        coreMembers: 2,
        currency: "EUR",
        interval: "monthly",
        prices,
      });

      expect(items).toEqual([
        { price: "price_seat_eur_monthly", quantity: 2 },
        { price: "price_events_eur_monthly" },
        { price: "price_instant_eval_eur" },
      ]);
    });
  });

  describe("when an annual Growth checkout is built where only the monthly usage prices are mapped", () => {
    /** @scenario "An annual Growth checkout works where the annual usage prices are not provisioned" */
    it.each([
      ["USD", "price_seat_usd_annual", "price_events_usd_annual"],
      ["EUR", "price_seat_eur_annual", "price_events_eur_annual"],
    ] as const)("leaves the %s monthly usage lines off", (currency, seat, events) => {
      const items = createCheckoutLineItems({
        coreMembers: 2,
        currency,
        interval: "annual",
        prices: {
          ...prices,
          GROWTH_SEAT_USD_ANNUAL: "price_seat_usd_annual",
          GROWTH_EVENTS_USD_ANNUAL: "price_events_usd_annual",
        } as StripePriceMap,
      });

      expect(items).toEqual([{ price: seat, quantity: 2 }, { price: events }]);
    });
  });

  describe("when the price is asked for directly", () => {
    it("answers each currency with its own price, and reports the mode provisioned", () => {
      expect(pickGrowthInstantEvalPriceId({ currency: "USD", interval: "monthly", prices })).toBe(
        "price_instant_eval_usd",
      );
      expect(pickGrowthInstantEvalPriceId({ currency: "EUR", interval: "monthly", prices })).toBe(
        "price_instant_eval_eur",
      );
      expect(isGrowthInstantEvalPriceProvisioned({ prices })).toBe(true);
    });
  });
});

describe("given a Stripe mode that maps only the dollar Instant Evals price", () => {
  const { GROWTH_INSTANT_EVAL_EUR: _unmapped, ...dollarsOnly } = prices;

  describe("when a Growth checkout in euros is built", () => {
    /** @scenario "A Growth checkout in euros works where the euro usage prices are not provisioned" */
    it("carries the seat and events items only", () => {
      const items = createCheckoutLineItems({
        coreMembers: 2,
        currency: "EUR",
        interval: "annual",
        prices: dollarsOnly as StripePriceMap,
      });

      expect(items).toEqual([
        { price: "price_seat_eur_annual", quantity: 2 },
        { price: "price_events_eur_annual" },
      ]);
    });
  });

  describe("when the euro price is asked for directly", () => {
    it("answers nothing rather than the dollar price", () => {
      expect(
        pickGrowthInstantEvalPriceId({
          currency: "EUR",
          interval: "monthly",
          prices: dollarsOnly as StripePriceMap,
        }),
      ).toBeUndefined();
    });
  });
});

describe("given a Stripe mode where the annual usage prices are provisioned in both currencies", () => {
  const annualPrices = {
    GROWTH_SEAT_USD_ANNUAL: "price_seat_usd_annual",
    GROWTH_SEAT_EUR_ANNUAL: "price_seat_eur_annual",
    GROWTH_EVENTS_USD_ANNUAL: "price_events_usd_annual",
    GROWTH_EVENTS_EUR_ANNUAL: "price_events_eur_annual",
    GROWTH_INSTANT_EVAL_USD: "price_instant_eval_usd",
    GROWTH_INSTANT_EVAL_EUR: "price_instant_eval_eur",
    GROWTH_PII_REDACTION_USD: "price_pii_redaction_usd",
    GROWTH_PII_REDACTION_EUR: "price_pii_redaction_eur",
    GROWTH_INSTANT_EVAL_USD_ANNUAL: "price_instant_eval_usd_annual",
    GROWTH_INSTANT_EVAL_EUR_ANNUAL: "price_instant_eval_eur_annual",
    GROWTH_PII_REDACTION_USD_ANNUAL: "price_pii_redaction_usd_annual",
    GROWTH_PII_REDACTION_EUR_ANNUAL: "price_pii_redaction_eur_annual",
  } as StripePriceMap;

  describe("when an annual Growth checkout is built", () => {
    /** @scenario "An annual Growth checkout carries the annual Instant Evals and PII redaction prices" */
    it.each([
      ["USD", "usd"],
      ["EUR", "eur"],
    ] as const)(
      "carries the %s annual usage lines with no quantity, and no monthly one",
      (currency, c) => {
        const items = createCheckoutLineItems({
          coreMembers: 3,
          currency,
          interval: "annual",
          prices: annualPrices,
        });

        expect(items).toEqual([
          { price: `price_seat_${c}_annual`, quantity: 3 },
          { price: `price_events_${c}_annual` },
          { price: `price_instant_eval_${c}_annual` },
          { price: `price_pii_redaction_${c}_annual` },
        ]);
      },
    );
  });

  describe("when the monthly report asks which prices carry each usage meter", () => {
    /** @scenario "A line on an annual usage price counts as the meter's price" */
    it("names the annual prices in both currencies beside the monthly ones", () => {
      expect(usagePriceNames(GROWTH_INSTANT_EVAL_PRICE_NAMES)).toEqual([
        "GROWTH_INSTANT_EVAL_USD",
        "GROWTH_INSTANT_EVAL_EUR",
        "GROWTH_INSTANT_EVAL_USD_ANNUAL",
        "GROWTH_INSTANT_EVAL_EUR_ANNUAL",
      ]);
      expect(usagePriceNames(GROWTH_PII_REDACTION_PRICE_NAMES)).toEqual([
        "GROWTH_PII_REDACTION_USD",
        "GROWTH_PII_REDACTION_EUR",
        "GROWTH_PII_REDACTION_USD_ANNUAL",
        "GROWTH_PII_REDACTION_EUR_ANNUAL",
      ]);
    });
  });
});
