/** Whether an evaluation passed, as the counts read it. */

import type { ElasticSearchEvaluation } from "@langwatch/trace-contract";

/** As much of an evaluation as the reading needs. */
export type EvaluationVerdictReading = Pick<ElasticSearchEvaluation, "status" | "passed" | "score">;

export const evaluationPassed = (evaluation: EvaluationVerdictReading) => {
  if (evaluation.status !== "processed") {
    return undefined;
  }

  if (evaluation.passed !== undefined && evaluation.passed !== null) {
    return evaluation.passed;
  }

  // TODO: replace this heuristic of .score != 0 with proper threshold definitions on the evaluators
  if (evaluation.score && evaluation.score < 0.3) {
    return false;
  }

  return true;
};
