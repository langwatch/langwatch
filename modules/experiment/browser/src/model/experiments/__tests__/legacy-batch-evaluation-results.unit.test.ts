/** @see modules/experiment/specs/experiment-dataset-evaluation.feature */
import { describe, expect, it } from "vitest";

import {
  legacyBatchAverageOf,
  legacyBatchCsvResultCells,
  legacyBatchMetricOf,
  legacyBatchResultColor,
  legacyBatchResultLabel,
  legacyBatchValueColor,
} from "../legacy-batch-evaluation-results.ts";

describe("legacy batch evaluation results", () => {
  describe("when some rows carry no score", () => {
    const processed = [
      { score: 0.8, passed: null },
      { score: null, passed: null },
      { score: 0.4, passed: null },
    ];

    /** @scenario "The legacy dataset evaluation page shows an absent score or verdict as empty" */
    it("averages only the scored rows", () => {
      expect(legacyBatchMetricOf({ processed })).toBe("score");
      expect(legacyBatchAverageOf({ processed, metric: "score" })).toBeCloseTo(0.6);
    });

    /** @scenario "The legacy dataset evaluation page shows an absent score or verdict as empty" */
    it("shows the unscored row as a muted dash and an empty CSV cell", () => {
      const unscored = { score: null, passed: null };

      expect(legacyBatchResultLabel({ metric: "score", evaluation: unscored })).toBe("-");
      expect(legacyBatchResultColor({ metric: "score", evaluation: unscored })).toBe("fg.muted");
      expect(legacyBatchCsvResultCells(unscored)).toEqual({ passed: "", score: "" });
    });
  });

  describe("when every score is a genuine 0", () => {
    /** @scenario "The legacy dataset evaluation page shows an absent score or verdict as empty" */
    it("still reads them as scores and averages 0", () => {
      const processed = [
        { score: 0, passed: null },
        { score: 0, passed: null },
      ];

      expect(legacyBatchMetricOf({ processed })).toBe("score");
      expect(legacyBatchAverageOf({ processed, metric: "score" })).toBe(0);
      expect(legacyBatchResultLabel({ metric: "score", evaluation: processed[0]! })).toBe("0.00");
      expect(legacyBatchCsvResultCells(processed[0]!)).toEqual({ passed: "", score: 0 });
    });
  });

  describe("when older rows stored 0 for a missing score beside their verdict", () => {
    /** @scenario "The legacy dataset evaluation page shows an absent score or verdict as empty" */
    it("keeps showing the verdicts and the pass rate", () => {
      const processed = [
        { score: 0, passed: true },
        { score: 0, passed: true },
      ];

      expect(legacyBatchMetricOf({ processed })).toBe("passed");
      expect(legacyBatchAverageOf({ processed, metric: "passed" })).toBe(1);
      expect(legacyBatchResultLabel({ metric: "passed", evaluation: processed[0]! })).toBe("True");
    });
  });

  describe("when an older server left the score and verdict out", () => {
    /** @scenario "The legacy dataset evaluation page shows an absent score or verdict as empty" */
    it("reads them as absent instead of failing", () => {
      const evaluation = {} as { score: number | null; passed: boolean | null };

      expect(legacyBatchMetricOf({ processed: [evaluation] })).toBe("passed");
      expect(legacyBatchResultLabel({ metric: "score", evaluation })).toBe("-");
      expect(legacyBatchResultLabel({ metric: "passed", evaluation })).toBe("-");
      expect(legacyBatchCsvResultCells(evaluation)).toEqual({ passed: "", score: "" });
    });
  });

  describe("when no row has a score or a verdict", () => {
    /** @scenario "The legacy dataset evaluation page shows an absent score or verdict as empty" */
    it("has no pass rate rather than 0%", () => {
      const processed = [{ score: null, passed: null }];

      expect(legacyBatchMetricOf({ processed })).toBe("passed");
      expect(legacyBatchAverageOf({ processed, metric: "passed" })).toBeNull();
      expect(legacyBatchValueColor({ value: null })).toBe("fg.muted");
      expect(legacyBatchResultLabel({ metric: "passed", evaluation: processed[0]! })).toBe("-");
    });
  });

  describe("when some rows have a verdict and some do not", () => {
    /** @scenario "The legacy dataset evaluation page shows an absent score or verdict as empty" */
    it("gives the pass rate over the judged rows only", () => {
      const processed = [
        { score: null, passed: true },
        { score: null, passed: null },
        { score: null, passed: false },
      ];

      expect(legacyBatchAverageOf({ processed, metric: "passed" })).toBe(0.5);
    });
  });
});
