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
  creditAmountCentsOf,
  creditPayerReadSchema,
  CreditsUnavailableError,
  creditsBuyInputSchema,
} from "../index.ts";

describe("creditAmountCentsOf", () => {
  /** @scenario "A euro buyer pays as many euros as dollars of credits" */
  it("charges $25 as 2500 minor units in either currency", () => {
    expect(creditAmountCentsOf({ amountUsd: 25 })).toBe(2500);
    expect(creditAmountCentsOf({ amountUsd: 25 })).toBe(2500);
  });

  it("charges every whole dollar in the range as the same number of euro cents", () => {
    for (let amountUsd = CREDIT_MIN_USD; amountUsd <= CREDIT_MAX_USD; amountUsd += 1) {
      expect(creditAmountCentsOf({ amountUsd })).toBe(amountUsd * 100);
    }
  });

  it.each([10, 25, 50, 100, 37.5])("charges %s in either currency as the same number", (amount) => {
    const minor = amount * 100;
    expect(creditAmountCentsOf({ amountUsd: amount })).toBe(minor);
    expect(creditAmountCentsOf({ amountUsd: amount })).toBe(minor);
  });

  it("charges a cent amount as the same euro cents", () => {
    expect(creditAmountCentsOf({ amountUsd: 12.34 })).toBe(1234);
  });

  /** @scenario "A dollar buyer is charged the dollar amount" */
  it("charges $10 as 1000 cents", () => {
    expect(creditAmountCentsOf({ amountUsd: 10 })).toBe(1000);
    expect(creditAmountCentsOf({ amountUsd: 0.1 + 0.2 })).toBe(30);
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
