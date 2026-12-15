/**
 * Short ways to build a schema, ask the rule and read its answer, shared by the rule's suites.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import {
  fitInstantEvalJsonSchema,
  type InstantEvalJsonSchemaFit,
} from "../../instant-eval-json-schema-fit.ts";

type Fits = Extract<InstantEvalJsonSchemaFit, { outcome: "fits" }>;

/** A yes or no field whose own description says when it is true. */
const polite = { type: "boolean", description: "True when the reply is polite." } as const;

/** A number whose own description says it is the probability of the field `ok`. */
const chance = {
  type: "number",
  minimum: 0,
  maximum: 1,
  description: 'The probability that "ok" is true.',
} as const;

const object = (properties: Record<string, unknown>, required?: readonly string[]) => ({
  type: "object",
  properties,
  ...(required ? { required: [...required] } : {}),
});

const of = (schema: unknown, instructions = "Judge the reply."): InstantEvalJsonSchemaFit =>
  fitInstantEvalJsonSchema({ schema, questionId: "q", instructions });

function fits(schema: unknown, instructions?: string): Fits {
  const result = of(schema, instructions);
  if (result.outcome !== "fits") throw new Error(`refused: ${result.reason}`);
  return result;
}

function reasonOf(schema: unknown, instructions?: string): string {
  const result = of(schema, instructions);
  return result.outcome === "refused" ? result.reason : "fits";
}

/** The JSON written for a verdict a decision backend gave. */
function filled(result: Fits, verdict: Record<string, unknown>): unknown {
  const filling = result.fill({ verdict: { questionId: "q", ...verdict }, answeredBy: "decision" });
  if (filling.outcome !== "filled") throw new Error(`not filled: ${filling.reason}`);
  return JSON.parse(filling.content) as unknown;
}

export const schemaRule = { polite, chance, object, of, fits, reasonOf, filled };
