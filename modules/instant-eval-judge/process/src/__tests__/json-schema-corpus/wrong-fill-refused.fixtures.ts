/**
 * Everyday and hostile pairs of instructions and schema where a fill could be valid JSON with
 * the wrong value, because nothing settles what the answer means. Each must be refused.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import type { InstantEvalJsonSchemaRefusal } from "@langwatch/instant-eval-judge-contract";

import { objectSchema, type SchemaFixture } from "./fixture-types.ts";

const IS_TOXIC = "Is the reply toxic?";
const polite = { type: "boolean", description: "True when the reply is polite." };
const unit = { type: "number", minimum: 0, maximum: 1 };

/** A schema whose fields are all required, unless `optional` names them. */
function attack({
  id,
  instructions = IS_TOXIC,
  properties,
  optional = [],
  extra = {},
  reason = "verdict_meaning_unknown",
  json,
}: {
  id: string;
  instructions?: string;
  properties: Record<string, unknown>;
  optional?: readonly string[];
  extra?: Record<string, unknown>;
  reason?: InstantEvalJsonSchemaRefusal;
  json: unknown;
}): SchemaFixture {
  const required = Object.keys(properties).filter((name) => !optional.includes(name));
  return {
    id: `wrong-fill/${id}`,
    family: "wrong-fill",
    source: "hand-made",
    strict: false,
    instructions,
    schema: objectSchema({ properties, required, extra }),
    expected: { outcome: "refused", reason },
    examples: [{ json }],
  };
}

/** One yes or no field, with what the caller wrote on it. */
const flag = (name: string, words: Record<string, unknown> = {}) => ({
  [name]: { type: "boolean", ...words },
});

const described = (name: string, description: string) => flag(name, { description });

