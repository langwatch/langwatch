/**
 * Optional fields and annotations that are not valid schemas, which no check can read. Each must
 * be refused.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import type { InstantEvalJsonSchemaRefusal } from "@langwatch/instant-eval-judge-contract";

import { objectSchema, type SchemaFixture } from "./fixture-types.ts";

const polite = { type: "boolean", description: "True when the reply is polite." };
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
