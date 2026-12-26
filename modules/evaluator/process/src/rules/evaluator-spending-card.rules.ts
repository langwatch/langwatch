/**
 * What the card Langy shows before it changes the model of an evaluator that runs says.
 * Spec: specs/langy/langy-spending-confirmation.feature
 */
import type { EvaluatorSpendingPreview } from "@langwatch/evaluator-contract";

/** The change as it reads before "for" and the evaluator, by the label that moves, if one does. */
export function modelChangeWords({
  from,
  to,
  label,
}: {
  from: string;
  to: string;
  label?: string;
}): string {
  const model = label === undefined ? "the judge model" : `the judge model of ${label}`;
  return `change ${model} from ${modelName(from)} to ${modelName(to)}`;
}

/** How many online evaluations the change reaches at once. */
export function runningSentence({ runningCount }: EvaluatorSpendingPreview): string {
  return runningCount === 1
    ? "1 online evaluation that is on uses it."
    : `${runningCount} online evaluations that are on use it.`;
}

function modelName(model: string): string {
  return model || "the default model";
}
