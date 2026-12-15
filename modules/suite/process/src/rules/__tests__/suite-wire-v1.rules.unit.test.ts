/**
 * A run request's own max parallel runs is capped on the REST door too.
 * @see modules/suite/specs/suite-run-max-parallel.feature
 */
import { describe, expect, it } from "vitest";

import { rerunInputSchema } from "../suite-wire-v1.rules.ts";

describe("a run request's maxParallel", () => {
  describe("given a max above the cap", () => {
    /** @scenario "A max parallel runs above 100 is refused before anything is saved or run" */
    it("refuses the request on the maxParallel field", () => {
      const result = rerunInputSchema.safeParse({ maxParallel: 101 });

      expect(result.success).toBe(false);
      expect(result.error?.issues.map((issue) => issue.path)).toEqual([["maxParallel"]]);
    });
  });

  describe("given a max of 100", () => {
    /** @scenario "A max parallel runs above 100 is refused before anything is saved or run" */
    it("accepts it", () => {
      expect(rerunInputSchema.validate({ maxParallel: 100 })).toBe(true);
    });
  });
});