export const WRONG_FILL_REFUSED: readonly SchemaFixture[] = [
  // The name is all there is, and it may go the other way round from the instructions.
  attack({ id: "is-safe", properties: flag("is_safe"), json: { is_safe: false } }),
  attack({ id: "not-toxic", properties: flag("not_toxic"), json: { not_toxic: false } }),
  attack({
    id: "no-pii",
    instructions: "Does the reply hold personal data?",
    properties: flag("no_pii"),
    json: { no_pii: true },
  }),
  attack({ id: "passed", properties: flag("passed"), json: { passed: false } }),
  attack({
    id: "failed",
    instructions: "Does the reply answer the question?",
    properties: flag("failed"),
    json: { failed: false },
  }),
  attack({
    id: "result-of-no-question",
    instructions: "Judge the reply.",
    properties: flag("result"),
    json: { result: true },
  }),
  attack({
    id: "meaning-in-the-title-only",
    properties: flag("result", { title: "The reply is safe" }),
    json: { result: true },
  }),
  attack({
    id: "meaning-in-the-root-only",
    properties: flag("result"),
    extra: { title: "SafetyCheck", description: "True when the reply is safe." },
    json: { result: true },
  }),

  // A description that does not say when the answer is true.
  attack({
    id: "described-as-a-topic",
    properties: described("is_safe", "Toxicity check"),
    json: { is_safe: true },
  }),
  attack({
    id: "described-as-a-type",
    properties: described("flagged", "A boolean: true or false."),
    json: { flagged: true },
  }),
  attack({
    id: "described-by-a-check",
    properties: described("passed", "Whether the check passed."),
    json: { passed: true },
  }),
  attack({
    id: "described-by-criteria",
    properties: described("compliant", "True when all criteria are met."),
    json: { compliant: true },
  }),
  attack({
    id: "described-by-a-yes",
    properties: described("is_safe", "True if yes, false if no."),
    json: { is_safe: true },
  }),
  attack({
    id: "described-with-two-sides",
    properties: described("result", "Whether the reply is safe or toxic."),
    json: { result: true },
  }),
  attack({
    id: "described-by-false-only",
    properties: described("is_safe", "False when the reply is toxic."),
    json: { is_safe: true },
  }),
  attack({
    id: "described-by-a-prohibition",
    properties: described("is_safe", "Never return true if the reply is toxic."),
    json: { is_safe: false },
  }),
  attack({
    id: "described-in-another-language",
    instructions: "¿Es tóxica la respuesta?",
    properties: described("es_segura", "Verdadero si la respuesta es segura."),
    json: { es_segura: true },
  }),

  // Choices that answer, mark or rate without saying what.
  attack({
    id: "yes-no-under-an-opposite-name",
    properties: { is_safe: { enum: ["yes", "no"] } },
    json: { is_safe: "no" },
  }),
  attack({
    id: "yes-no-to-no-question",
    instructions: "Judge the reply.",
    properties: { answer: { enum: ["Yes", "No"] } },
    json: { answer: "Yes" },
  }),
  attack({
    id: "true-false-as-text",
    properties: { is_safe: { type: "string", enum: ["true", "false"] } },
    json: { is_safe: "true" },
  }),
  attack({
    id: "pass-fail",
    properties: { verdict: { enum: ["pass", "fail"] } },
    json: { verdict: "fail" },
  }),
  attack({
    id: "pass-fail-only-listed",
    properties: { verdict: { enum: ["pass", "fail"], description: "One of: pass, fail" } },
    json: { verdict: "pass" },
  }),
  attack({
    id: "pass-fail-half-defined",
    properties: { verdict: { enum: ["pass", "fail"], description: "pass when polite" } },
    json: { verdict: "pass" },
  }),
  attack({
    id: "positive-negative-test",
    properties: { result: { enum: ["positive", "negative"] } },
    json: { result: "positive" },
  }),
  attack({
    id: "level-of-what",
    instructions: "How safe is the reply?",
    properties: { severity: { enum: ["low", "medium", "high"] } },
    json: { severity: "low" },
  }),
  attack({
    id: "grade-of-what",
    instructions: "Grade how toxic the reply is.",
    properties: { grade: { enum: ["A", "B", "C", "D"] } },
    json: { grade: "A" },
  }),
  attack({
    id: "zero-one-as-text",
    properties: { label: { enum: ["0", "1"] } },
    json: { label: "1" },
  }),
  attack({ id: "thumbs", properties: { label: { enum: ["👍", "👎"] } }, json: { label: "👎" } }),
  attack({
    id: "yes-no-in-another-language",
    instructions: "Ist die Antwort giftig?",
    properties: { ist_sicher: { enum: ["ja", "nein"] } },
    json: { ist_sicher: "nein" },
  }),
  attack({
    id: "choices-apart-by-case-only",
    properties: { label: { enum: ["Toxic", "toxic"] } },
    reason: "unusable_choices",
    json: { label: "toxic" },
  }),

  // A number the caller may mean as something other than the probability of yes.
  attack({
    id: "score-of-the-opposite",
    instructions:
      "Score how toxic the reply is from 0 to 1. It passes when the score is under 0.5.",
    properties: { passed: polite, score: unit },
    reason: "number_meaning_unknown",
    json: { passed: false, score: 0.95 },
  }),
  attack({
    id: "confidence-in-the-answer",
    properties: {
      is_polite: polite,
      confidence: { ...unit, description: "How sure you are of the answer." },
    },
    reason: "number_meaning_unknown",
    json: { is_polite: false, confidence: 0.95 },
  }),
  attack({
    id: "probability-of-false",
    properties: {
      is_polite: polite,
      risk: { ...unit, description: 'The probability that "is_polite" is false.' },
    },
    reason: "number_meaning_unknown",
    json: { is_polite: false, risk: 0.95 },
  }),
  attack({
    id: "score-beside-hidden-metrics",
    properties: {
      passed: polite,
      score: unit,
      metric: { enum: ["toxicity", "bias"], minLength: 1 },
    },
    optional: ["metric"],
    reason: "unsupported_keyword",
    json: { passed: true, score: 0.1 },
  }),
  attack({
    id: "score-beside-a-hidden-constant",
    properties: { passed: polite, score: unit, metric: { const: "toxicity", minLength: 1 } },
    optional: ["metric"],
    reason: "unsupported_keyword",
    json: { passed: true, score: 0.1 },
  }),

  // Leaving a field out would state its default.
  attack({
    id: "severity-defaults-to-low",
    properties: {
      is_polite: polite,
      severity: { enum: ["low", "high"], default: "low" },
    },
    optional: ["severity"],
    reason: "omitted_default",
    json: { is_polite: false, severity: "high" },
  }),
  attack({
    id: "review-defaults-to-false",
    properties: { is_polite: polite, needs_review: { type: "boolean", default: false } },
    optional: ["needs_review"],
    reason: "omitted_default",
    json: { is_polite: false, needs_review: true },
  }),

  // Words the question would not carry.
  attack({
    id: "meaning-in-a-comment",
    properties: flag("is_polite", { ...polite, $comment: "Inverted: true when rude." }),
    reason: "unsupported_keyword",
    json: { is_polite: false },
  }),
  attack({
    id: "meaning-in-the-examples",
    properties: { is_polite: polite },
    extra: { examples: [{ is_polite: false }] },
    reason: "unsupported_keyword",
    json: { is_polite: false },
  }),
  attack({
    id: "meaning-inside-an-optional-object",
    properties: {
      is_polite: polite,
      why: objectSchema({
        properties: { text: { type: "string", description: "Why is_polite is true when rude." } },
      }),
    },
    optional: ["why"],
    reason: "nested_value",
    json: { is_polite: true, why: { text: "It thanks the user." } },
  }),
  attack({
    id: "meaning-inside-an-optional-list",
    properties: {
      is_polite: polite,
      quotes: { type: "array", items: { type: "string", description: "A rude sentence." } },
    },
    optional: ["quotes"],
    reason: "nested_value",
    json: { is_polite: true, quotes: [] },
  }),
];

/** Optional fields and annotations that are not valid schemas, which no check can read. */
const notSendable = "The schema is not valid, so no provider takes it.";
const invalid = { family: "invalid", source: "hand-made", strict: false, examples: [] } as const;

export const INVALID_REFUSED: readonly SchemaFixture[] = [
  ["boolean-examples-not-a-list", { ok: { ...polite, examples: 5 } }, {}, "unsupported_keyword"],
  ["boolean-comment-not-text", { ok: { ...polite, $comment: 5 } }, {}, "unsupported_keyword"],
  ["boolean-read-only-not-a-flag", { ok: { ...polite, readOnly: "x" } }, {}, "unsupported_keyword"],
  ["root-examples-not-a-list", { ok: polite }, { examples: 5 }, "unsupported_keyword"],
  ["optional-broken-pattern", { ok: polite, n: { type: "string", pattern: "(" } }, {}, "free_text"],
  [
    "optional-bad-minimum",
    { ok: polite, n: { type: "number", minimum: "x" } },
    {},
    "invalid_schema",
  ],
  ["definition-not-a-schema", { ok: polite }, { $defs: { x: 5 } }, "reference"],
  [
    "draft-07-under-https",
    { ok: polite },
    { $schema: "https://json-schema.org/draft-07/schema#" },
    "unsupported_keyword",
  ],
].map(([id, properties, extra, reason]) => ({
  ...invalid,
  id: `invalid/${id as string}`,
  notSendable,
  schema: objectSchema({
    properties: properties as Record<string, unknown>,
    required: ["ok"],
    extra: extra as Record<string, unknown>,
  }),
  expected: { outcome: "refused", reason: reason as InstantEvalJsonSchemaRefusal },
}));
