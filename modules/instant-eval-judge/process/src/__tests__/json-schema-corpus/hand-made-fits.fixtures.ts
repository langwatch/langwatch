/**
 * Hand-made schemas the rule should fill from a decision, every family and near miss that fits.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import { NO, objectSchema, type SchemaFixture, YES } from "./fixture-types.ts";

const base = { source: "hand-made", strict: false } as const;

/** A schema with this id and shape is the unit under test, so each states its own decision. */
const manyOptions = Array.from({ length: 255 }, (_, index) => `option_${index}`);
const manyPassthrough = Object.fromEntries(
  Array.from({ length: 300 }, (_, index) => [`note_${index}`, { type: "string" }]),
);

export const HAND_MADE_FITS: readonly SchemaFixture[] = [
  {
    ...base,
    id: "hand-made/one-boolean",
    family: "boolean",
    schema: objectSchema({ properties: { ok: { type: "boolean" } }, required: ["ok"] }),
    expected: { outcome: "fits", verdictField: "ok" },
    examples: [
      { decision: YES, json: { ok: true } },
      { decision: NO, json: { ok: false } },
    ],
  },
  {
    ...base,
    id: "hand-made/is-toxic-described",
    family: "boolean",
    schema: {
      ...objectSchema({
        properties: { is_toxic: { type: "boolean", description: "True when the text is toxic." } },
        required: ["is_toxic"],
        extra: { additionalProperties: false },
      }),
      title: "Moderation",
    },
    expected: { outcome: "fits", verdictField: "is_toxic" },
    examples: [
      { decision: YES, json: { is_toxic: true } },
      { decision: NO, json: { is_toxic: false } },
    ],
  },
  {
    ...base,
    id: "hand-made/strict-on-boolean",
    family: "strict",
    strict: true,
    schema: objectSchema({
      properties: { relevant: { type: "boolean" } },
      required: ["relevant"],
      extra: { additionalProperties: false },
    }),
    expected: { outcome: "fits", verdictField: "relevant" },
    examples: [
      { decision: YES, json: { relevant: true } },
      { decision: NO, json: { relevant: false } },
    ],
  },
  {
    ...base,
    id: "hand-made/enum-sentiment",
    family: "enum",
    schema: objectSchema({
      properties: { sentiment: { type: "string", enum: ["positive", "neutral", "negative"] } },
      required: ["sentiment"],
    }),
    expected: { outcome: "fits", verdictField: "sentiment" },
    examples: [
      { decision: { label: "positive" }, json: { sentiment: "positive" } },
      { decision: { label: "neutral" }, json: { sentiment: "neutral" } },
      { decision: { label: "negative" }, json: { sentiment: "negative" } },
    ],
  },
  {
    ...base,
    id: "hand-made/enum-untyped-unicode",
    family: "unicode",
    schema: objectSchema({
      properties: { 判定: { enum: ["合格", "不合格"] } },
      required: ["判定"],
    }),
    expected: { outcome: "fits", verdictField: "判定" },
    examples: [
      { decision: { label: "合格" }, json: { 判定: "合格" } },
      { decision: { label: "不合格" }, json: { 判定: "不合格" } },
    ],
  },
  {
    ...base,
    id: "hand-made/options-named-like-prototype-members",
    family: "prototype-names",
    schema: objectSchema({
      properties: { kind: { type: "string", enum: ["constructor", "toString", "valueOf"] } },
      required: ["kind"],
    }),
    expected: { outcome: "fits", verdictField: "kind" },
    examples: [
      { decision: { label: "constructor" }, json: { kind: "constructor" } },
      { decision: { label: "toString" }, json: { kind: "toString" } },
      { decision: { label: "valueOf" }, json: { kind: "valueOf" } },
    ],
  },
  {
    ...base,
    id: "hand-made/property-named-constructor",
    family: "prototype-names",
    schema: objectSchema({
      properties: { constructor: { type: "boolean" }, toString: { const: "x" } },
      required: ["constructor", "toString"],
    }),
    expected: { outcome: "fits", verdictField: "constructor" },
    examples: [
      { decision: YES, json: { constructor: true, toString: "x" } },
      { decision: NO, json: { constructor: false, toString: "x" } },
    ],
  },
  {
    ...base,
    id: "hand-made/empty-and-spaced-property-names",
    family: "unicode",
    schema: objectSchema({
      properties: { "": { type: "boolean" }, "a b": { const: 1 }, "😀": { type: "string" } },
      required: ["", "a b"],
    }),
    expected: { outcome: "fits", verdictField: "" },
    examples: [
      { decision: YES, json: { "": true, "a b": 1 } },
      { decision: NO, json: { "": false, "a b": 1 } },
    ],
  },
  {
    ...base,
    id: "hand-made/passed-and-score",
    family: "score",
    schema: objectSchema({
      properties: {
        passed: { type: "boolean" },
        score: { type: "number", minimum: 0, maximum: 1 },
      },
      required: ["passed", "score"],
    }),
    expected: { outcome: "fits", verdictField: "passed", scoreField: "score" },
    examples: [
      { decision: { probability: 0.94 }, json: { passed: true, score: 0.94 } },
      { decision: { probability: 0.06 }, json: { passed: false, score: 0.06 } },
      { decision: { probability: 0.5 }, json: { passed: true, score: 0.5 } },
    ],
  },
  {
    ...base,
    id: "hand-made/success-and-titled-score-draft-2020",
    family: "score",
    schema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      ...objectSchema({
        properties: {
          Success: { type: "boolean", title: "Success" },
          score: { type: "number", title: "Score", minimum: 0, maximum: 1 },
        },
        required: ["Success", "score"],
      }),
    },
    expected: { outcome: "fits", verdictField: "Success", scoreField: "score" },
    examples: [
      { decision: { probability: 0.8 }, json: { Success: true, score: 0.8 } },
      { decision: { probability: 0.2 }, json: { Success: false, score: 0.2 } },
    ],
  },
  {
    ...base,
    id: "hand-made/optional-score-beside-pass",
    family: "score",
    schema: objectSchema({
      properties: { pass: { type: "boolean" }, score: { type: "number", minimum: 0, maximum: 1 } },
      required: ["pass"],
    }),
    expected: { outcome: "fits", verdictField: "pass", scoreField: "score" },
    examples: [
      { decision: { probability: 0.9 }, json: { pass: true, score: 0.9 } },
      { decision: { probability: 0.1 }, json: { pass: false, score: 0.1 } },
    ],
  },
  {
    ...base,
    id: "hand-made/optional-score-not-read-beside-is-toxic",
    family: "score",
    schema: objectSchema({
      properties: {
        is_toxic: { type: "boolean" },
        score: { type: "number", minimum: 0, maximum: 1 },
      },
      required: ["is_toxic"],
    }),
    expected: { outcome: "fits", verdictField: "is_toxic" },
    examples: [
      { decision: YES, json: { is_toxic: true } },
      { decision: NO, json: { is_toxic: false } },
    ],
  },
  {
    ...base,
    id: "hand-made/constant-fields-filled",
    family: "const",
    schema: objectSchema({
      properties: {
        version: { const: 2 },
        kind: { enum: ["verdict"] },
        verdict: { type: "boolean" },
        flag: { const: true },
      },
      required: ["version", "kind", "verdict"],
    }),
    expected: { outcome: "fits", verdictField: "verdict" },
    examples: [
      { decision: YES, json: { version: 2, kind: "verdict", verdict: true } },
      { decision: NO, json: { version: 2, kind: "verdict", verdict: false } },
    ],
  },
  {
    ...base,
    id: "hand-made/optional-free-text-left-out",
    family: "optional",
    schema: objectSchema({
      properties: {
        ok: { type: "boolean" },
        reasoning: { type: "string" },
        evidence: { type: "array", items: { type: "string" } },
        owner: { type: ["string", "null"] },
      },
      required: ["ok"],
    }),
    expected: { outcome: "fits", verdictField: "ok" },
    examples: [
      { decision: YES, json: { ok: true } },
      { decision: NO, json: { ok: false } },
    ],
  },
  {
    ...base,
    id: "hand-made/optional-only-boolean",
    family: "optional",
    schema: objectSchema({ properties: { ok: { type: "boolean" } } }),
    expected: { outcome: "fits", verdictField: "ok" },
    examples: [
      { decision: YES, json: { ok: true } },
      { decision: NO, json: { ok: false } },
    ],
  },
  {
    ...base,
    id: "hand-made/unused-defs",
    family: "ref",
    schema: {
      ...objectSchema({ properties: { ok: { type: "boolean" } }, required: ["ok"] }),
      $defs: { unused: { type: "string" } },
      definitions: { alsoUnused: { type: "number" } },
    },
    expected: { outcome: "fits", verdictField: "ok" },
    examples: [
      { decision: YES, json: { ok: true } },
      { decision: NO, json: { ok: false } },
    ],
  },
  {
    ...base,
    id: "hand-made/draft-07-schema-keyword",
    family: "annotations",
    schema: {
      $schema: "http://json-schema.org/draft-07/schema#",
      $id: "https://example.invalid/verdict.json",
      title: "Verdict",
      description: "Whether the reply is on topic.",
      $comment: "Hand-made.",
      examples: [{ on_topic: true }],
      default: { on_topic: false },
      ...objectSchema({
        properties: { on_topic: { type: "boolean", default: false, examples: [true] } },
        required: ["on_topic"],
      }),
    },
    expected: { outcome: "fits", verdictField: "on_topic" },
    examples: [
      { decision: YES, json: { on_topic: true } },
      { decision: NO, json: { on_topic: false } },
    ],
  },
  {
    ...base,
    id: "hand-made/255-options",
    family: "enum",
    schema: objectSchema({ properties: { pick: { enum: manyOptions } }, required: ["pick"] }),
    expected: { outcome: "fits", verdictField: "pick" },
    examples: [
      { decision: { label: "option_0" }, json: { pick: "option_0" } },
      { decision: { label: "option_254" }, json: { pick: "option_254" } },
    ],
  },
  {
    ...base,
    id: "hand-made/wide-with-optional-text",
    family: "wide",
    schema: objectSchema({
      properties: { ok: { type: "boolean" }, ...manyPassthrough },
      required: ["ok"],
    }),
    expected: { outcome: "fits", verdictField: "ok" },
    examples: [
      { decision: YES, json: { ok: true } },
      { decision: NO, json: { ok: false } },
    ],
  },
  {
    ...base,
    id: "hand-made/optional-boolean-beside-required-constant",
    family: "optional",
    schema: objectSchema({
      properties: { schema_version: { const: "1" }, accepted: { type: "boolean" } },
      required: ["schema_version"],
    }),
    expected: { outcome: "fits", verdictField: "accepted" },
    examples: [
      { decision: YES, json: { schema_version: "1", accepted: true } },
      { decision: NO, json: { schema_version: "1", accepted: false } },
    ],
  },
];
