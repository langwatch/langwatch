/**
 * @vitest-environment node
 * Spec: modules/instant-eval/specs/instant-eval-billing.feature
 */
import { describe, expect, it } from "vitest";

import {
  allowanceLabelOf,
  FREE_ALLOWANCE_LABEL,
  freeAllowanceText,
} from "../free-allowance-text.ts";

const text = (remainingUsd: number) => freeAllowanceText({ budgetUsd: 1, remainingUsd });

describe("given what is left of the free allowance", () => {
  /** @scenario "What is left is never worded as more than is left" */
  it.each([
    [1, "1.00 of 1.00 USD left"],
    [0.62, "0.62 of 1.00 USD left"],
    [0.29, "0.29 of 1.00 USD left"],
    [0.6, "0.60 of 1.00 USD left"],
    [0.997, "0.997 of 1.00 USD left"],
    [0.999993, "0.999 of 1.00 USD left"],
    [0.999999999, "0.999 of 1.00 USD left"],
    [0.1239, "0.123 of 1.00 USD left"],
    [0.004, "0.004 of 1.00 USD left"],
    [0.0009, "Less than 0.001 of 1.00 USD left"],
    [0, "0.00 of 1.00 USD left"],
  ])("words %s as %s", (remaining, expected) => {
    expect(text(remaining)).toBe(expected);
  });

  /** @scenario "The allowance names the three models it covers" */
  it("names the judged models and not the PII model", () => {
    expect(FREE_ALLOWANCE_LABEL).toBe("Free for Instant, Evals and Judge");
  });

  /** @scenario "What is left is labelled as this month's, not as free" */
  it("labels a monthly maximum as this month's and never as free", () => {
    expect(allowanceLabelOf({ isMonthly: true })).toBe("This month for Instant, Evals and Judge");
    expect(allowanceLabelOf({})).toBe(FREE_ALLOWANCE_LABEL);
  });
});
