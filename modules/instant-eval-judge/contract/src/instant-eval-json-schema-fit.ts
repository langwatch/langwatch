/**
 * Whether a decision can fill a caller's JSON schema without inventing anything, and how: which
 * question to ask, how the answer becomes JSON. A refusal means "send it to an LLM".
 * The completion behind chat completions and Responses calls it (ADR-004).
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import {
  type JsonSchemaField,
  type JsonSchemaFields,
  readJsonSchemaFields,
} from "./instant-eval-json-schema-fields.ts";
import {
  fillJsonSchema,
  type InstantEvalJsonSchemaAnsweredBy,
  type InstantEvalJsonSchemaFilling,
} from "./instant-eval-json-schema-fill.ts";
import { isJsonSchemaVerdictDefined } from "./instant-eval-json-schema-meaning.ts";
import { jsonSchemaQuestionOf } from "./instant-eval-json-schema-question.ts";
import type { InstantEvalJsonSchemaRefusal } from "./instant-eval-json-schema-refusal.ts";
import type { InstantEvalQuestion, InstantEvalVerdict } from "./instant-eval-judge.api.ts";

export type InstantEvalJsonSchemaFit =
  | Readonly<{
      outcome: "fits";
      /** Ask this of a decision backend. */
      question: InstantEvalQuestion;
      /** The property the decision fills. */
      verdictField: string;
      /** Set when the probability of yes will be written into a property. */
      scoreField?: string;
      /** The JSON text of the message content for what the backend answered. */
      fill(input: {
        verdict: InstantEvalVerdict;
        answeredBy: InstantEvalJsonSchemaAnsweredBy;
      }): InstantEvalJsonSchemaFilling;
    }>
  | Readonly<{ outcome: "refused"; reason: InstantEvalJsonSchemaRefusal }>;

/**
 * Whether a decision can fill `schema` (a `response_format.json_schema.schema`, as parsed JSON),
 * and what to ask. Never throws, never recurses and does no IO. The instructions go into the
 * question as they are: the rule does not interpret them.
 */
export function fitInstantEvalJsonSchema({
  schema,
  questionId,
  instructions,
}: {
  schema: unknown;
  questionId: string;
  instructions: string;
}): InstantEvalJsonSchemaFit {
  const root = readJsonSchemaFields(schema);
  if (typeof root === "string") return { outcome: "refused", reason: root };
  const plan = planOf(root);
  if (typeof plan === "string") return { outcome: "refused", reason: plan };
  const { verdict, probabilityField, written } = plan;
  return {
    outcome: "fits",
    question: jsonSchemaQuestionOf({ root, verdict, questionId, instructions }),
    verdictField: verdict.name,
    ...(probabilityField ? { scoreField: probabilityField.name } : {}),
    fill: ({ verdict: answer, answeredBy }) =>
      fillJsonSchema({ written, verdict, probabilityField, questionId, answer, answeredBy }),
  };
}

type Plan = Readonly<{
  verdict: JsonSchemaField;
  probabilityField: JsonSchemaField | undefined;
  written: readonly JsonSchemaField[];
}>;

/** Which fields are written and from what, or why they cannot all be. */
function planOf({ fields }: JsonSchemaFields): Plan | InstantEvalJsonSchemaRefusal {
  const verdict = chooseVerdict(fields);
  const probabilityField =
    typeof verdict === "string"
      ? undefined
      : fields.find((field) => isProbabilityOf({ field, verdict }));
  const isUnread = (field: JsonSchemaField) =>
    field.shape.kind === "number" && field.isRequired && field !== probabilityField;
  if (fields.some(isUnread)) return "number_meaning_unknown";
  if (typeof verdict === "string") return verdict;
  if (!isJsonSchemaVerdictDefined(verdict)) return "verdict_meaning_unknown";
  const isRequiredConstant = ({ shape, isRequired }: JsonSchemaField) =>
    isRequired && shape.kind === "constant";
  const isWritten = (field: JsonSchemaField) =>
    field === verdict || field === probabilityField || isRequiredConstant(field);
  const omitted = fields.filter((field) => !isWritten(field));
  if (omitted.some(hasTellingDefault)) return "omitted_default";
  return { verdict, probabilityField, written: fields.filter(isWritten) };
}

/** The one property the decision fills, or the refusal for having none or several. */
function chooseVerdict(
  fields: readonly JsonSchemaField[],
): JsonSchemaField | InstantEvalJsonSchemaRefusal {
  const candidates = fields.filter(({ shape }) => ["boolean", "choices"].includes(shape.kind));
  const required = candidates.filter((field) => field.isRequired);
  const [first, second] = required.length > 0 ? required : candidates;
  if (first === undefined) return "no_verdict";
  return second === undefined ? first : "more_than_one_verdict";
}

/**
 * Whether the caller says that this number is the probability of the verdict being true. No name
 * or range says so: instructions may make an undescribed `score` the share of anything.
 */
function isProbabilityOf({
  field: { name, shape, words },
  verdict,
}: {
  field: JsonSchemaField;
  verdict: JsonSchemaField;
}): boolean {
  if (verdict.shape.kind !== "boolean" || shape.kind !== "number") return false;
  if (shape.minimum !== 0 || shape.maximum !== 1) return false;
  if (words.title !== "" && words.title.toLowerCase() !== name.toLowerCase()) return false;
  const said = words.description.trim().replace(/^the /i, "").replace(/\.$/, "");
  return ["", '"', "'", "`"].some(
    (quote) =>
      said.replace(/^P/, "p") === `probability that ${quote}${verdict.name}${quote} is true`,
  );
}

/** Leaving a field out tells its reader the default, which the decision did not say. */
function hasTellingDefault({ shape, defaultValue }: JsonSchemaField): boolean {
  if (defaultValue === undefined || defaultValue === null) return false;
  return shape.kind !== "constant" || shape.value !== defaultValue;
}

export type {
  InstantEvalJsonSchemaAnsweredBy,
  InstantEvalJsonSchemaFilling,
  InstantEvalJsonSchemaNotFilled,
} from "./instant-eval-json-schema-fill.ts";
export {
  INSTANT_EVAL_JSON_SCHEMA_REFUSALS,
  type InstantEvalJsonSchemaRefusal,
} from "./instant-eval-json-schema-refusal.ts";
