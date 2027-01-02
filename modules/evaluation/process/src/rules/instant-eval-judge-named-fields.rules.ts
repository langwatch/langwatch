/**
 * The fields a run carries beside a judge's own, such as a `policy` a caller sends or a variable an
 * online evaluation selects: a decision judge reads those its prompt names.
 * @see modules/instant-eval/specs/instant-eval-judge-model.feature
 */
import { promptVariablesOf } from "@langwatch/evaluator-contract";

import { INSTANT_EVAL_PROMPT_PLACEHOLDER } from "./instant-eval-judge-question.rules.ts";

type Fields = Readonly<Record<string, unknown>>;

function isBlank(value: unknown): boolean {
  return value === null || (typeof value === "string" && value.trim() === "");
}

/**
 * The prompt and the data with those fields in it; the judge's own fields win a shared name. One
 * given empty leaves the prompt, as it does for an LLM judge; one not given stays as written.
 */
export function withNamedFields({
  prompt,
  data,
  placeholders = {},
}: {
  prompt: string;
  data: Record<string, unknown>;
  placeholders?: Fields | undefined;
}): { prompt: string; data: Record<string, unknown> } {
  const given = Object.entries(placeholders).filter(
    ([name, value]) => value !== undefined && !Object.hasOwn(data, name),
  );
  if (given.length === 0) return { prompt, data };
  const names = new Set(promptVariablesOf(prompt));
  const named = Object.fromEntries(given.filter(([name]) => names.has(name)));
  const filled = prompt.replace(INSTANT_EVAL_PROMPT_PLACEHOLDER, (whole, name: string) =>
    Object.hasOwn(named, name) && isBlank(named[name]) ? "" : whole,
  );
  return { prompt: filled.trim() ? filled : prompt, data: { ...data, ...named } };
}
