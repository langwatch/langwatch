// A run holds a snapshot of the board: cells outside execution scope are
// copied as they stood; cells inside fill in as they execute.
// @see specs/experiments-v3/run-board-snapshot.feature
import { describe, expect, it } from "vitest";

import type { EvaluatorConfig, TargetConfig } from "../../../experiment-workbench.ts";
import type { BoardResults } from "../build-execution-request.ts";
import { planBoardCarryOver } from "../build-execution-request.ts";
import type { CarriedOverCell, ExecutionScope } from "../types.ts";

const TARGETS: TargetConfig[] = [
  { id: "target-A", type: "prompt", inputs: [], outputs: [], mappings: {} },
  { id: "target-B", type: "prompt", inputs: [], outputs: [], mappings: {} },
];

const ROWS = [{ question: "one" }, { question: "two" }];

/** A board where both columns answered both rows and both were scored. */
const fullBoard = (): Partial<BoardResults> => ({
  targetOutputs: {
    "target-A": ["A one", "A two"],
    "target-B": ["B one", "B two"],
  },
  targetMetadata: {
    "target-A": [
      { cost: 0.1, duration: 100, traceId: "trace-a0" },
      { cost: 0.2, duration: 200 },
    ],
    "target-B": [
      { cost: 0.3, duration: 300 },
      { cost: 0.4, duration: 400 },
    ],
  },
  evaluatorResults: {
    "target-A": {
      exact: [
        { status: "processed", passed: true, score: 1 },
        { status: "processed", passed: false, score: 0 },
      ],
    },
    "target-B": {
      exact: [
        { status: "processed", passed: true, score: 1 },
        { status: "processed", passed: true, score: 1 },
      ],
    },
  },
  errors: {},
});

const EVALUATORS = [{ id: "exact" }, { id: "tone" }];

const carryOver = ({
  scope,
  results,
}: {
  scope: ExecutionScope;
  results?: Partial<BoardResults>;
}) =>
  planBoardCarryOver({
    targets: TARGETS,
    evaluators: EVALUATORS,
    scope,
    datasetRows: ROWS,
    results,
  });

/** The carried cell for one board position, if it was carried at all. */
const cellAt = (
  cells: CarriedOverCell[],
  { rowIndex, targetId }: { rowIndex: number; targetId: string },
) => cells.find((cell) => cell.rowIndex === rowIndex && cell.targetId === targetId);

describe("given a board with two columns that both have results", () => {
  describe("when one column is run", () => {
    /** @scenario "A run of one column carries the other columns from the board" */
    it("carries the other column's cells as they stood on the board", () => {
      const carried = carryOver({
        scope: { type: "target", targetId: "target-A" },
        results: fullBoard(),
      });

      expect(cellAt(carried, { rowIndex: 0, targetId: "target-B" })).toMatchObject({
        output: "B one",
        cost: 0.3,
        duration: 300,
      });
      expect(cellAt(carried, { rowIndex: 1, targetId: "target-B" })).toMatchObject({
        output: "B two",
        cost: 0.4,
        duration: 400,
      });
    });

    /** @scenario "A run of one column carries the other columns from the board" */
    it("does not carry the cells of the column being run", () => {
      const carried = carryOver({
        scope: { type: "target", targetId: "target-A" },
        results: fullBoard(),
      });

      expect(carried.filter((cell) => cell.targetId === "target-A")).toHaveLength(0);
    });

    /** @scenario "A run of one column carries the other columns' verdicts too" */
    it("carries the other column's verdicts", () => {
      const carried = carryOver({
        scope: { type: "target", targetId: "target-A" },
        results: fullBoard(),
      });

      expect(cellAt(carried, { rowIndex: 0, targetId: "target-B" })?.evaluatorResults).toEqual([
        {
          evaluatorId: "exact",
          result: { status: "processed", passed: true, score: 1 },
        },
      ]);
    });
  });

  describe("when every column is run", () => {
    /** @scenario "A full run carries nothing" */
    it("carries nothing, because the run covers every cell itself", () => {
      expect(carryOver({ scope: { type: "full" }, results: fullBoard() })).toEqual([]);
    });
  });

  describe("when one row is run", () => {
    /** @scenario "A run of one row carries the other rows" */
    it("carries the rows the run leaves alone", () => {
      const carried = carryOver({
        scope: { type: "rows", rowIndices: [0] },
        results: fullBoard(),
      });

      // One carried cell per column, for the row the run left alone.
      expect(carried.map((cell) => cell.rowIndex)).toEqual([1, 1]);
      expect(cellAt(carried, { rowIndex: 1, targetId: "target-A" })?.output).toBe("A two");
      expect(cellAt(carried, { rowIndex: 1, targetId: "target-B" })?.output).toBe("B two");
    });
  });
});

