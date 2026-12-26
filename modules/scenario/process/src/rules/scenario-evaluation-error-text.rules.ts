import { evaluatorResultErrorTextOf } from "@langwatch/evaluation-contract";
import type {
  RecordedScenarioEvaluation,
  ScenarioEvaluationResult,
} from "@langwatch/scenario-contract";

/** Each errored evaluation's details as stored and shown: its hint, and no key-shaped text. */
export function withSafeEvaluationErrors(
  evaluations: readonly RecordedScenarioEvaluation[],
): ScenarioEvaluationResult[] {
  return evaluations.map(({ reason, ...evaluation }) =>
    evaluation.status === "error"
      ? {
          ...evaluation,
          details: evaluatorResultErrorTextOf({ details: evaluation.details, reason }),
        }
      : evaluation,
  );
}
