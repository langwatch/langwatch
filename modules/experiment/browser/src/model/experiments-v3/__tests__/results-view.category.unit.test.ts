/**
 * Which rows show when the view looks at the categories people put on the results.
 * @see specs/experiments-v3/workbench-results-filter.feature
 */
import { describe, expect, it } from "vitest";

import { boardOf, shownBy, summaryOf, verdictOnRow } from "./results-view.review.test-helpers.ts";

const down = (row: number, extra = {}) => verdictOnRow({ row, verdict: "down", ...extra });
const up = (row: number, extra = {}) => verdictOnRow({ row, verdict: "up", ...extra });

const entries = [
  down(0, { category: "Wrong tone" }),
  down(1, { category: "Too long" }),
  up(2),
  down(3, { category: "Wrong tone", by: "kim" }),
];

describe("given categories on the results of a board", () => {
  describe("when the view looks at one category or two", () => {
    /** @scenario "Rows can be filtered to one or more categories" */
    it("shows the rows with a result in that category, or in either", () => {
      expect(shownBy({ view: { categories: ["Wrong tone"] }, entries })).toEqual([0, 3]);
      expect(shownBy({ view: { categories: ["Too long"] }, entries })).toEqual([1]);
      expect(shownBy({ view: { categories: ["Wrong tone", "Too long"] }, entries })).toEqual([
        0, 1, 3,
      ]);
    });
  });

  describe("when colleagues wrote the same category in another letter case", () => {
    /** @scenario "A category matches whatever its letter case" */
    it("finds the rows of both", () => {
      const mixed = [down(0, { category: "Wrong tone" }), down(1, { category: "wrong TONE" })];

      expect(shownBy({ view: { categories: ["Wrong tone"] }, entries: mixed })).toEqual([0, 1]);
    });
  });

  describe("when the view looks at rows with no category", () => {
    /** @scenario "Rows with no category can be picked as No category" */
    it("shows the rows with none, alone or beside a category", () => {
      expect(shownBy({ view: { noCategory: true }, entries })).toEqual([2]);
      expect(shownBy({ view: { noCategory: true, categories: ["Too long"] }, entries })).toEqual([
        1, 2,
      ]);
    });
  });

  describe("when two targets are shown and only one has a category", () => {
    /** @scenario "A category is read on the targets in scope, whoever gave it" */
    it("is in the category on any target and has none on the other", () => {
      const own = [down(1, { targetId: "a", category: "Too long", by: "kim" })];

      expect(shownBy({ view: { categories: ["Too long"] }, entries: own })).toEqual([1]);
      expect(shownBy({ view: { categories: ["Too long"], targetId: "b" }, entries: own })).toEqual(
        [],
      );
      expect(shownBy({ view: { noCategory: true, targetId: "b" }, entries: own })).toEqual([
        0, 1, 2, 3,
      ]);
    });
  });

  describe("when the category is combined with other filters", () => {
    /** @scenario "A category combines with failed, passed, review, target and evaluator" */
    it("shows only the rows that match both", () => {
      const results = boardOf({}, [0, 1]);

      expect(
        shownBy({ view: { status: "failed", categories: ["Wrong tone"] }, entries, results }),
      ).toEqual([0]);
      expect(shownBy({ view: { review: "bad", categories: ["Wrong tone"] }, entries })).toEqual([
        0, 3,
      ]);
      expect(shownBy({ view: { review: "good", categories: ["Wrong tone"] }, entries })).toEqual(
        [],
      );
      expect(
        shownBy({
          view: { review: "bad", reviewerId: "kim", categories: ["Wrong tone"] },
          entries,
        }),
      ).toEqual([3]);
    });
  });

  describe("when the menu counts the categories", () => {
    /** @scenario "Each category is counted as the rows it would show" */
    it("counts each category and No category with the other filters on", () => {
      const summary = summaryOf({ view: {}, entries });

      expect(summary.categoryCounts).toEqual({ "wrong tone": 2, "too long": 1, "": 1 });
      const bad = summaryOf({ view: { review: "bad" }, entries });
      expect(bad.categoryCounts).toEqual({ "wrong tone": 2, "too long": 1, "": 0 });
      const failed = summaryOf({
        view: { status: "failed" },
        entries,
        results: boardOf({}, [0, 1]),
      });
      expect(failed.categoryCounts).toEqual({ "wrong tone": 1, "too long": 1, "": 0 });
    });

    /** @scenario "Each category is counted as the rows it would show" */
    it("makes the review counts follow the category", () => {
      const summary = summaryOf({ view: { categories: ["Too long"] }, entries });

      expect(summary.reviewCounts).toEqual({ bad: 1, good: 0, unreviewed: 0 });
      expect(summaryOf({ view: {}, entries }).reviewCounts).toEqual({
        bad: 3,
        good: 1,
        unreviewed: 0,
      });
    });
  });

  describe("when a row is rated while a category is on", () => {
    /** @scenario "A row the person rated stays while a category is on" */
    it("keeps the pinned row shown", () => {
      expect(
        shownBy({
          view: { categories: ["Too long"] },
          entries,
          pinned: new Set([2]),
        }),
      ).toEqual([1, 2]);
    });
  });
});
