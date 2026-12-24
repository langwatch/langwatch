/**
 * Names the provider behind a judge's failure, whichever kind of model judges.
 * @see modules/evaluation/specs/online-evaluation-llm-judge.feature
 */
import { providerErrorTextOf } from "@langwatch/evaluation-contract";
import { type DecisionModelResolution, modelProviders } from "@langwatch/model-provider-contract";

import type { CausedEvaluationResult } from "./evaluation-failure-cause.rules.ts";

/** The provider of a judge's model as the settings page names it; a custom one is "". */
export function judgeProviderNameOf(model: string | undefined): string {
  const key = model?.split("/")[0] ?? "";
  return Object.hasOwn(modelProviders, key) && key !== "custom"
    ? modelProviders[key as keyof typeof modelProviders].name
    : "";
}

/** An own decision model's error with its provider named; LangWatch's own judge names none. */
export function decisionJudgeResultOf({
  resolved,
  result,
}: {
  resolved: DecisionModelResolution;
  result: CausedEvaluationResult;
}): CausedEvaluationResult {
  if (result.status !== "error" || resolved.kind === "langwatch") return result;
  const provider = judgeProviderNameOf(resolved.model);
  return { ...result, details: providerErrorTextOf({ provider, text: result.details }) };
}
