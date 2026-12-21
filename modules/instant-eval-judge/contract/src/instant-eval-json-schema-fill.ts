/**
 * Writes a verdict out as the caller's JSON, or names why it cannot be written.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import type { JsonSchemaField } from "./instant-eval-json-schema-fields.ts";
import type { InstantEvalVerdict } from "./instant-eval-judge.api.ts";

/** Why a verdict could not be written out; the endpoint treats each as "ask an LLM". */
export type InstantEvalJsonSchemaNotFilled =
  | "no_answer"
  | "choice_not_offered"
  | "probability_out_of_range"
  | "score_not_a_probability";

/** Who answered the verdict: a decision backend, whose probability is real, or an LLM's 1 or 0. */
export type InstantEvalJsonSchemaAnsweredBy = "decision" | "llm";

export type InstantEvalJsonSchemaFilling =
  | Readonly<{ outcome: "filled"; content: string }>
  | Readonly<{ outcome: "not_filled"; reason: InstantEvalJsonSchemaNotFilled }>;

export function fillJsonSchema({
  written,
  verdict,
  probabilityField,
  questionId,
  answer,
  answeredBy,
}: {
  /** The fields to write, in the caller's order: the verdict, the probability, the constants. */
  written: readonly JsonSchemaField[];
  verdict: JsonSchemaField;
  probabilityField: JsonSchemaField | undefined;
  questionId: string;
  answer: InstantEvalVerdict;
  answeredBy: InstantEvalJsonSchemaAnsweredBy;
}): InstantEvalJsonSchemaFilling {
  const problem = findProblem({ verdict, questionId, answer });
  if (problem) return { outcome: "not_filled", reason: problem };
  if (probabilityField && answeredBy !== "decision") {
    return { outcome: "not_filled", reason: "score_not_a_probability" };
  }
  const valueOf = (field: JsonSchemaField): unknown => {
    if (field === probabilityField) return answer.probability;
    if (field.shape.kind === "constant") return field.shape.value;
    return field.shape.kind === "choices" ? answer.label : (answer.probability ?? 0) >= 0.5;
  };
  const content = JSON.stringify(
    Object.fromEntries(written.map((field) => [field.name, valueOf(field)])),
  );
  return { outcome: "filled", content };
}

function findProblem({
  verdict,
  questionId,
  answer,
}: {
  verdict: JsonSchemaField;
  questionId: string;
  answer: InstantEvalVerdict;
}): InstantEvalJsonSchemaNotFilled | undefined {
  const { label, probability } = answer;
  if (answer.isInconclusive || answer.questionId !== questionId) return "no_answer";
  if (verdict.shape.kind === "choices") {
    if (typeof label !== "string") return "no_answer";
    return verdict.shape.options.includes(label) ? undefined : "choice_not_offered";
  }
  if (typeof probability !== "number") return "no_answer";
  return probability >= 0 && probability <= 1 ? undefined : "probability_out_of_range";
}
