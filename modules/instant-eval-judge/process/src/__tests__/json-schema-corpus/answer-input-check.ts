/**
 * The input an LLM gave the tool, checked as the caller would read it. A number too large for JSON
 * is no JSON value: writing it out would turn it into null, a copy the model never gave.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import { type AnswerCheck, checkAnswerText } from "./answer-check.ts";

export function checkAnswerInput({
  schema,
  input,
}: {
  schema: unknown;
  input: unknown;
}): AnswerCheck {
  if (hasInfiniteNumber(input)) return { outcome: "failed", failure: "not_json" };
  return checkAnswerText({ schema, text: JSON.stringify(input) });
}

function hasInfiniteNumber(value: unknown): boolean {
  if (typeof value === "number") return !Number.isFinite(value);
  return (
    typeof value === "object" && value !== null && Object.values(value).some(hasInfiniteNumber)
  );
}
