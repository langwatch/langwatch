/**
 * A JSON answer checked against the caller's own schema, ending in a named failure rather than a
 * guess, and whether a schema can be sent as an LLM tool at all. `format` is an annotation here.
 * Drafts 07, 2019-09 and 2020-12 are supported. Decision: modules/instant-eval-judge/adrs/004.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import Ajv, { type Options } from "ajv";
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

/**
 * A caller's `pattern` must be valid but is not enforced: its regex would run on the shared api and
 * can take exponential time. The model still receives it (ADR-004 decision 5).
 */
type RegExpEngine = NonNullable<NonNullable<Options["code"]>["regExp"]>;

const patternAsAnnotation: RegExpEngine = Object.assign(
  (pattern: string, flags: string) => {
    new RegExp(pattern, flags);
    return { test: () => true };
  },
  { code: "patternAsAnnotation" },
);

const options = {
  strict: false,
  ownProperties: true,
  allErrors: false,
  validateFormats: false,
  code: { regExp: patternAsAnnotation },
} as const;

type Validate = (data: unknown) => boolean;

export class InstantEvalJsonSchemaAnswerService {
  private constructor() {}

  static create(): InstantEvalJsonSchemaAnswerService {
    return new InstantEvalJsonSchemaAnswerService();
  }

  /** Whether `json` is valid against `schema`, the caller's own and never a rewritten copy. */
  isValidAgainst({ schema, json }: { schema: unknown; json: unknown }): boolean {
    return compile(schema)(json);
  }

  /** Text from an answer, or none when the backend gave no text at all. */
  checkAnswerText({ schema, text }: { schema: unknown; text: string | undefined }): AnswerCheck {
    if (text === undefined) return { outcome: "failed", failure: "no_answer" };
    let json: unknown;
    try {
      json = JSON.parse(text) as unknown;
    } catch {
      return { outcome: "failed", failure: "not_json" };
    }
    try {
      if (!this.isValidAgainst({ schema, json })) {
        return { outcome: "failed", failure: "does_not_match_schema" };
      }
    } catch {
      return { outcome: "failed", failure: "schema_not_checkable" };
    }
    return { outcome: "valid", json };
  }

  /** The input an LLM gave a tool, checked as the caller reads it; a non-finite number is none. */
  checkAnswerInput({ schema, input }: { schema: unknown; input: unknown }): AnswerCheck {
    if (hasInfiniteNumber(input)) return { outcome: "failed", failure: "not_json" };
    return this.checkAnswerText({ schema, text: JSON.stringify(input) });
  }

  /** Whether a schema can be an LLM tool's parameters: an object root, itself a valid schema. */
  isSendable(schema: unknown): boolean {
    if (typeof schema !== "object" || schema === null || Array.isArray(schema)) return false;
    const type = (schema as Record<string, unknown>).type;
    const isObjectType =
      type === undefined ||
      type === "object" ||
      (Array.isArray(type) && type.length === 1 && type[0] === "object");
    if (!isObjectType) return false;
    if (hasPatternProperties(schema)) return false;
    try {
      compile(schema);
      return true;
    } catch {
      return false;
    }
  }
}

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

/** Maps whose keys are names the caller chose, not keywords. */
const NAMED_MAPS: readonly string[] = [
  "properties",
  "$defs",
  "definitions",
  "dependentSchemas",
  "dependencies",
];

/** Keywords whose values are data, not schemas: never read as keywords. */
const LITERALS: readonly string[] = ["const", "enum", "default", "examples"];

/** patternProperties tests the caller's regex for real, so a schema that has it is not taken. */
function hasPatternProperties(schema: unknown): boolean {
  if (Array.isArray(schema)) return schema.some(hasPatternProperties);
  if (typeof schema !== "object" || schema === null) return false;
  return Object.entries(schema).some(([key, value]) => {
    if (key === "patternProperties") return true;
    if (LITERALS.includes(key)) return false;
    if (NAMED_MAPS.includes(key) && typeof value === "object" && value !== null) {
      return Object.values(value).some(hasPatternProperties);
    }
    return hasPatternProperties(value);
  });
}

function hasInfiniteNumber(value: unknown): boolean {
  if (typeof value === "number") return !Number.isFinite(value);
  return (
    typeof value === "object" && value !== null && Object.values(value).some(hasInfiniteNumber)
  );
}
