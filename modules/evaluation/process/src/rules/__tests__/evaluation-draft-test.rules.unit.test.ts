/** @see modules/evaluation/specs/online-evaluation-test-it.feature */
import { describe, expect, it } from "vitest";

import { draftSampleOf } from "../evaluation-draft-test.rules.ts";

const ids = ["t0", "t1", "t2", "t3"];

describe("given a sample smaller than the matched traces", () => {
  describe("when the member lists traces to include", () => {
    /** @scenario "A listed trace past the sample's cap is still grouped with its window" */
    it("keeps every listed trace, the ones at the cap's edge included", () => {
      expect(draftSampleOf({ ids, limit: 3, includes: ["t2", "t3"] })).toEqual(["t0", "t2", "t3"]);
    });

    /** @scenario "A listed trace past the sample's cap is still grouped with its window" */
    it("puts a listed trace the read did not return first, and never passes the cap", () => {
      expect(draftSampleOf({ ids, limit: 2, includes: ["late", "late"] })).toEqual(["late", "t0"]);
      expect(draftSampleOf({ ids, limit: 2, includes: ["a", "b", "c"] })).toEqual(["a", "b"]);
    });
  });
});
