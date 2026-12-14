/**
 * @vitest-environment node
 * Spec: modules/gateway/specs/langwatch-models-overview.feature
 */
import { describe, expect, it } from "vitest";

import { freeAllowanceText } from "../free-allowance-text.ts";

const text = (remainingUsd: number) => freeAllowanceText({ budgetUsd: 1, remainingUsd });

describe("given what is left of the free allowance", () => {
  /** @scenario "A small or barely used allowance is not rounded into a false figure" */
  it.each([
    [0.62, "0.62 of 1.00 USD left"],
    [0.29, "0.29 of 1.00 USD left"],
    [1, "1.00 of 1.00 USD left"],
    [0, "0.00 of 1.00 USD left"],
    [0.997, "0.99 of 1.00 USD left"],
    [0.004, "Less than 0.01 of 1.00 USD left"],
  ])("words %s as %s", (remaining, expected) => {
    expect(text(remaining)).toBe(expected);
  });
});
