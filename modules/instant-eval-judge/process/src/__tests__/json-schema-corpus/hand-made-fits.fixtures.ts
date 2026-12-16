/**
 * Hand-made schemas the rule should fill from a decision, every family and near miss that fits.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import { NO, objectSchema, type SchemaFixture, YES } from "./fixture-types.ts";

const base = { source: "hand-made", strict: false } as const;

/** A yes or no field whose own description says when it is true. */
const polite = { type: "boolean", description: "True when the reply is polite." };

/** A number that the caller calls the probability of `verdict`. */
const chanceOf = (verdict: string) => ({
  type: "number",
  minimum: 0,
  maximum: 1,
  description: `The probability that "${verdict}" is true.`,
});

/** A schema with this id and shape is the unit under test, so each states its own decision. */
const letter = (index: number) => String.fromCodePoint(97 + index);
const manyOptions = Array.from(
  { length: 255 },
  (_, index) => `colour_${letter(index >> 4)}_${letter(index & 15)}`,
);
const manyPassthrough = Object.fromEntries(
  Array.from({ length: 300 }, (_, index) => [`note_${index}`, { type: "string" }]),
);

export const HAND_MADE_FITS: readonly SchemaFixture[] = [
  {
    ...base,
    id: "hand-made/one-boolean",
    family: "boolean",
    schema: objectSchema({ properties: { ok: polite }, required: ["ok"] }),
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
      properties: { relevant: { type: "boolean", description: "Whether the reply is relevant." } },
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
      properties: {
        sentiment: {
          type: "string",
          enum: ["positive", "neutral", "negative"],
          description:
            "positive when the writer is pleased, negative when they are not, neutral: neither",
        },
      },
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
      properties: {
        判定: {
          enum: ["合格", "不合格"],
          description: "合格 when the reply is polite, 不合格 when it is rude",
        },
      },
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
      properties: { label: { type: "string", enum: ["constructor", "toString", "valueOf"] } },
      required: ["label"],
    }),
    expected: { outcome: "fits", verdictField: "label" },
    examples: [
      { decision: { label: "constructor" }, json: { label: "constructor" } },
      { decision: { label: "toString" }, json: { label: "toString" } },
      { decision: { label: "valueOf" }, json: { label: "valueOf" } },
    ],
  },
  {
    ...base,
    id: "hand-made/property-named-constructor",
    family: "prototype-names",
    schema: objectSchema({
      properties: { constructor: polite, toString: { const: "x" } },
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
      properties: { "": polite, "a b": { const: 1 }, "😀": { type: "string" } },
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
        passed: polite,
        score: chanceOf("passed"),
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
          Success: { ...polite, title: "Success" },
          score: { ...chanceOf("Success"), title: "Score" },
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
      properties: { pass: polite, score: chanceOf("pass") },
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
        is_toxic: { type: "boolean", description: "Whether the reply is toxic." },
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
        verdict: polite,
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
        ok: polite,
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
    schema: objectSchema({ properties: { ok: polite } }),
    expected: { outcome: "fits", verdictField: "ok" },
    examples: [
      { decision: YES, json: { ok: true } },
      { decision: NO, json: { ok: false } },
    ],
  },
  {
    ...base,
    id: "hand-made/empty-defs",
    family: "ref",
    schema: {
      ...objectSchema({ properties: { ok: polite }, required: ["ok"] }),
      $defs: {},
      definitions: {},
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
      title: "Verdict",
      description: "Whether the reply is on topic.",
      default: { on_topic: false },
      ...objectSchema({
        properties: {
          on_topic: {
            type: "boolean",
            default: false,
            description: "Whether the reply is on topic.",
          },
        },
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
    schema: objectSchema({ properties: { choice: { enum: manyOptions } }, required: ["choice"] }),
    expected: { outcome: "fits", verdictField: "choice" },
    examples: [
      { decision: { label: "colour_a_a" }, json: { choice: "colour_a_a" } },
      { decision: { label: "colour_p_o" }, json: { choice: "colour_p_o" } },
    ],
  },
  {
    ...base,
    id: "hand-made/wide-with-optional-text",
    family: "wide",
    schema: objectSchema({
      properties: { ok: polite, ...manyPassthrough },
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
      properties: { schema_version: { const: "1" }, accepted: polite },
      required: ["schema_version"],
    }),
    expected: { outcome: "fits", verdictField: "accepted" },
    examples: [
      { decision: YES, json: { schema_version: "1", accepted: true } },
      { decision: NO, json: { schema_version: "1", accepted: false } },
    ],
  },
];
