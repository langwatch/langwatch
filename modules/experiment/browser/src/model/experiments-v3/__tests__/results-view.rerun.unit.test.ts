/**
 * @see specs/experiments-v3/workbench-results-filter.feature
 */
import { describe, expect, it } from "vitest";

import {
  failedRowsByTarget,
  groupTargetsByRows,
  rerunOutcomeOf,
  rerunQuestion,
  rerunSizeOf,
} from "../results-view-rerun.ts";
import {
  evaluator,
  evaluators,
  failed,
  passed,
  resultsOf,
  target,
  targets,
} from "./results-view.test-helpers.ts";

describe("given failed rows to rerun", () => {
  describe("when the rows failed on different targets", () => {
    const results = resultsOf({
      evaluatorResults: {
        a: { e1: [failed(), passed(), failed()] },
        b: { e1: [passed(), passed(), failed()] },
      },
    });

    /** @scenario "Rerun failed only reruns a row on the targets that failed it" */
    it("lists each target's own failed rows and groups targets with the same rows", () => {
      const byTarget = failedRowsByTarget({ targets, evaluators, results, rowCount: 3 });
      expect(byTarget).toEqual([
        { targetId: "a", rowIndices: [0, 2] },
        { targetId: "b", rowIndices: [2] },
      ]);
      expect(groupTargetsByRows(byTarget)).toEqual([
        { targetIds: ["a"], rowIndices: [0, 2] },
        { targetIds: ["b"], rowIndices: [2] },
      ]);
      expect(
        groupTargetsByRows([
          { targetId: "a", rowIndices: [2] },
          { targetId: "b", rowIndices: [2] },
        ]),
      ).toEqual([{ targetIds: ["a", "b"], rowIndices: [2] }]);
    });
  });

  describe("when a rerun is sized", () => {
    /** @scenario "The dialog counts the cells the run would make" */
    it("counts a row once and every row on every target as a cell", () => {
      const rows = (from: number, to: number) =>
        Array.from({ length: to - from + 1 }, (_, i) => from + i);
      expect(
        rerunSizeOf([
          { targetIds: ["a"], rows: rows(0, 19) },
          { targetIds: ["b"], rows: rows(10, 29) },
        ]),
      ).toEqual({ rows: 30, cells: 40 });
      expect(rerunSizeOf([{ targetIds: ["a", "b"], rows: rows(0, 4) }])).toEqual({
        rows: 5,
        cells: 10,
      });
    });

    /** @scenario "A large rerun asks before anything is sent" */
    it("words the question for one result and for many", () => {
      expect(rerunQuestion({ rows: 30, cells: 40 })).toEqual({
        title: "Rerun 30 failed rows?",
        description:
          "This reruns 40 results with all their evaluators, which may add to your model costs.",
      });
      expect(rerunQuestion({ rows: 1, cells: 1 })).toEqual({
        title: "Rerun 1 failed row?",
        description:
          "This reruns 1 result with all their evaluators, which may add to your model costs.",
      });
    });
  });

  describe("when failed rows were rerun", () => {
    const outcome = (verdicts: unknown[]) =>
      rerunOutcomeOf({
        runs: [{ targetIds: ["a"], rows: verdicts.map((_, i) => i) }],
        targets: [target("a")],
        evaluators: [evaluator("e1")],
        results: resultsOf({ evaluatorResults: { a: { e1: verdicts } } }),
      });

    /** @scenario "Rerunning the failed rows says how many pass now" */
    it("says how many pass, how many still fail, and nothing without a verdict", () => {
      expect(outcome([passed(), failed(), failed()])).toEqual({
        title: "1 of 3 rerun rows now passes",
        description: "2 still fail.",
        type: "success",
      });
      expect(outcome([passed()])).toEqual({
        title: "1 of 1 rerun row now passes",
        description: undefined,
        type: "success",
      });
      expect(outcome([failed()])?.type).toBe("info");
      expect(outcome([undefined])).toBeUndefined();
    });

    /** @scenario "A rerun counts only the rows that ran" */
    it("counts only the rows a run covered, not a skipped row with its old failure", () => {
      const results = resultsOf({ evaluatorResults: { a: { e1: [passed(), failed()] } } });
      const base = { targets: [target("a")], evaluators: [evaluator("e1")], results };
      expect(rerunOutcomeOf({ ...base, runs: [{ targetIds: ["a"], rows: [0] }] })).toEqual({
        title: "1 of 1 rerun row now passes",
        description: undefined,
        type: "success",
      });
    });

    it("reads each row on the targets that were rerun, not on the ones left alone", () => {
      const results = resultsOf({
        evaluatorResults: { a: { e1: [passed()] }, b: { e1: [failed()] } },
      });
      expect(
        rerunOutcomeOf({
          targets,
          evaluators: [evaluator("e1")],
          results,
          runs: [{ targetIds: ["a"], rows: [0] }],
        })?.title,
      ).toBe("1 of 1 rerun row now passes");
    });
  });
});
