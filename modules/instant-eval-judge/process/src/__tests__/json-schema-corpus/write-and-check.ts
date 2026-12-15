/**
 * Writes a verdict out as the rule says and checks the text against the caller's schema.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import type {
  InstantEvalJsonSchemaFit,
  InstantEvalVerdict,
} from "@langwatch/instant-eval-judge-contract";

import { checkAnswerText } from "./answer-check.ts";
import type { RunOutcome } from "./run-outcome.ts";

export function writeAndCheck({
  fit,
  schema,
  verdict,
}: {
  fit: Extract<InstantEvalJsonSchemaFit, { outcome: "fits" }>;
  schema: unknown;
  verdict: InstantEvalVerdict | undefined;
}): RunOutcome {
  if (!verdict) return { outcome: "failed", failure: "no_answer" };
  const filling = fit.fill({ verdict, answeredBy: "decision" });
  if (filling.outcome === "not_filled") return { outcome: "failed", failure: filling.reason };
  const checked = checkAnswerText({ schema, text: filling.content });
  if (checked.outcome === "failed") return { outcome: "failed", failure: checked.failure };
  return { outcome: "valid", json: checked.json };
}
