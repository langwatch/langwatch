/**
 * What the card Langy shows before it lets an evaluator that runs cost more says.
 * Spec: specs/langy/langy-spending-confirmation.feature
 */
import {
  paidSettingsChangeWords,
  type EvaluatorSpendingPreview,
} from "@langwatch/evaluator-contract";

/** The changes as they read before "for" and the evaluator, with the label that moves, if any. */
export function spendingChangeWords({
  preview: { settings, added, isAnotherWorkflowVersion },
  label,
}: {
  preview: EvaluatorSpendingPreview;
  label?: string;
}): string {
  const to = label === undefined ? "" : ` to ${label}`;
  const noun = added.questions.length === 1 ? "question" : "questions";
  return listed([
    ...paidSettingsChangeWords({ ...settings, ...(label === undefined ? {} : { label }) }),
    ...(added.questions.length === 0 ? [] : [`add the ${noun} ${listed(added.questions)}${to}`]),
    ...(added.reason ? [`add a question for the reason${to}`] : []),
    ...(isAnotherWorkflowVersion ? ["run another version of the workflow"] : []),
  ]);
}

function listed(words: readonly string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words.at(-1)}`;
}

/** How many online evaluations the change reaches at once. */
export function runningSentence({ running }: EvaluatorSpendingPreview): string {
  return running.length === 1
    ? "1 online evaluation that is on uses it."
    : `${running.length} online evaluations that are on use it.`;
}
