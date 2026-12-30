import { describe, expect, it } from "vitest";

import { rowCostOf } from "../batch-evaluation-results.row-cost.ts";

describe("rowCostOf", () => {
  /** @scenario "A row's cost adds its evaluators' cost to its target's" */
  it("adds the evaluators' cost to the target's and keeps the split", () => {
    const cost = rowCostOf({ cost: 0.002, evaluatorResults: [{ cost: 0.001 }, { cost: 0.001 }] });

    expect(cost?.total).toBeCloseTo(0.004);
    expect(cost?.target).toBe(0.002);
    expect(cost?.evaluations).toBeCloseTo(0.002);
  });

  /** @scenario "A row whose target reported no cost shows its evaluators' cost" */
  it("reads the evaluators' cost when the target reported none", () => {
    expect(rowCostOf({ cost: null, evaluatorResults: [{ cost: 0.01 }] })).toEqual({
      total: 0.01,
      target: null,
      evaluations: 0.01,
    });
  });

  /** @scenario "A row with no cost reported anywhere has an unknown cost, not zero" */
  it("has no cost when nothing reported one", () => {
    expect(rowCostOf({ cost: null, evaluatorResults: [{ cost: null }, {}] })).toBeNull();
  });
});
