/**
 * @vitest-environment node
 * @see modules/evaluator/specs/ragas-judges.feature
 */
import { describe, expect, it } from "vitest";

import {
  averagePrecisionOf,
  claimsScoreOf,
  coverageAndBrevityOf,
  shareOf,
} from "../evaluation-list-score.rules.ts";

const YES = true;
const NO = false;

describe("the score of a list of verdicts", () => {
  /** @scenario A list is scored by the formula RAGAS uses */
  it.each([
    { verdicts: [YES, NO, YES], score: 0.8333333332916666 },
    { verdicts: [NO, YES, YES], score: 0.5833333333041666 },
    { verdicts: [YES], score: 0.9999999999 },
    { verdicts: [NO, NO], score: 0 },
    { verdicts: [], score: 0 },
  ])("averages the precision of $verdicts to $score", ({ verdicts, score }) => {
    expect(averagePrecisionOf(verdicts)).toBeCloseTo(score, 12);
  });

  /** @scenario A list is scored by the formula RAGAS uses */
  it("takes the share of items that pass", () => {
    expect(shareOf([YES, YES, NO, YES])).toBe(0.75);
  });

  /** @scenario A list is scored by the formula RAGAS uses */
  it.each([
    { formula: "precision", output: [YES, YES, NO], expected: [], score: 0.67 },
    { formula: "recall", output: [YES, YES, NO], expected: [YES, NO, NO], score: 0.5 },
    { formula: "f1", output: [YES, YES, NO], expected: [YES, NO], score: 0.67 },
    { formula: "f1", output: [NO], expected: [YES], score: 0 },
    { formula: "precision", output: [], expected: [], score: 0 },
    {
      formula: "precision",
      output: [YES, ...Array<boolean>(7).fill(NO)],
      expected: [],
      score: 0.12,
    },
  ] as const)(
    "reads the $formula of two lists as $score",
    ({ formula, output, expected, score }) => {
      expect(claimsScoreOf({ formula, output, expected })).toBe(score);
    },
  );

  /** @scenario A summary is scored on what it keeps and how short it is */
  it("adds half the answers and half the length saved, counting characters and not bytes", () => {
    const { score, coverage, brevity } = coverageAndBrevityOf({
      verdicts: [YES, NO],
      summary: "é😀",
      source: "é😀é😀é😀é😀",
    });

    expect(coverage).toBe(0.5);
    expect(brevity).toBeCloseTo(0.75, 9);
    expect(score).toBeCloseTo(0.625, 9);
  });
});
