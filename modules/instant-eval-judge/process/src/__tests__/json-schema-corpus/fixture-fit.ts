/**
 * The rule asked about a fixture, with the instructions its caller would have sent.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import {
  fitInstantEvalJsonSchema,
  type InstantEvalJsonSchemaFit,
} from "@langwatch/instant-eval-judge-contract";

import type { SchemaFixture } from "./fixture-types.ts";
import { INSTRUCTIONS, QUESTION_ID } from "./run-constants.ts";

export function fitOfFixture({
  schema,
  instructions = INSTRUCTIONS,
}: Pick<SchemaFixture, "schema" | "instructions">): InstantEvalJsonSchemaFit {
  return fitInstantEvalJsonSchema({ schema, questionId: QUESTION_ID, instructions });
}
