/**
 * An answer's text to parsed JSON to the caller's schema, ending in a named failure rather than a
 * guess. Format checking is switched off on purpose: `format` is an annotation here.
 * Drafts 07, 2019-09 and 2020-12 are supported; any other `$schema` is not.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import Ajv from "ajv";
import Ajv2019 from "ajv/dist/2019.js";
import Ajv2020 from "ajv/dist/2020.js";

export type AnswerFailure =
  | "no_answer"
  | "not_json"
  | "schema_not_checkable"
  | "does_not_match_schema";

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
  const text = typeof declared === "string" ? declared : "";
  return classFor(text).compile(schema as object) as Validate;
}

function classFor(declared: string): Ajv {
  if (declared.includes("2020-12")) return new Ajv2020(options);
  if (declared.includes("2019-09")) return new Ajv2019(options);
  return new Ajv(options);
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
  try {
    if (!isValidAgainst({ schema, json })) {
      return { outcome: "failed", failure: "does_not_match_schema" };
    }
  } catch {
    return { outcome: "failed", failure: "schema_not_checkable" };
  }
  return { outcome: "valid", json };
}
