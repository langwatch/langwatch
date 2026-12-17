/**
 * Why a schema is not filled from a decision. Each one means "send it to an LLM".
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */
export const INSTANT_EVAL_JSON_SCHEMA_REFUSALS = [
  "root_not_object",
  "unsupported_keyword",
  "invalid_schema",
  "required_field_undeclared",
  "unsafe_name",
  "reference",
  "union",
  "nullable",
  "nested_value",
  "free_text",
  "number_meaning_unknown",
  "unusable_choices",
  "more_than_one_verdict",
  "no_verdict",
  "verdict_meaning_unknown",
  "omitted_default",
] as const;

export type InstantEvalJsonSchemaRefusal = (typeof INSTANT_EVAL_JSON_SCHEMA_REFUSALS)[number];
