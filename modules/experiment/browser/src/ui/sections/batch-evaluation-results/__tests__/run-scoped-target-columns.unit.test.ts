import type { ExperimentRunWithItems } from "@langwatch/experiment-contract";
/**
 * Which target columns a run renders.
 * @see specs/batch-evaluation-results/target-column-identity.feature
 */
import { describe, expect, it } from "vitest";

import { WHOLE_RUN_COMPLETENESS } from "../../../../__tests__/run-completeness.fixture.ts";
import { transformBatchEvaluationData } from "../../batch-evaluation-results.types.ts";

const TARGETS = [
  { id: "target-classifier", name: "classifier", type: "prompt" },
  { id: "target-summarizer", name: "summarizer", type: "prompt" },
];

const runWithRowsFor = (targetIds: string[]): ExperimentRunWithItems => ({
  experimentId: "exp-1",
  runId: "run-1",
  projectId: "proj-1",
  completeness: WHOLE_RUN_COMPLETENESS,
  targets: TARGETS,
  dataset: targetIds.map((targetId) => ({
    index: 0,
    targetId,
    entry: { input: "a question" },
    predicted: { output: "an answer" },
    cost: 0.001,
    duration: 400,
  })),
  evaluations: [],
  timestamps: { createdAt: 1, updatedAt: 1 },
});

describe("given a run whose Targets snapshot lists the whole board", () => {
  describe("when the run holds rows for one target only", () => {
    /** @scenario "A run scoped to one target renders only that target" */
    it("keeps the target with rows and drops the other", () => {
      const result = transformBatchEvaluationData(runWithRowsFor(["target-classifier"]));

      expect(result.targetColumns.map((c) => c.id)).toEqual(["target-classifier"]);
    });
  });

  describe("when the run holds rows for every target", () => {
    it("keeps them all", () => {
      const result = transformBatchEvaluationData(
        runWithRowsFor(["target-classifier", "target-summarizer"]),
      );

      expect(result.targetColumns.map((c) => c.id)).toEqual([
        "target-classifier",
        "target-summarizer",
      ]);
    });
  });

  describe("when the run has produced no rows yet", () => {
    /** @scenario "A run that has produced no rows yet keeps every declared target" */
    it("keeps every declared target so the table is not empty", () => {
      const result = transformBatchEvaluationData(runWithRowsFor([]));

      expect(result.targetColumns.map((c) => c.id)).toEqual([
        "target-classifier",
        "target-summarizer",
      ]);
    });
  });

  describe("when a comparison evaluator is a target of its own", () => {
    /** @scenario "A comparison column keeps its place though it owns no rows" */
    it("keeps it, though it holds a verdict rather than an output row", () => {
      const run = runWithRowsFor(["target-classifier", "target-summarizer"]);
      run.targets = [...TARGETS, { id: "cmp-1", name: "Comparison", type: "evaluator" }];
      run.evaluations = [
        {
          evaluator: "cmp-1",
          status: "processed",
          index: 0,
          label: "classifier",
          inputs: {
            candidates: [
              { id: "target-classifier", output: "an answer" },
              { id: "target-summarizer", output: "another answer" },
            ],
            row_index: 0,
          },
        },
      ];

      const result = transformBatchEvaluationData(run);

      expect(result.targetColumns.map((c) => c.id)).toContain("cmp-1");
    });
  });

  describe("when two declared targets share one name", () => {
    /** @scenario "A same-named target keeps one label across the runs it is compared in" */
    it("labels the second target the same way whichever run holds its rows", () => {
      const sameNamedBoard = [
        { id: "target-a", name: "classifier", type: "prompt" },
        { id: "target-b", name: "classifier", type: "prompt" },
      ];

      const labelFor = (targetIds: string[]): string | undefined => {
        const run = runWithRowsFor(targetIds);
        run.targets = sameNamedBoard;
        return transformBatchEvaluationData(run).targetColumns.find(
          (column) => column.id === "target-b",
        )?.displayName;
      };

      // Compare mode merges columns by target id across runs, so a label that
      // moved with a run's own coverage would name one target two ways.
      expect(labelFor(["target-a", "target-b"])).toBe("classifier (2)");
      expect(labelFor(["target-b"])).toBe("classifier (2)");
    });
  });

  describe("when an evaluation names a target that has no dataset row", () => {
    it("keeps that target, because the run did execute it", () => {
      const run = runWithRowsFor(["target-classifier"]);
      run.evaluations = [
        {
          evaluator: "exact-match",
          targetId: "target-summarizer",
          status: "processed",
          index: 0,
          score: 1,
        },
      ];

      const result = transformBatchEvaluationData(run);

      expect(result.targetColumns.map((c) => c.id)).toEqual([
        "target-classifier",
        "target-summarizer",
      ]);
    });
  });
});

describe("given a run that stored an entry for a target and one that stored none of its own", () => {
  /** @scenario The results page offers thumbs only on a cell the run stored for that target */
  it("marks a cell as the target's own result only when its entry names that target", () => {
    const named = transformBatchEvaluationData(runWithRowsFor(["target-classifier"]));
    const unnamed = transformBatchEvaluationData({
      ...runWithRowsFor(["target-classifier"]),
      dataset: [
        {
          index: 0,
          entry: { input: "a question" },
          predicted: { output: "an answer" },
          cost: 0.001,
          duration: 400,
        },
      ],
    });

    expect(named.rows[0]?.targets["target-classifier"]?.hasOwnResult).toBe(true);
    expect(
      Object.values(unnamed.rows[0]?.targets ?? {}).every((cell) => cell.hasOwnResult === false),
    ).toBe(true);
  });
});
