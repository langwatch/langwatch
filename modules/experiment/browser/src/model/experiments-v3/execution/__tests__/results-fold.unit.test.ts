import { describe, expect, it } from "vitest";

import { createInitialResults } from "../../types.ts";
import { applyEvaluatorResult, applyTargetOutput } from "../results-fold.ts";

const cell = { rowIndex: 0, targetId: "t1" };

describe("given an output that arrives after one of its verdicts", () => {
  /** @scenario "An output that arrives after its verdict waits only for the others" */
  it("marks only the evaluators without a verdict as running", () => {
    const judged = applyEvaluatorResult({
      results: createInitialResults(),
      ...cell,
      evaluatorId: "e1",
      result: { status: "processed", score: 1 },
    });

    const { runningEvaluators } = applyTargetOutput({
      results: judged,
      ...cell,
      output: "answer",
      evaluatorIds: ["e1", "e2"],
    });

    expect([...(runningEvaluators ?? [])]).toEqual(["0:t1:e2"]);
  });
});
