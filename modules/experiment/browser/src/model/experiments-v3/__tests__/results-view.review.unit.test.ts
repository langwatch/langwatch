/**
 * Which rows show when the view looks at what people said about the results.
 * @see specs/experiments-v3/workbench-results-filter.feature
 */
import { describe, expect, it } from "vitest";

import { indexFeedback } from "../../result-feedback.ts";
import { failedRowRuns } from "../results-view-rerun.ts";
import { feedbackOnTable, reviewersOf } from "../results-view-review.ts";
import {
  boardOf,
  ROWS,
  shownBy,
  summaryOf,
  verdictOnRow,
} from "./results-view.review.test-helpers.ts";
import { evaluators, target, targets } from "./results-view.test-helpers.ts";

const down = (row: number, extra = {}) => verdictOnRow({ row, verdict: "down", ...extra });
const up = (row: number, extra = {}) => verdictOnRow({ row, verdict: "up", ...extra });

describe("given verdicts on the results of a board", () => {
  describe("when the view looks at rows marked bad or good", () => {
    /** @scenario "A thumbs-down marks the row bad and a thumbs-up marks it good" */
    it("shows the rows with a thumbs-down, or with a thumbs-up", () => {
      const entries = [down(1), up(2)];

      expect(shownBy({ view: { review: "bad" }, entries })).toEqual([1]);
      expect(shownBy({ view: { review: "good" }, entries })).toEqual([2]);
    });
  });

  describe("when two targets are shown and only one has a verdict", () => {
    /** @scenario "A row is read on the targets in scope, and one verdict is enough" */
    it("marks the row on any target, and reads one cell once a target is picked", () => {
      const entries = [down(1, { targetId: "a" })];

      expect(shownBy({ view: { review: "bad" }, entries })).toEqual([1]);
      expect(shownBy({ view: { review: "bad", targetId: "b" }, entries })).toEqual([]);
      expect(shownBy({ view: { review: "unreviewed", targetId: "b" }, entries })).toEqual([
        0, 1, 2, 3,
      ]);
      expect(shownBy({ view: { review: "unreviewed" }, entries })).toEqual([0, 2, 3]);
    });
  });

  describe("when a result was rerun after the verdict", () => {
    /** @scenario "A verdict that belongs to an earlier result does not count" */
    it("does not count a verdict given to the earlier trace", () => {
      const results = boardOf({
        targetMetadata: { a: [0, 1, 2, 3].map((row) => ({ traceId: `new-${row}` })), b: [] },
      });

      expect(shownBy({ view: { review: "bad" }, entries: [down(1)], results })).toEqual([]);
      expect(
        shownBy({ view: { review: "unreviewed", targetId: "a" }, entries: [down(1)], results }),
      ).toEqual([0, 1, 2, 3]);
    });
  });

  describe("when two people disagree", () => {
    const entries = [down(1, { by: "sam" }), up(1, { by: "kim" }), up(2, { by: "kim" })];

    /** @scenario "Two people who disagree both find the row" */
    it("finds the row marked bad and marked good, and reads one person when picked", () => {
      expect(shownBy({ view: { review: "bad" }, entries })).toEqual([1]);
      expect(shownBy({ view: { review: "good" }, entries })).toEqual([1, 2]);
      expect(shownBy({ view: { review: "bad", reviewerId: "kim" }, entries })).toEqual([]);
      expect(shownBy({ view: { review: "good", reviewerId: "sam" }, entries })).toEqual([]);
      expect(shownBy({ view: { review: "bad", reviewerId: "sam" }, entries })).toEqual([1]);
    });
  });

  describe("when rows have no verdict, an error, no output or are running", () => {
    /** @scenario "Not reviewed lists the results that can still be rated" */
    it("lists only the rows that can be rated and have no verdict", () => {
      const results = boardOf({
        // An empty answer is stored under its output key when it has no cost or duration.
        targetOutputs: { a: ["out", "out", { output: "" }, "out"], b: [] },
        errors: { a: [null, null, null, "boom"] },
        executingCells: new Set(["0:a"]),
      });
      const entries = [up(1)];

      expect(shownBy({ view: { review: "unreviewed", targetId: "a" }, entries, results })).toEqual(
        [],
      );
      const settled = { ...results, executingCells: undefined };
      expect(
        shownBy({ view: { review: "unreviewed", targetId: "a" }, entries, results: settled }),
      ).toEqual([0]);
    });
  });

  describe("when an evaluator is a target", () => {
    /** @scenario "Not reviewed lists the results that can still be rated" */
    it("does not list a row for an output nobody can rate", () => {
      const judge = target("c", "evaluator");
      const results = boardOf({
        targetOutputs: { a: [], b: [], c: ["out", "out", "out", "out"] },
      });

      expect(
        shownBy({ view: { review: "unreviewed" }, entries: [], results, on: [judge] }),
      ).toEqual([]);
    });
  });

  describe("when a colleague rated a row and I look at not reviewed by me", () => {
    /** @scenario "Not reviewed by one person lists what that person has not rated" */
    it("lists the rows that person has not rated", () => {
      const entries = [down(1, { by: "sam" }), up(2, { by: "me", isOwn: true })];

      expect(shownBy({ view: { review: "unreviewed", reviewerId: "me" }, entries })).toEqual([
        0, 1, 3,
      ]);
      expect(shownBy({ view: { review: "unreviewed", reviewerId: "sam" }, entries })).toEqual([
        0, 2, 3,
      ]);
    });
  });

  describe("when a review meets the other filters", () => {
    /** @scenario "A review combines with failed, passed, target and evaluator" */
    it("shows only the rows that are failed and marked bad", () => {
      const results = boardOf({}, [1, 2]);
      const entries = [down(1), down(3)];

      expect(shownBy({ view: { review: "bad", status: "failed" }, entries, results })).toEqual([1]);
      expect(shownBy({ view: { review: "bad", status: "passed" }, entries, results })).toEqual([3]);
      expect(
        shownBy({ view: { review: "bad", status: "failed", evaluatorId: "e1" }, entries, results }),
      ).toEqual([1]);
    });
  });

  describe("when the menu counts each choice", () => {
    /** @scenario "Each review choice is counted as the rows it would show" */
    it("counts what each choice would show with the other filters on", () => {
      const results = boardOf({}, [1, 2]);
      const entries = [down(1), up(2), down(3), up(3, { by: "kim" })];
      const view = { status: "failed" as const };

      const { reviewCounts } = summaryOf({ view, entries, results });

      expect(reviewCounts).toEqual({ bad: 1, good: 1, unreviewed: 0 });
      expect(summaryOf({ view: { review: "bad" }, entries, results }).reviewCounts).toEqual({
        bad: 2,
        good: 2,
        unreviewed: 1,
      });
      expect(
        summaryOf({ view: { review: "bad", reviewerId: "kim" }, entries, results }).reviewCounts,
      ).toEqual({ bad: 0, good: 1, unreviewed: 3 });
    });
  });

  describe("when a review hides some failed rows", () => {
    /** @scenario "A review narrows the other counts but never the rerun" */
    it("narrows the Show counts, and leaves the rerun count and plan alone", () => {
      const results = boardOf({}, [1, 2]);
      const entries = [down(1)];
      const plain = summaryOf({ view: {}, entries, results });
      const reviewed = summaryOf({ view: { review: "bad" }, entries, results });

      expect(plain.showCounts.all).toBe(ROWS);
      expect(reviewed.showCounts.all).toBe(1);
      expect(reviewed.counts.all).toBe(ROWS);
      expect(plain.showCounts.failed).toBe(2);
      expect(reviewed.showCounts.failed).toBe(1);
      expect(reviewed.counts.failed).toBe(plain.counts.failed);
      expect(reviewed.failedByTarget).toEqual(plain.failedByTarget);
      expect(reviewed.failedByEvaluator.e1).toBe(1);
      expect(failedRowRuns({ targets, evaluators, results, rowCount: ROWS })).toEqual([
        { targetIds: ["a"], rows: [1, 2] },
      ]);
    });
  });

  describe("when pinned rows no longer match", () => {
    /** @scenario "A row the person rated stays while the review is on" */
    it("keeps them shown and counted in the chosen choice", () => {
      const entries = [up(1)];
      const pinned = new Set([1, 2]);

      expect(shownBy({ view: { review: "bad" }, entries, pinned })).toEqual([1, 2]);
      expect(summaryOf({ view: { review: "bad" }, entries, pinned }).reviewCounts.bad).toBe(2);
      expect(summaryOf({ view: { review: "bad" }, entries }).reviewCounts.bad).toBe(0);
    });
  });
});

