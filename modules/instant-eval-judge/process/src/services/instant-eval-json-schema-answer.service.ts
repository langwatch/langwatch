/**
 * A JSON answer checked against the caller's own schema, ending in a named failure rather than a
 * guess, and whether a schema can be sent as an LLM tool at all. `format` is an annotation here.
 * Drafts 07, 2019-09 and 2020-12 are supported. Decision: modules/instant-eval-judge/adrs/004.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import { checkInstantEvalJsonSchemaSize } from "@langwatch/instant-eval-judge-contract/json-schema-size";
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

/** `inlineRefs: false`: inlining copies a `$ref` target into every use, so code grows with each. */
const options = {
  inlineRefs: false,
  strict: false,
  ownProperties: true,
  allErrors: false,
  validateFormats: false,
  code: { regExp: patternAsAnnotation },
} as const;

type Validate = (data: unknown) => boolean;

export class InstantEvalJsonSchemaAnswerService {
  /** One compile per schema object, so a completion's checks share it; freed with the call. */
  private readonly compiled = new WeakMap<object, Validate>();

  private constructor() {}

  static create(): InstantEvalJsonSchemaAnswerService {
    return new InstantEvalJsonSchemaAnswerService();
  }

  /** Whether `json` is valid against `schema`, the caller's own and never a rewritten copy. */
  isValidAgainst({ schema, json }: { schema: unknown; json: unknown }): boolean {
    return this.compile(schema)(json);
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
    let text: string;
    try {
      text = JSON.stringify(input);
    } catch {
      return { outcome: "failed", failure: "not_json" };
    }
    return this.checkAnswerText({ schema, text });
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
    if (checkInstantEvalJsonSchemaSize(schema).outcome !== "within") return false;
    if (hasPatternProperties(schema)) return false;
    try {
      this.compile(schema);
      return true;
    } catch {
      return false;
    }
  }

  private compile(schema: unknown): Validate {
    if (typeof schema !== "object" || schema === null) return compile(schema);
    const cached = this.compiled.get(schema);
    if (cached) return cached;
    const validate = compile(schema);
    this.compiled.set(schema, validate);
    return validate;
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
  const ajv = draftFor(declared);
  // Ajv compares non-scalar items pair by pair, so the answer's length would square the cost.
  ajv.removeKeyword("uniqueItems");
  ajv.addKeyword({
    keyword: "uniqueItems",
    type: "array",
    schemaType: "boolean",
    validate: (isUnique: boolean, items: unknown[]) => !isUnique || hasDistinctItems(items),
  });
  return ajv;
}

function draftFor(declared: string): Ajv {
  if (declared.includes("2020-12")) return new Ajv2020(options);
  if (declared.includes("2019-09")) return new Ajv2019(options);
  return new Ajv(options);
}

/** One pass over the items, each read as canonical JSON: equal values read the same. */
function hasDistinctItems(items: readonly unknown[]): boolean {
  const seen = new Set<string>();
  for (const item of items) {
    const key = canonicalJsonOf(item);
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

type Pending =
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "value"; value: unknown }>;

/** JSON with every object's keys sorted, written without recursion so no depth overflows it. */
function canonicalJsonOf(value: unknown): string {
  const out: string[] = [];
  const pending: Pending[] = [{ kind: "value", value }];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    if (next.kind === "text") out.push(next.text);
    else for (const part of partsOf(next.value).toReversed()) pending.push(part);
  }
  return out.join("");
}

/** One value as its opening text, its members in order and its closing text. */
function partsOf(value: unknown): Pending[] {
  const text = (part: string): Pending => ({ kind: "text", text: part });
  if (typeof value !== "object" || value === null) return [text(JSON.stringify(value) ?? "null")];
  const members: [string | undefined, unknown][] = Array.isArray(value)
    ? value.map((item) => [undefined, item])
    : Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1));
  const parts: Pending[] = [text(Array.isArray(value) ? "[" : "{")];
  members.forEach(([key, member], index) => {
    if (index > 0) parts.push(text(","));
    if (key !== undefined) parts.push(text(`${JSON.stringify(key)}:`));
    parts.push({ kind: "value", value: member });
  });
  parts.push(text(Array.isArray(value) ? "]" : "}"));
  return parts;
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
  const pending: unknown[] = [schema];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if (typeof node !== "object" || node === null) continue;
    const parts = schemaPartsOf(node);
    if (parts === "patternProperties") return true;
    for (const part of parts) pending.push(part);
  }
  return false;
}

/** The schemas one node holds, or that it uses patternProperties itself. */
function schemaPartsOf(node: object): unknown[] | "patternProperties" {
  if (Array.isArray(node)) return node;
  const parts: unknown[] = [];
  for (const [key, value] of Object.entries(node)) {
    if (key === "patternProperties") return "patternProperties";
    if (LITERALS.includes(key)) continue;
    const isNameMap = NAMED_MAPS.includes(key) && typeof value === "object" && value !== null;
    parts.push(...(isNameMap ? Object.values(value) : [value]));
  }
  return parts;
}

/** Iterative: an LLM's answer can nest deeper than the call stack. */
function hasInfiniteNumber(value: unknown): boolean {
  const pending: unknown[] = [value];
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    if (typeof node === "number" && !Number.isFinite(node)) return true;
    if (typeof node === "object" && node !== null) {
      for (const child of Object.values(node)) pending.push(child);
    }
  }
  return false;
}
