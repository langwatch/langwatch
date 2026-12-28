import { rowVerdict } from "../results-view-verdict.ts";
import { DEFAULT_RESULTS_VIEW, type ResultsView } from "../results-view.ts";
import type { EvaluationResults, EvaluatorConfig, TargetConfig } from "../types.ts";

export const target = (id: string, type: TargetConfig["type"] = "prompt"): TargetConfig => ({
  id,
  type,
  inputs: [],
  outputs: [],
  mappings: {},
});
export const evaluator = (id: string): EvaluatorConfig => ({
  id,
  evaluatorType: "langevals/exact_match",
  inputs: [],
  mappings: {},
});

export const passed = (score?: number) => ({ status: "processed", passed: true, score });
export const failed = (score?: number) => ({ status: "processed", passed: false, score });

export const resultsOf = (
  partial: Partial<Pick<EvaluationResults, "targetOutputs" | "errors" | "evaluatorResults">>,
): EvaluationResults => ({
  status: "idle",
  targetOutputs: { a: ["x"] },
  targetMetadata: {},
  errors: {},
  evaluatorResults: {},
  ...partial,
});

export const targets = [target("a"), target("b")];
export const evaluators = [evaluator("e1"), evaluator("e2")];
export const verdictOf = (results: EvaluationResults, rowIndex = 0, scope = {}) =>
  rowVerdict({ rowIndex, targets, evaluators, results, ...scope });
export const viewOf = (view: Partial<ResultsView>): ResultsView => ({
  ...DEFAULT_RESULTS_VIEW,
  ...view,
});
