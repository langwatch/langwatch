/**
 * @see specs/features/onboarding/guided-welcome-takeover.feature
 */
import { describe, expect, it } from "vitest";

import { allowanceLine } from "../langwatch-allowance-text.ts";

describe("allowanceLine", () => {
  /** @scenario "The free amount is shown only when the organization has one" */
  it("names what is free while the allowance is whole", () => {
    expect(allowanceLine({ budgetUsd: 1, remainingUsd: 1 })).toBe(
      "1 USD free for evals inside LangWatch.",
    );
  });

  /** @scenario "The free amount is shown only when the organization has one" */
  it("shows what remains when part is used", () => {
    expect(allowanceLine({ budgetUsd: 1, remainingUsd: 0.4 })).toBe(
      "0.40 USD left for evals inside LangWatch.",
    );
    expect(allowanceLine({ budgetUsd: 1, remainingUsd: 0.004 })).toBe(
      "Less than 0.01 USD left for evals inside LangWatch.",
    );
  });

  /** @scenario "The free amount is shown only when the organization has one" */
  it("shows nothing when nothing is left or no allowance bounds the organization", () => {
    expect(allowanceLine({ budgetUsd: 1, remainingUsd: 0 })).toBeNull();
    expect(allowanceLine({ budgetUsd: 1, remainingUsd: -0.2 })).toBeNull();
    expect(allowanceLine(null)).toBeNull();
  });
});