describe("given verdicts by several people", () => {
  /** @scenario "Only people who left a verdict are offered, you first" */
  it("offers me first as You, then colleagues by name, and no deleted account", () => {
    const entries = [
      down(0, { by: "sam" }),
      down(1, { by: null }),
      up(1, { by: "me", isOwn: true }),
      up(2, { by: "kim" }),
      up(3, { by: "sam" }),
    ];

    const index = indexFeedback({ entries, storedOnly: false });
    const onTable = feedbackOnTable({ index, targets, results: boardOf(), rowCount: ROWS });

    expect(reviewersOf(onTable)).toEqual([
      { id: "me", label: "You" },
      { id: "kim", label: "kim" },
      { id: "sam", label: "sam" },
    ]);
  });

  /** @scenario "Only people whose verdicts still count are offered" */
  it("leaves out people whose only verdicts belong to an earlier result", () => {
    const rerun = boardOf({
      targetMetadata: {
        a: [0, 1, 2, 3].map((row) => ({ traceId: row === 2 ? `a-${row}` : `new-${row}` })),
        b: [],
      },
    });
    const entries = [down(1, { by: "sam" }), up(2, { by: "kim" })];
    const index = indexFeedback({ entries, storedOnly: false });

    const onTable = feedbackOnTable({ index, targets, results: rerun, rowCount: ROWS });

    expect(reviewersOf(onTable)).toEqual([{ id: "kim", label: "kim" }]);
    const none = feedbackOnTable({
      index: indexFeedback({ entries: [down(1)], storedOnly: false }),
      targets,
      results: rerun,
      rowCount: ROWS,
    });
    expect(none).toEqual([]);
  });
});