describe("given a board with a column that answered only its first row", () => {
  describe("when a different column is run", () => {
    /** @scenario "A cell with nothing on the board is not carried" */
    it("carries only the row that has something on it", () => {
      const carried = carryOver({
        scope: { type: "target", targetId: "target-A" },
        results: {
          targetOutputs: { "target-B": ["B one"] },
          // A row holding cost but neither an output nor a failure is a
          // leftover, not a result. Carrying it would draw an empty cell with
          // a price on it.
          targetMetadata: { "target-B": [{ cost: 0.3 }, { cost: 0.9 }] },
          evaluatorResults: {},
          errors: {},
        },
      });

      expect(carried).toHaveLength(1);
      expect(carried[0]).toMatchObject({
        rowIndex: 0,
        targetId: "target-B",
        output: "B one",
      });
    });
  });
});

describe("given a board with a column whose first row failed", () => {
  describe("when a different column is run", () => {
    /** @scenario "A run of one column carries the other columns' failures too" */
    it("carries the failure as it stood on the board", () => {
      const carried = carryOver({
        scope: { type: "target", targetId: "target-A" },
        results: {
          targetOutputs: {},
          targetMetadata: {
            "target-B": [{ domainError: { code: "http_error" } as never }],
          },
          evaluatorResults: {},
          errors: { "target-B": ["http_error"] },
        },
      });

      expect(carried).toHaveLength(1);
      expect(carried[0]).toMatchObject({
        rowIndex: 0,
        targetId: "target-B",
        error: "http_error",
      });
    });
  });
});

describe("given a board with no results at all", () => {
  describe("when one column is run", () => {
    /** @scenario "A run with no board behind it carries nothing" */
    it("carries nothing", () => {
      expect(carryOver({ scope: { type: "target", targetId: "target-A" } })).toEqual([]);
    });
  });
});

const boardWithTwoEvaluators = (): Partial<BoardResults> => {
  const board = fullBoard();
  return {
    ...board,
    evaluatorResults: {
      ...board.evaluatorResults,
      "target-A": {
        ...board.evaluatorResults?.["target-A"],
        tone: [{ status: "processed", label: "kind" }],
      },
    },
  };
};

