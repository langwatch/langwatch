/**
 * What a save looks for in a judge's prompt: a condition it opens and never closes, which a run
 * would send to the model as text.
 * @see modules/evaluation/specs/judge-prompt-conditions.feature
 */
import {
  type Evaluator,
  type EvaluatorConfig,
  evaluatorOwnSettingsOf,
  isPromptJudgeEvaluator,
  judgeTextsOf,
  promptConditionCheckOf,
} from "@langwatch/evaluator-contract";

const recordOf = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null ? { ...value } : {};

/** The texts of a judge's prompt; none for any other evaluator. */
function promptTextsOf(config: unknown): string[] {
  const { evaluatorType } = recordOf(config);
  if (typeof evaluatorType !== "string" || !isPromptJudgeEvaluator(evaluatorType)) return [];
  // A config written before `settings` existed holds its prompt at the top level.
  const own = evaluatorOwnSettingsOf(config);
  return own.kind === "none" ? [] : judgeTextsOf(own.settings);
}

/** The unclosed condition a save would bring in; a text already in the stored evaluator stays. */
export function savedPromptCheckOf({
  config,
  stored,
}: {
  config: EvaluatorConfig;
  stored?: Pick<Evaluator, "config"> | undefined;
}): ReturnType<typeof promptConditionCheckOf> {
  const kept = promptTextsOf(stored?.config);
  for (const text of promptTextsOf(config)) {
    const check = promptConditionCheckOf(text);
    if (check.kind === "unclosed" && !kept.includes(text)) return check;
  }
  return { kind: "closed" };
}
