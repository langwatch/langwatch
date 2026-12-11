/**
 * The most runs a suite run keeps in flight is capped, so an oversized value is a field error
 * rather than a database refusal.
 * @see modules/suite/specs/suite-run-max-parallel.feature
 */
import { describe, expect, it } from "vitest";

import { MAX_PARALLEL_RUNS, maxParallelSchema, runPlanConfigSchema } from "../suite.ts";

describe("maxParallelSchema", () => {
  describe("given a max above the cap", () => {
    /** @scenario "A max parallel runs above 100 is refused before anything is saved or run" */
    it.each([101, 3_000_000_000])("refuses %d, saying at most 100 can be in flight", (value) => {
      const result = maxParallelSchema.safeParse(value);

      expect(result.success).toBe(false);
      expect(result.error?.issues[0]?.message).toBe("At most 100 runs can be in flight at once");
    });
  });

  describe("given a max within the cap", () => {
    /** @scenario "A max parallel runs above 100 is refused before anything is saved or run" */
    it.each([1, MAX_PARALLEL_RUNS])("accepts %d", (value) => {
      expect(maxParallelSchema.validate(value)).toBe(true);
    });
  });

  describe("given a plan save carrying a max above the cap", () => {
    /** @scenario "A max parallel runs above 100 is refused before anything is saved or run" */
    it("refuses the save on the maxParallel field", () => {
      const result = runPlanConfigSchema.safeParse({
        scope: { mode: "scenarios" },
        targets: [],
        maxParallel: 101,
      });

      expect(result.success).toBe(false);
      expect(result.error?.issues.map((issue) => issue.path)).toEqual([["maxParallel"]]);
    });
  });
});
