/**
 * What a credits purchase charges the card, and the credits wire shapes.
 * @see enterprise/modules/billing/specs/credits.feature
 */
import { describe, expect, it } from "vitest";

import {
  CREDIT_MAX_USD,
  CREDIT_MIN_USD,
  CreditAmountAboveMaximumError,
  CreditAmountBelowMinimumError,
  creditChargeMinorOf,
  creditPayerReadSchema,
  CreditsUnavailableError,
  creditsBuyInputSchema,
  Currency,
} from "../index.ts";

describe("creditChargeMinorOf", () => {
  /** @scenario "A euro buyer is charged at 0.85 euro per dollar" */
  it("charges $10 as 850 euro cents", () => {
    expect(creditChargeMinorOf({ amountUsd: 10, currency: Currency.EUR })).toBe(850);
  });

  it("charges every whole dollar in the range in integer euro cents", () => {
    for (let amountUsd = CREDIT_MIN_USD; amountUsd <= CREDIT_MAX_USD; amountUsd += 1) {
      const minor = creditChargeMinorOf({ amountUsd, currency: Currency.EUR });
      expect(Number.isInteger(minor)).toBe(true);
      expect(minor).toBe(amountUsd * 85);
    }
  });

  it("rounds a cent amount's euro charge to the nearest euro cent", () => {
    expect(creditChargeMinorOf({ amountUsd: 10.01, currency: Currency.EUR })).toBe(851);
    expect(creditChargeMinorOf({ amountUsd: 12.34, currency: Currency.EUR })).toBe(1049);
  });

  /** @scenario "A dollar buyer is charged the dollar amount" */
  it("charges $10 as 1000 cents", () => {
    expect(creditChargeMinorOf({ amountUsd: 10, currency: Currency.USD })).toBe(1000);
    expect(creditChargeMinorOf({ amountUsd: 0.1 + 0.2, currency: Currency.USD })).toBe(30);
  });
});

describe("credits errors", () => {
  it("names the limit each refusal broke", () => {
    const below = new CreditAmountBelowMinimumError({ amountUsd: 9.99 });
    expect(below.code).toBe("credit_amount_below_minimum");
    expect(below.httpStatus).toBe(422);
    expect(below.meta).toEqual({ amountUsd: 9.99, minimumUsd: 10 });

    const above = new CreditAmountAboveMaximumError({ amountUsd: 5000.01 });
    expect(above.code).toBe("credit_amount_above_maximum");
    expect(above.meta).toEqual({ amountUsd: 5000.01, maximumUsd: 5000 });

    const unavailable = new CreditsUnavailableError({ reason: "not_cloud" });
    expect(unavailable.code).toBe("credits_unavailable");
    expect(unavailable.httpStatus).toBe(403);
  });
});

describe("credits wire shapes", () => {
  it("leaves the purchase limits to billing so a refusal names them", () => {
    expect(creditsBuyInputSchema.validate({ organizationId: "org_1", amountUsd: 9.99 })).toBe(true);
    expect(creditsBuyInputSchema.validate({ organizationId: "org_1", amountUsd: Number.NaN })).toBe(
      false,
    );
  });

  it("reads a failed balance as null, never a negative one", () => {
    expect(creditPayerReadSchema.parse({ payer: "unknown", balanceNanoUsd: null })).toEqual({
      payer: "unknown",
      balanceNanoUsd: null,
    });
    expect(creditPayerReadSchema.validate({ payer: "credits", balanceNanoUsd: -1 })).toBe(false);
  });
});
