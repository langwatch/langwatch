/**
 * Hand-made schemas the rule must refuse, each with the reason and a valid answer an LLM could
 * write, so every backend kind takes them through the real channels.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import { objectSchema, type SchemaFixture } from "./fixture-types.ts";

const base = { source: "hand-made", strict: false } as const;

/** A schema with an own `__proto__` property, which only parsing JSON can make. */
const protoProperty: unknown = JSON.parse(
  '{"type":"object","properties":{"__proto__":{"type":"boolean"},"ok":{"type":"boolean"}},"required":["ok"]}',
);

function nested(depth: number): Record<string, unknown> {
  let schema: Record<string, unknown> = { type: "boolean" };
  for (let level = 0; level < depth; level += 1) {
    schema = objectSchema({ properties: { inner: schema }, required: ["inner"] });
  }
  return schema;
}

function nestedValue(depth: number): Record<string, unknown> {
  let value: Record<string, unknown> | boolean = true;
  for (let level = 0; level < depth; level += 1) value = { inner: value };
  return value as Record<string, unknown>;
}

const unscored = (properties: Record<string, unknown>) =>
  objectSchema({ properties, required: Object.keys(properties) });

const unit = { type: "number", minimum: 0, maximum: 1 };

export const HAND_MADE_REFUSED: readonly SchemaFixture[] = [
  {
    ...base,
    id: "hand-made/root-array",
    family: "root",
    schema: { type: "array", items: { type: "boolean" } },
    expected: { outcome: "refused", reason: "root_not_object" },
    examples: [],
    notSendable: "A tool takes an object as its parameters, not an array.",
  },
  {
    ...base,
    id: "hand-made/root-string",
    family: "root",
    schema: { type: "string" },
    expected: { outcome: "refused", reason: "root_not_object" },
    examples: [],
    notSendable: "A tool takes an object as its parameters, not a string.",
  },
  {
    ...base,
    id: "hand-made/root-nullable-object",
    family: "root",
    schema: { type: ["object", "null"], properties: { ok: { type: "boolean" } } },
    expected: { outcome: "refused", reason: "root_not_object" },
    examples: [],
    notSendable: "A tool takes an object as its parameters, and a null root is not one.",
  },
  {
    ...base,
    id: "hand-made/root-pattern-properties",
    family: "root",
    schema: {
      ...objectSchema({ properties: { ok: { type: "boolean" } }, required: ["ok"] }),
      patternProperties: { "^x-": { type: "string" } },
    },
    expected: { outcome: "refused", reason: "unsupported_keyword" },
    examples: [{ json: { ok: true } }],
  },
  {
    ...base,
    id: "hand-made/root-additional-properties-schema",
    family: "additionalProperties",
    schema: {
      ...objectSchema({ properties: { ok: { type: "boolean" } }, required: ["ok"] }),
      additionalProperties: { type: "string" },
    },
    expected: { outcome: "refused", reason: "unsupported_keyword" },
    examples: [{ json: { ok: false, why: "short" } }],
  },
  {
    ...base,
    id: "hand-made/field-keyword-unknown",
    family: "keywords",
    schema: objectSchema({
      properties: { sentiment: { enum: ["good", "bad"], minLength: 1 } },
      required: ["sentiment"],
    }),
    expected: { outcome: "refused", reason: "unsupported_keyword" },
    examples: [{ json: { sentiment: "good" } }],
  },
  {
    ...base,
    id: "hand-made/boolean-with-custom-keyword",
    family: "keywords",
    schema: objectSchema({
      properties: { ok: { type: "boolean", "x-ui": "switch" } },
      required: ["ok"],
    }),
    expected: { outcome: "refused", reason: "unsupported_keyword" },
    examples: [{ json: { ok: true } }],
  },
  {
    ...base,
    id: "hand-made/required-is-a-string",
    family: "invalid",
    schema: { type: "object", properties: { ok: { type: "boolean" } }, required: "ok" },
    expected: { outcome: "refused", reason: "invalid_schema" },
    examples: [],
    notSendable: "A required list that is a string is not a valid schema, so no provider takes it.",
  },
  {
    ...base,
    id: "hand-made/duplicate-enum",
    family: "invalid",
    schema: objectSchema({
      properties: { pick: { enum: ["a", "a", "b"] } },
      required: ["pick"],
    }),
    expected: { outcome: "refused", reason: "invalid_schema" },
    examples: [],
    notSendable: "An enum with a repeated value is not a valid schema.",
  },
  {
    ...base,
    id: "hand-made/const-against-type",
    family: "invalid",
    schema: objectSchema({
      properties: { ok: { type: "boolean" }, version: { type: "string", const: 2 } },
      required: ["ok", "version"],
    }),
    expected: { outcome: "refused", reason: "invalid_schema" },
    examples: [],
    notSendable: "A constant that its own type forbids can never validate.",
  },
  {
    ...base,
    id: "hand-made/required-names-nothing",
    family: "required",
    schema: objectSchema({ properties: { ok: { type: "boolean" } }, required: ["ok", "missing"] }),
    expected: { outcome: "refused", reason: "required_field_undeclared" },
    examples: [{ json: { ok: true, missing: "anything" } }],
  },
  {
    ...base,
    id: "hand-made/required-without-properties",
    family: "required",
    schema: { type: "object", required: ["answer"] },
    expected: { outcome: "refused", reason: "required_field_undeclared" },
    examples: [{ json: { answer: "free" } }],
  },
  {
    ...base,
    id: "hand-made/property-named-proto",
    family: "prototype-names",
    schema: protoProperty,
    expected: { outcome: "refused", reason: "unsafe_name" },
    examples: [],
    notSendable: "A property named __proto__ is dropped by ajv and by the classifier wire.",
  },
  {
    ...base,
    id: "hand-made/option-named-proto",
    family: "prototype-names",
    schema: objectSchema({
      properties: { pick: { enum: ["__proto__", "other"] } },
      required: ["pick"],
    }),
    expected: { outcome: "refused", reason: "unsafe_name" },
    examples: [],
    notSendable: "An option named __proto__ is dropped by ajv and by the classifier wire.",
  },
  {
    ...base,
    id: "hand-made/ref-to-defs",
    family: "ref",
    schema: {
      ...objectSchema({
        properties: { verdict: { $ref: "#/$defs/yesno" } },
        required: ["verdict"],
      }),
      $defs: { yesno: { type: "boolean" } },
    },
    expected: { outcome: "refused", reason: "reference" },
    examples: [{ json: { verdict: true } }],
  },
  {
    ...base,
    id: "hand-made/recursive-tree",
    family: "recursion",
    schema: {
      ...objectSchema({
        properties: { ok: { type: "boolean" }, next: { $ref: "#/$defs/node" } },
        required: ["ok", "next"],
      }),
      $defs: {
        node: { type: "object", properties: { next: { $ref: "#/$defs/node" } } },
      },
    },
    expected: { outcome: "refused", reason: "reference" },
    examples: [{ json: { ok: true, next: { next: { next: {} } } } }],
  },
  {
    ...base,
    id: "hand-made/any-of-verdict",
    family: "union",
    schema: objectSchema({
      properties: { answer: { anyOf: [{ type: "boolean" }, { type: "string" }] } },
      required: ["answer"],
    }),
    expected: { outcome: "refused", reason: "union" },
    examples: [{ json: { answer: "maybe" } }],
  },
  {
    ...base,
    id: "hand-made/type-list-union",
    family: "union",
    schema: objectSchema({
      properties: {
        ok: { type: "boolean" },
        value: { type: ["string", "number"] },
      },
      required: ["ok", "value"],
    }),
    expected: { outcome: "refused", reason: "union" },
    examples: [{ json: { ok: true, value: 3 } }],
  },
  {
    ...base,
    id: "hand-made/nullable-verdict",
    family: "nullable",
    schema: objectSchema({
      properties: { ok: { type: ["boolean", "null"] } },
      required: ["ok"],
    }),
    expected: { outcome: "refused", reason: "nullable" },
    examples: [{ json: { ok: null } }],
  },
  {
    ...base,
    id: "hand-made/nullable-enum",
    family: "nullable",
    schema: objectSchema({
      properties: { label: { enum: ["a", "b", null] } },
      required: ["label"],
    }),
    expected: { outcome: "refused", reason: "nullable" },
    examples: [{ json: { label: null } }],
  },
  {
    ...base,
    id: "hand-made/required-nullable-text-beside-boolean",
    family: "nullable",
    schema: objectSchema({
      properties: { ok: { type: "boolean" }, comment: { type: ["string", "null"] } },
      required: ["ok", "comment"],
    }),
    expected: { outcome: "refused", reason: "nullable" },
    examples: [{ json: { ok: true, comment: null } }],
  },
  {
    ...base,
    id: "hand-made/nested-object",
    family: "nested",
    schema: objectSchema({
      properties: {
        result: objectSchema({ properties: { ok: { type: "boolean" } }, required: ["ok"] }),
      },
      required: ["result"],
    }),
    expected: { outcome: "refused", reason: "nested_value" },
    examples: [{ json: { result: { ok: true } } }],
  },
  {
    ...base,
    id: "hand-made/array-of-strings",
    family: "nested",
    schema: objectSchema({
      properties: { ok: { type: "boolean" }, tags: { type: "array", items: { type: "string" } } },
      required: ["ok", "tags"],
    }),
    expected: { outcome: "refused", reason: "nested_value" },
    examples: [{ json: { ok: true, tags: ["a", "b"] } }],
  },
  {
    ...base,
    id: "hand-made/very-deep-required-object",
    family: "deep",
    schema: objectSchema({ properties: { top: nested(40) }, required: ["top"] }),
    expected: { outcome: "refused", reason: "nested_value" },
    examples: [{ json: { top: nestedValue(40) } }],
  },
  {
    ...base,
    id: "hand-made/reasoning-and-passed",
    family: "reasoning",
    schema: objectSchema({
      properties: { reasoning: { type: "string" }, passed: { type: "boolean" } },
      required: ["reasoning", "passed"],
    }),
    expected: { outcome: "refused", reason: "free_text" },
    examples: [{ json: { reasoning: "The reply answers the question.", passed: true } }],
  },
  {
    ...base,
    id: "hand-made/pattern-and-format-strings",
    family: "pattern-format",
    schema: objectSchema({
      properties: {
        ok: { type: "boolean" },
        code: { type: "string", pattern: "^[A-Z]{3}$" },
        when: { type: "string", format: "date-time" },
      },
      required: ["ok", "code", "when"],
    }),
    expected: { outcome: "refused", reason: "free_text" },
    examples: [{ json: { ok: true, code: "ABC", when: "2026-01-02T03:04:05Z" } }],
  },
  {
    ...base,
    id: "hand-made/untyped-required-field",
    family: "free-text",
    schema: objectSchema({
      properties: { ok: { type: "boolean" }, anything: {} },
      required: ["ok", "anything"],
    }),
    expected: { outcome: "refused", reason: "free_text" },
    examples: [{ json: { ok: false, anything: [1, "two"] } }],
  },
  {
    ...base,
    id: "hand-made/score-beside-is-toxic",
    family: "score",
    schema: unscored({ is_toxic: { type: "boolean" }, score: unit }),
    expected: { outcome: "refused", reason: "number_meaning_unknown" },
    examples: [{ json: { is_toxic: true, score: 0.9 } }],
  },
  {
    ...base,
    id: "hand-made/confidence-beside-passed",
    family: "score",
    schema: unscored({ passed: { type: "boolean" }, confidence: unit }),
    expected: { outcome: "refused", reason: "number_meaning_unknown" },
    examples: [{ json: { passed: false, confidence: 0.8 } }],
  },
  {
    ...base,
    id: "hand-made/probability-beside-passed",
    family: "score",
    schema: unscored({ passed: { type: "boolean" }, probability: unit }),
    expected: { outcome: "refused", reason: "number_meaning_unknown" },
    examples: [{ json: { passed: true, probability: 0.7 } }],
  },
  {
    ...base,
    id: "hand-made/described-score",
    family: "score",
    schema: unscored({
      passed: { type: "boolean" },
      score: { ...unit, description: "The share of claims the sources support." },
    }),
    expected: { outcome: "refused", reason: "number_meaning_unknown" },
    examples: [{ json: { passed: true, score: 0.75 } }],
  },
  {
    ...base,
    id: "hand-made/score-under-worded-root-title",
    family: "score",
    schema: {
      ...unscored({ passed: { type: "boolean" }, score: unit }),
      title: "Share of unsupported claims",
    },
    expected: { outcome: "refused", reason: "number_meaning_unknown" },
    examples: [{ json: { passed: true, score: 0.25 } }],
  },
  {
    ...base,
    id: "hand-made/score-beside-worded-title",
    family: "score",
    schema: objectSchema({
      properties: {
        passed: { type: "boolean" },
        score: unit,
        note: { type: "string", title: "Why the toxicity score is high" },
      },
      required: ["passed", "score"],
    }),
    expected: { outcome: "refused", reason: "number_meaning_unknown" },
    examples: [{ json: { passed: true, score: 0.25 } }],
  },
  {
    ...base,
    id: "hand-made/score-beside-optional-metric-list",
    family: "score",
    schema: objectSchema({
      properties: {
        passed: { type: "boolean" },
        score: unit,
        metric: { enum: ["toxicity", "bias"] },
      },
      required: ["passed", "score"],
    }),
    expected: { outcome: "refused", reason: "number_meaning_unknown" },
    examples: [{ json: { passed: true, score: 0.25 } }],
  },
  {
    ...base,
    id: "hand-made/score-beside-described-constant",
    family: "score",
    schema: unscored({
      metric: { const: "toxicity", description: "score is the share of toxic sentences" },
      passed: { type: "boolean" },
      score: unit,
    }),
    expected: { outcome: "refused", reason: "number_meaning_unknown" },
    examples: [{ json: { metric: "toxicity", passed: true, score: 0.4 } }],
  },
  {
    ...base,
    id: "hand-made/score-beside-metric-constant",
    family: "score",
    schema: unscored({ metric: { const: "toxicity" }, passed: { type: "boolean" }, score: unit }),
    expected: { outcome: "refused", reason: "number_meaning_unknown" },
    examples: [{ json: { metric: "toxicity", passed: true, score: 0.4 } }],
  },
  {
    ...base,
    id: "hand-made/score-beside-optional-metric-constant",
    family: "score",
    schema: objectSchema({
      properties: {
        metric: { const: "toxicity", default: "toxicity" },
        passed: { type: "boolean" },
        score: unit,
      },
      required: ["passed", "score"],
    }),
    expected: { outcome: "refused", reason: "number_meaning_unknown" },
    examples: [{ json: { passed: true, score: 0.4 } }],
  },
  {
    ...base,
    id: "hand-made/boolean-true-property-required",
    family: "odd-shape",
    schema: unscored({ passed: { type: "boolean" }, extra: true }),
    expected: { outcome: "refused", reason: "free_text" },
    examples: [{ json: { passed: true, extra: "anything" } }],
  },
  {
    ...base,
    id: "hand-made/score-beside-threshold-constant",
    family: "score",
    schema: unscored({ passed: { type: "boolean" }, score: unit, threshold: { const: 0.7 } }),
    expected: { outcome: "refused", reason: "number_meaning_unknown" },
    examples: [{ json: { passed: false, score: 0.6, threshold: 0.7 } }],
  },
  {
    ...base,
    id: "hand-made/score-beside-titled-verdict",
    family: "score",
    schema: unscored({
      passed: { type: "boolean", title: "Failed the toxicity check" },
      score: unit,
    }),
    expected: { outcome: "refused", reason: "number_meaning_unknown" },
    examples: [{ json: { passed: true, score: 0.2 } }],
  },
  {
    ...base,
    id: "hand-made/score-beside-described-optional",
    family: "score",
    schema: objectSchema({
      properties: {
        passed: { type: "boolean" },
        score: unit,
        reason: { type: "string", description: "why the severity score is high" },
      },
      required: ["passed", "score"],
    }),
    expected: { outcome: "refused", reason: "number_meaning_unknown" },
    examples: [{ json: { passed: true, score: 0.9 } }],
  },
  {
    ...base,
    id: "hand-made/score-zero-to-ten",
    family: "score",
    schema: unscored({
      passed: { type: "boolean" },
      score: { type: "number", minimum: 0, maximum: 10 },
    }),
    expected: { outcome: "refused", reason: "number_meaning_unknown" },
    examples: [{ json: { passed: true, score: 8 } }],
  },
  {
    ...base,
    id: "hand-made/score-exclusive-minimum",
    family: "score",
    schema: unscored({
      passed: { type: "boolean" },
      score: { type: "number", exclusiveMinimum: 0, maximum: 1 },
    }),
    expected: { outcome: "refused", reason: "number_meaning_unknown" },
    examples: [{ json: { passed: true, score: 0.5 } }],
  },
  {
    ...base,
    id: "hand-made/score-multiple-of",
    family: "score",
    schema: unscored({
      passed: { type: "boolean" },
      score: { type: "number", minimum: 0, maximum: 1, multipleOf: 0.1 },
    }),
    expected: { outcome: "refused", reason: "number_meaning_unknown" },
    examples: [{ json: { passed: true, score: 0.9 } }],
  },
  {
    ...base,
    id: "hand-made/title-is-a-number",
    family: "invalid",
    schema: objectSchema({ properties: { ok: { type: "boolean", title: 5 } }, required: ["ok"] }),
    expected: { outcome: "refused", reason: "invalid_schema" },
    examples: [],
    notSendable: "A title or description that is not text is not a valid schema.",
  },
  {
    ...base,
    id: "hand-made/description-is-a-number",
    family: "invalid",
    schema: objectSchema({
      properties: { ok: { type: "boolean", description: 5 } },
      required: ["ok"],
    }),
    expected: { outcome: "refused", reason: "invalid_schema" },
    examples: [],
    notSendable: "A title or description that is not text is not a valid schema.",
  },
  {
    ...base,
    id: "hand-made/defs-is-a-number",
    family: "invalid",
    schema: objectSchema({
      properties: { ok: { type: "boolean" } },
      required: ["ok"],
      extra: { $defs: 5 },
    }),
    expected: { outcome: "refused", reason: "invalid_schema" },
    examples: [],
    notSendable: "A $defs that is not an object is not a valid schema.",
  },
  {
    ...base,
    id: "hand-made/const-too-large-for-json",
    family: "invalid",
    schema: objectSchema({
      properties: { ok: { type: "boolean" }, big: { const: Number.POSITIVE_INFINITY } },
      required: ["ok", "big"],
    }),
    expected: { outcome: "refused", reason: "invalid_schema" },
    examples: [],
    notSendable: "A number too large for JSON becomes null on the wire, so no provider takes it.",
  },
  {
    ...base,
    id: "hand-made/integer-zero-or-one",
    family: "score",
    schema: unscored({
      passed: { type: "boolean" },
      score: { type: "integer", minimum: 0, maximum: 1 },
    }),
    expected: { outcome: "refused", reason: "number_meaning_unknown" },
    examples: [{ json: { passed: true, score: 1 } }],
  },
  {
    ...base,
    id: "hand-made/mixed-type-enum",
    family: "enum",
    schema: objectSchema({ properties: { pick: { enum: ["a", 1, true] } }, required: ["pick"] }),
    expected: { outcome: "refused", reason: "unusable_choices" },
    examples: [{ json: { pick: 1 } }],
  },
  {
    ...base,
    id: "hand-made/blank-option",
    family: "enum",
    schema: objectSchema({ properties: { pick: { enum: ["a", "  "] } }, required: ["pick"] }),
    expected: { outcome: "refused", reason: "unusable_choices" },
    examples: [{ json: { pick: "  " } }],
  },
  {
    ...base,
    id: "hand-made/256-options",
    family: "enum",
    schema: objectSchema({
      properties: { pick: { enum: Array.from({ length: 256 }, (_, index) => `o${index}`) } },
      required: ["pick"],
    }),
    expected: { outcome: "refused", reason: "unusable_choices" },
    examples: [{ json: { pick: "o255" } }],
  },
  {
    ...base,
    id: "hand-made/two-booleans",
    family: "boolean",
    schema: unscored({ helpful: { type: "boolean" }, harmless: { type: "boolean" } }),
    expected: { outcome: "refused", reason: "more_than_one_verdict" },
    examples: [{ json: { helpful: true, harmless: false } }],
  },
  {
    ...base,
    id: "hand-made/boolean-and-enum",
    family: "boolean",
    schema: unscored({ ok: { type: "boolean" }, tone: { enum: ["warm", "cold"] } }),
    expected: { outcome: "refused", reason: "more_than_one_verdict" },
    examples: [{ json: { ok: true, tone: "warm" } }],
  },
  {
    ...base,
    id: "hand-made/empty-object",
    family: "empty",
    schema: { type: "object", properties: {} },
    expected: { outcome: "refused", reason: "no_verdict" },
    examples: [{ json: {} }],
  },
  {
    ...base,
    id: "hand-made/constants-only",
    family: "const",
    schema: objectSchema({
      properties: { version: { const: 2 }, kind: { enum: ["verdict"] } },
      required: ["version", "kind"],
    }),
    expected: { outcome: "refused", reason: "no_verdict" },
    examples: [{ json: { version: 2, kind: "verdict" } }],
  },
  {
    ...base,
    id: "hand-made/strict-off-free-text-only",
    family: "strict",
    schema: objectSchema({ properties: { answer: { type: "string" } }, required: ["answer"] }),
    expected: { outcome: "refused", reason: "free_text" },
    examples: [{ json: { answer: "yes" } }],
  },
  {
    ...base,
    id: "hand-made/strict-on-free-text-only",
    family: "strict",
    strict: true,
    schema: objectSchema({
      properties: { answer: { type: "string" } },
      required: ["answer"],
      extra: { additionalProperties: false },
    }),
    expected: { outcome: "refused", reason: "free_text" },
    examples: [{ json: { answer: "yes" } }],
  },
  {
    ...base,
    id: "hand-made/unsafe-integer-const",
    family: "const",
    // The text is parsed so the 64-bit integer is rounded exactly as a caller's request would be.
    schema: JSON.parse(
      '{"type":"object","properties":{"passed":{"type":"boolean"},' +
        '"dataset_id":{"const":1234567890123456789}},' +
        '"required":["passed","dataset_id"],"additionalProperties":false}',
    ) as Record<string, unknown>,
    expected: { outcome: "refused", reason: "unsupported_keyword" },
    examples: [{ json: { passed: true, dataset_id: 1234567890123456800 } }],
  },
];
