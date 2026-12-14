/**
 * An answer's text to parsed JSON to the caller's schema, ending in a named failure rather than a
 * guess. `format` is an annotation here, not checked, as in ajv's default for draft 2020-12.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import Ajv from "ajv";
import Ajv2020 from "ajv/dist/2020.js";

export type AnswerFailure = "no_answer" | "not_json" | "does_not_match_schema";

export type AnswerCheck =
  | Readonly<{ outcome: "valid"; json: unknown }>
  | Readonly<{ outcome: "failed"; failure: AnswerFailure }>;

const options = {
  strict: false,
  ownProperties: true,
  allErrors: false,
  validateFormats: false,
} as const;

type Validate = (data: unknown) => boolean;

/** The draft-07 class unless the schema says it is newer: the 2020 class throws on draft-07. */
function compile(schema: unknown): Validate {
  const declared =
    typeof schema === "object" && schema !== null && !Array.isArray(schema)
      ? (schema as Record<string, unknown>).$schema
      : undefined;
  const is2020 = typeof declared === "string" && declared.includes("2020-12");
  const ajv = is2020 ? new Ajv2020(options) : new Ajv(options);
  return ajv.compile(schema as object) as Validate;
}

/** Whether `json` is valid against `schema`, the caller's own and never a rewritten copy. */
export function isValidAgainst({ schema, json }: { schema: unknown; json: unknown }): boolean {
  return compile(schema)(json);
}

/** Text from an answer, or none when the backend gave no text at all. */
export function checkAnswerText({
  schema,
  text,
}: {
  schema: unknown;
  text: string | undefined;
}): AnswerCheck {
  if (text === undefined) return { outcome: "failed", failure: "no_answer" };
  let json: unknown;
  try {
    json = JSON.parse(text) as unknown;
  } catch {
    return { outcome: "failed", failure: "not_json" };
  }
  if (!isValidAgainst({ schema, json })) {
    return { outcome: "failed", failure: "does_not_match_schema" };
  }
  return { outcome: "valid", json };
}
