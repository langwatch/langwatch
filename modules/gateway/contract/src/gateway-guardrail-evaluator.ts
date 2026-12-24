/**
 * What a gateway guardrail may run and what its evaluator reads, shared by the save, the check
 * and the drawer.
 * @see dev/docs/adr/282-a-gateway-guardrail-names-its-evaluator-and-label.md
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

/** Why an evaluator cannot run on the gateway. */
export const gatewayGuardrailRefusalSchema = z.enum([
  "llm_judge",
  "agent",
  "deterministic",
  /** A built-in evaluator that asks a language model, so it is as slow as an LLM judge. */
  "calls_language_model",
  "not_a_guardrail",
  /** A decision model skips every chunk of a streamed reply, so it would never check one. */
  "no_stream_chunks",
  "unknown_engine",
]);
export type GatewayGuardrailRefusal = z.infer<typeof gatewayGuardrailRefusalSchema>;

/** The two parts of the call in flight an evaluator can read. */
export const gatewayGuardrailSourceSchema = z.enum(["input", "output"]);
export type GatewayGuardrailSource = z.infer<typeof gatewayGuardrailSourceSchema>;

/** Which part of the call each of the evaluator's variables reads. */
const gatewayGuardrailVariablesSchemaDefinition = z.record(
  z.string().min(1).max(200),
  gatewayGuardrailSourceSchema,
);
export interface GatewayGuardrailVariablesSchema extends Named<
  typeof gatewayGuardrailVariablesSchemaDefinition
> {}
export const gatewayGuardrailVariablesSchema: GatewayGuardrailVariablesSchema =
  gatewayGuardrailVariablesSchemaDefinition;
export type GatewayGuardrailVariables = z.infer<typeof gatewayGuardrailVariablesSchema>;

const gatewayGuardrailFieldSchema = z.object({ name: z.string(), isOptional: z.boolean() });
export type GatewayGuardrailField = z.infer<typeof gatewayGuardrailFieldSchema>;

/** One evaluator as a guardrail may run it, at a label or the latest version. */
const gatewayGuardrailEvaluatorSchemaDefinition = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string().nullable(),
  /** The engine's kind; null when this release does not know it. */
  engineKind: z.string().nullable(),
  /** Null when it can run on the gateway. */
  refusal: gatewayGuardrailRefusalSchema.nullable(),
  /** The deploy labels a guardrail can pin. */
  labels: z.array(z.string()),
  /** The variables the evaluator reads that a call in flight can fill. */
  fields: z.array(gatewayGuardrailFieldSchema),
});
export interface GatewayGuardrailEvaluatorSchema extends Named<
  typeof gatewayGuardrailEvaluatorSchemaDefinition
> {}
export const gatewayGuardrailEvaluatorSchema: GatewayGuardrailEvaluatorSchema =
  gatewayGuardrailEvaluatorSchemaDefinition;
export type GatewayGuardrailEvaluator = z.infer<typeof gatewayGuardrailEvaluatorSchema>;

type Direction = "PRE" | "POST" | "STREAM_CHUNK";

/** What exists when the check runs: no reply before the model call, only text in a chunk. */
export function gatewayGuardrailSourcesOf(
  direction: Direction,
): readonly [GatewayGuardrailSource, ...GatewayGuardrailSource[]] {
  if (direction === "PRE") return ["input"];
  return direction === "POST" ? ["output", "input"] : ["output"];
}

/** Whether the evaluator can run at this point of the call; the refusal is null when it can. */
export function readGatewayGuardrailRefusal({
  refusal,
  engineKind,
  direction,
}: Pick<GatewayGuardrailEvaluator, "refusal" | "engineKind"> & {
  direction: Direction;
}): Pick<GatewayGuardrailEvaluator, "refusal"> {
  if (refusal) return { refusal };
  const skipsChunks = direction === "STREAM_CHUNK" && engineKind === "decision";
  return { refusal: skipsChunks ? "no_stream_chunks" : null };
}

/**
 * The variables a new guardrail starts with: each reads the part it is named after. A specialised
 * model after the model call checks the reply alone, as the request was checked before the call.
 */
export function defaultGatewayGuardrailVariables({
  fields,
  direction,
  engineKind,
}: {
  fields: readonly GatewayGuardrailField[];
  direction: Direction;
  engineKind: string | null;
}): GatewayGuardrailVariables {
  const sources = gatewayGuardrailSourcesOf(direction);
  const hasOutput = fields.some(({ name }) => name === "output");
  const variables = new Map<string, GatewayGuardrailSource>();
  for (const { name, isOptional } of fields) {
    if (name === "input" && engineKind === "specialised" && direction !== "PRE") {
      if (!hasOutput) variables.set(name, "output");
      continue;
    }
    const named = sources.find((source) => source === name);
    if (named) variables.set(name, named);
    else if (!isOptional && name !== "output" && sources.length === 1) {
      variables.set(name, sources[0]);
    }
  }
  return Object.fromEntries(variables);
}

/** The variables that cannot be filled, each with what to change; empty when all can. */
export function gatewayGuardrailVariableProblems({
  variables,
  fields,
  direction,
}: {
  variables: GatewayGuardrailVariables;
  fields: readonly GatewayGuardrailField[];
  direction: Direction;
}): Record<string, string> {
  const sources = gatewayGuardrailSourcesOf(direction);
  const problems = new Map<string, string>();
  for (const [name, source] of Object.entries(variables)) {
    if (!fields.some((field) => field.name === name)) {
      problems.set(name, `The evaluator has no variable named ${name}.`);
    } else if (!sources.includes(source)) {
      problems.set(
        name,
        source === "output"
          ? "The output exists only after the model call."
          : "A stream chunk carries no input.",
      );
    }
  }
  for (const { name, isOptional } of fields) {
    if (!isOptional && !Object.hasOwn(variables, name)) {
      problems.set(name, `Choose what ${name} reads.`);
    }
  }
  if (Object.keys(variables).length === 0 && problems.size === 0) {
    const [first] = fields;
    problems.set(
      first?.name ?? "input",
      first
        ? "Choose at least one variable to check."
        : "This version has no variable that reads the call. Choose another evaluator.",
    );
  }
  return Object.fromEntries(problems);
}
