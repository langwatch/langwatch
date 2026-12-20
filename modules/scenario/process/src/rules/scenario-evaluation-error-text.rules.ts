import { evaluatorErrorTextOf } from "@langwatch/evaluation-contract";
import type { ScenarioEvaluationResult } from "@langwatch/scenario-contract";

/** Each errored evaluation's details as stored and shown: its hint, and no key-shaped text. */
export function withSafeEvaluationErrors(
  evaluations: readonly ScenarioEvaluationResult[],
): ScenarioEvaluationResult[] {
  return evaluations.map((evaluation) =>
    evaluation.status === "error"
      ? { ...evaluation, details: evaluatorErrorTextOf(evaluation.details) }
      : evaluation,
  );
}
