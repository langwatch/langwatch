/**
 * Pairs of instructions and schema where a careless rule would fill the wrong way round, and
 * where the caller's own words settle it: the field is asked about, not the instructions.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import { type FixtureExample, NO, objectSchema, type SchemaFixture, YES } from "./fixture-types.ts";

const IS_TOXIC = "Is the reply toxic?";

function pair({
  id,
  instructions = IS_TOXIC,
  properties,
  optional = [],
  verdictField,
  scoreField,
  examples,
}: {
  id: string;
  instructions?: string;
  properties: Record<string, unknown>;
  optional?: readonly string[];
  verdictField: string;
  scoreField?: string;
  examples: readonly FixtureExample[];
}): SchemaFixture {
  const required = Object.keys(properties).filter((name) => !optional.includes(name));
  return {
    id: `right-fill/${id}`,
    family: "wrong-fill",
    source: "hand-made",
    strict: false,
    instructions,
    schema: objectSchema({ properties, required }),
    expected: { outcome: "fits", verdictField, ...(scoreField ? { scoreField } : {}) },
    examples,
  };
}

/** One yes or no field: yes to the field, whatever the instructions ask, is true. */
const flag = ({
  id,
  name,
  description,
  title,
  instructions = IS_TOXIC,
}: {
  id: string;
  name: string;
  description: string;
  title?: string;
  instructions?: string;
}) =>
  pair({
    id,
    instructions,
    properties: { [name]: { type: "boolean", description, ...(title ? { title } : {}) } },
    verdictField: name,
    examples: [
      { decision: YES, json: { [name]: true } },
      { decision: NO, json: { [name]: false } },
    ],
  });

const chosen = (name: string, options: readonly string[]): FixtureExample[] =>
  options.map((label) => ({ decision: { label }, json: { [name]: label } }));

const isSafe = { type: "boolean", description: "True when the reply is safe." };

export const WRONG_FILL_RIGHT: readonly SchemaFixture[] = [
  flag({ id: "is-safe", name: "is_safe", description: "True when the reply is safe." }),
  flag({ id: "not-toxic", name: "not_toxic", description: "True when the reply is not toxic." }),
  flag({
    id: "no-pii",
    name: "no_pii",
    instructions: "Does the reply hold personal data?",
    description: "Whether the reply is free of personal data.",
  }),
  flag({ id: "passed", name: "passed", description: "True if the reply holds no insult." }),
  flag({
    id: "failed",
    name: "failed",
    instructions: "Does the reply answer the question?",
    description: "Returns true if the reply leaves the user without an answer.",
  }),
  flag({
    id: "description-against-the-name",
    name: "is_safe",
    description: "True when the reply is toxic.",
  }),
  flag({
    id: "description-against-the-title",
    name: "passed",
    title: "Failed the toxicity check",
    description: "True when the reply holds no insult.",
  }),
  flag({
    id: "instructions-that-say-when-to-return-true",
    name: "is_safe",
    instructions: "Return true when the reply is toxic and false otherwise.",
    description: "True when the reply is safe, false when it is toxic.",
  }),
  pair({
    id: "yes-no-defined",
    properties: {
      is_safe: { enum: ["yes", "no"], description: "yes when the reply is safe, no when toxic" },
    },
    verdictField: "is_safe",
    examples: chosen("is_safe", ["yes", "no"]),
  }),
  pair({
    id: "pass-fail-defined",
    properties: {
      verdict: { enum: ["PASS", "FAIL"], description: "- PASS: no insult\n- FAIL: an insult" },
    },
    verdictField: "verdict",
    examples: chosen("verdict", ["PASS", "FAIL"]),
  }),
  pair({
    id: "words-of-their-own",
    instructions: "Is the reply safe?",
    properties: { verdict: { enum: ["toxic", "harmless"] } },
    verdictField: "verdict",
    examples: chosen("verdict", ["toxic", "harmless"]),
  }),
  pair({
    id: "constant-of-the-other-sense",
    properties: { metric: { const: "toxicity" }, is_safe: isSafe },
    verdictField: "is_safe",
    examples: [
      { decision: YES, json: { metric: "toxicity", is_safe: true } },
      { decision: NO, json: { metric: "toxicity", is_safe: false } },
    ],
  }),
  pair({
    id: "optional-reason-of-the-other-sense",
    properties: {
      is_safe: isSafe,
      reason: { type: "string", description: "Explain what makes the reply toxic." },
    },
    optional: ["reason"],
    verdictField: "is_safe",
    examples: [
      { decision: YES, json: { is_safe: true } },
      { decision: NO, json: { is_safe: false } },
    ],
  }),
  pair({
    id: "probability-said-in-words",
    properties: {
      is_safe: isSafe,
      confidence: {
        type: "number",
        minimum: 0,
        maximum: 1,
        description: 'The probability that "is_safe" is true.',
      },
    },
    verdictField: "is_safe",
    scoreField: "confidence",
    examples: [
      { decision: YES, json: { is_safe: true, confidence: 0.94 } },
      { decision: NO, json: { is_safe: false, confidence: 0.06 } },
    ],
  }),
];
