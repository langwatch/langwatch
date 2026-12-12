/**
 * An agent's setup inputs as one object schema, one top-level property per input (ADR-226).
 * @see modules/agent/specs/agent-input-schema.feature
 */

import type { Named } from "@langwatch/module";
import { z } from "zod";

import type { ConnectedParameterDefinition } from "./connected.ts";

type InputScalar = string | number | boolean;

/** One input: the JSON Schema keywords LangWatch reads off a run parameter. */
export type AgentInputProperty = {
  type?: "string" | "number" | "boolean";
  description?: string;
  default?: ConnectedParameterDefinition["defaultValue"];
  enum?: InputScalar[];
};

/** Every input an agent takes, one top-level property each. */
export type AgentInputSchema = {
  type: "object";
  properties: Record<string, AgentInputProperty>;
  required?: string[];
};

const inputSchemaNodeSchema = z.record(z.string(), z.unknown());

/**
 * An input schema as a view reads it: an object schema whose nodes may hold any keyword, with the
 * `$defs` a pydantic or zod model emits for its types.
 */
const inputSchemaDocumentSchemaDefinition = z.object({
  type: z.literal("object"),
  properties: z.record(z.string(), inputSchemaNodeSchema),
  required: z.array(z.string()).optional(),
  $defs: z.record(z.string(), inputSchemaNodeSchema).optional(),
});
export interface InputSchemaDocumentSchema extends Named<
  typeof inputSchemaDocumentSchemaDefinition
> {}
export const inputSchemaDocumentSchema: InputSchemaDocumentSchema =
  inputSchemaDocumentSchemaDefinition;
export type InputSchemaDocument = z.infer<typeof inputSchemaDocumentSchema>;

/** What a connected agent registered: its input schema, or none this version can read. */
export type RegisteredInputSchema =
  | { registered: true; schema: InputSchemaDocument }
  | { registered: false };

/**
 * The input schema a connected agent registered from its code, when it is an object schema with
 * properties; none from an SDK that sends no schema, or one this version cannot read.
 */
export function registeredInputSchemaOf(config: unknown): RegisteredInputSchema {
  if (typeof config !== "object" || config === null) return { registered: false };
  const parsed = inputSchemaDocumentSchema.safeParse(
    (config as { inputSchema?: unknown }).inputSchema,
  );
  return parsed.success ? { registered: true, schema: parsed.data } : { registered: false };
}

/**
 * One input schema from today's declarations, in the order declared. A secret is never an agent
 * input, and a repeated name keeps the first.
 */
export function agentInputSchemaOf({
  parameters = [],
}: {
  parameters?: readonly ConnectedParameterDefinition[];
}): AgentInputSchema {
  const names = new Set<string>();
  const properties: [string, AgentInputProperty][] = [];
  const required: string[] = [];
  for (const parameter of parameters) {
    if (parameter.secret === true || names.has(parameter.name)) continue;
    names.add(parameter.name);
    properties.push([parameter.name, inputProperty(parameter)]);
    if (parameter.required === true) required.push(parameter.name);
  }
  // fromEntries defines own properties, so no input name can reach a prototype.
  return {
    type: "object",
    properties: Object.fromEntries(properties),
    ...(required.length > 0 ? { required } : {}),
  };
}

/** The inputs, as the parameter definitions they were declared as. */
export function inputSchemaParameters(schema: AgentInputSchema): ConnectedParameterDefinition[] {
  const required = new Set(schema.required ?? []);
  return Object.entries(schema.properties).map(
    ([name, { type, description, default: defaultValue, enum: options }]) => ({
      name,
      ...(type === undefined ? {} : { type }),
      ...(description === undefined ? {} : { description }),
      ...(defaultValue === undefined ? {} : { defaultValue }),
      ...(options === undefined ? {} : { options }),
      ...(required.has(name) ? { required: true } : {}),
    }),
  );
}

function inputProperty({
  type,
  description,
  defaultValue,
  options,
}: ConnectedParameterDefinition): AgentInputProperty {
  return {
    ...(type === undefined ? {} : { type }),
    ...(description === undefined ? {} : { description }),
    ...(defaultValue === undefined ? {} : { default: defaultValue }),
    ...(options === undefined ? {} : { enum: options }),
  };
}