describe("given a board scored by two evaluators", () => {
  describe("when one evaluator is rerun on the first row of one column", () => {
    const rerun = () =>
      carryOver({
        scope: {
          type: "evaluator",
          rowIndex: 0,
          targetId: "target-A",
          evaluatorId: "exact",
          targetOutput: "A one",
          traceId: "trace-a0",
        },
        results: boardWithTwoEvaluators(),
      });

    /** @scenario "Rerunning one cell's evaluator carries that cell's output" */
    it("carries that cell's output, cost and trace", () => {
      expect(cellAt(rerun(), { rowIndex: 0, targetId: "target-A" })).toMatchObject({
        output: "A one",
        cost: 0.1,
        traceId: "trace-a0",
      });
    });

    /** @scenario "Rerunning one cell's evaluator carries that cell's output" */
    it("carries the other evaluator's verdict but not the one being rerun", () => {
      expect(cellAt(rerun(), { rowIndex: 0, targetId: "target-A" })?.evaluatorResults).toEqual([
        { evaluatorId: "tone", result: { status: "processed", label: "kind" } },
      ]);
    });

    /** @scenario "Rerunning one cell's evaluator carries that cell's output" */
    it("still carries the rerun evaluator's verdicts on the other rows", () => {
      expect(
        cellAt(rerun(), { rowIndex: 1, targetId: "target-A" })?.evaluatorResults,
      ).toContainEqual({
        evaluatorId: "exact",
        result: { status: "processed", passed: false, score: 0 },
      });
    });
  });

  describe("when one evaluator is rerun on a cell with no saved output to reuse", () => {
    const rerun = () =>
      carryOver({
        scope: { type: "evaluator", rowIndex: 0, targetId: "target-A", evaluatorId: "exact" },
        results: boardWithTwoEvaluators(),
      });

    /** @scenario "Rerunning an evaluator without a saved output leaves that cell to the run" */
    it("does not carry that cell", () => {
      expect(cellAt(rerun(), { rowIndex: 0, targetId: "target-A" })).toBeUndefined();
    });

    /** @scenario "Rerunning an evaluator without a saved output leaves that cell to the run" */
    it("still carries the column's other rows", () => {
      expect(cellAt(rerun(), { rowIndex: 1, targetId: "target-A" })?.output).toBe("A two");
    });
  });

  describe("when one evaluator is run on all rows of one column", () => {
    const runAll = () =>
      carryOver({
        scope: {
          type: "evaluator-all-rows",
          targetId: "target-A",
          evaluatorId: "exact",
          precomputedTargetOutputs: { 0: "A one", 1: "A two" },
          traceIds: { 0: "trace-a0" },
        },
        results: boardWithTwoEvaluators(),
      });

    /** @scenario "Running an evaluator on all rows carries every row's output" */
    it("carries every row's output of that column", () => {
      const carried = runAll();
      expect(cellAt(carried, { rowIndex: 0, targetId: "target-A" })?.output).toBe("A one");
      expect(cellAt(carried, { rowIndex: 1, targetId: "target-A" })?.output).toBe("A two");
    });

    /** @scenario "Running an evaluator on all rows carries every row's output" */
    it("carries no verdict of that evaluator for that column", () => {
      const verdicts = runAll()
        .filter((cell) => cell.targetId === "target-A")
        .flatMap((cell) => cell.evaluatorResults.map((verdict) => verdict.evaluatorId));
      expect(verdicts).toEqual(["tone"]);
    });
  });
});

describe("given a board holding a verdict of an evaluator that was removed", () => {
  describe("when one column is run", () => {
    /** @scenario "A verdict of an evaluator no longer on the workbench is not carried" */
    it("does not carry the removed evaluator's verdict", () => {
      const board = fullBoard();
      const carried = carryOver({
        scope: { type: "target", targetId: "target-A" },
        results: {
          ...board,
          evaluatorResults: {
            "target-B": {
              ...board.evaluatorResults?.["target-B"],
              removed: [{ status: "error", details: "Evaluator cannot be reached" }],
            },
          },
        },
      });

      expect(
        carried.flatMap((cell) => cell.evaluatorResults.map((verdict) => verdict.evaluatorId)),
      ).toEqual(["exact", "exact"]);
    });
  });
});

describe("given a comparison that judged two columns", () => {
  const comparison = { variants: ["target-A", "target-B"] };
  const verdict = { status: "processed", label: "target-A" };
  const chip = { id: "judge", comparison } as EvaluatorConfig;
  const column = { id: "judge-column", type: "evaluator", comparison } as TargetConfig;
  const third = { ...TARGETS[0]!, id: "target-C" };
  const carriedVerdicts = (targetId: string) =>
    planBoardCarryOver({
      targets: [...TARGETS, third, column],
      evaluators: [chip],
      scope: { type: "target", targetId },
      datasetRows: ROWS,
      results: {
        targetOutputs: { "target-A": ["A one", "A two"], "target-B": ["B one", "B two"] },
        evaluatorResults: {
          "target-A": { judge: [verdict, verdict] },
          "judge-column": { "judge-column": [verdict, verdict] },
        },
      } as Partial<BoardResults>,
    }).flatMap(({ targetId: carriedFor, evaluatorResults }) =>
      evaluatorResults.map(({ evaluatorId }) => `${carriedFor}:${evaluatorId}`),
    );

  /** @scenario "A verdict the run judges again is not carried from the board" */
  it.each(["target-A", "target-B"])("leaves its verdicts to a run of %s", (targetId) => {
    expect(carriedVerdicts(targetId)).toEqual([]);
  });

  /** @scenario "Running a column no comparison judges leaves the verdicts alone" */
  it("carries both verdicts through a run of a column it does not judge", () => {
    expect(carriedVerdicts("target-C").toSorted()).toEqual([
      "judge-column:judge-column",
      "judge-column:judge-column",
      "target-A:judge",
      "target-A:judge",
    ]);
  });
});
