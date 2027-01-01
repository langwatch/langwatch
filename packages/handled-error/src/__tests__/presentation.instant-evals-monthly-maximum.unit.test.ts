import { explainHandledError } from "@langwatch/handled-error/presentation";
import type { HandledErrorShape } from "@langwatch/handled-error/read-handled-error";
import { describe, expect, it } from "vitest";

const exhausted = (meta: Record<string, unknown>): HandledErrorShape => ({
  code: "instant_eval_free_budget_exhausted",
  meta,
  httpStatus: 402,
  fault: "customer",
  retryable: false,
  tips: [],
  docsUrl: undefined,
  traceId: undefined,
  reasons: [],
});

describe("a used-up Instant Evals budget", () => {
  it("names the month's maximum, the amount and the reset, and no free budget", () => {
    const { title, description } = explainHandledError(
      exhausted({ spentUsd: 50, budgetUsd: 50, isMonthly: true }),
    );

    expect(title).toBe("Your Instant Evals maximum for this month is used up");
    expect(description).toContain("$50.00 of Instant Evals a month");
    expect(description).toContain("1st of next month (UTC)");
    expect(`${title} ${description}`).not.toMatch(/free|upgrade/i);
  });

  it("keeps the free budget's title for the budget an organization has in total", () => {
    const { title } = explainHandledError(exhausted({ spentUsd: 1, budgetUsd: 1 }));

    expect(title).toBe("Your free Instant Evals budget is used up");
  });
});
