/**
 * An agent's setup inputs as one object schema, one top-level property per input (ADR-226).
 * Fixture types are `$defs` entities, as pydantic and zod emit them, so they read back unchanged.
 * @see modules/agent/specs/agent-input-schema.feature
 */

import type { Named } from "@langwatch/module";
import { z } from "zod";

import type { ConnectedParameterDefinition } from "./connected.ts";
import type { ConnectorFixtureType, FixtureJsonSchema } from "./connector.ts";

const DEFS_POINTER = "#/$defs/";

/** A link to an entity schema in `$defs`; never a value link, which lives in values. */
export type InputSchemaReference = { $ref: string };

/** One input: a scalar, one entity, or a list of entities. */
export type AgentInputProperty =
  | FixtureJsonSchema
  | (InputSchemaReference & { description?: string })
  | { type: "array"; description?: string; items: InputSchemaReference };

/** Every input an agent takes, one top-level property each. */
export type AgentInputSchema = {
  type: "object";
  properties: Record<string, AgentInputProperty>;
  required?: string[];
  $defs?: Record<string, FixtureJsonSchema>;
};

const inputSchemaNodeSchema = z.record(z.string(), z.unknown());

/** An input schema as a view reads it: an object schema whose nodes may hold any keyword. */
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
 * One input schema from today's declarations: fixture types first, in the order declared, then
 * the scalar parameters. A secret is never an agent input, and a repeated name keeps the first.
 */
export function agentInputSchemaOf({
  parameters = [],
  fixtureTypes = [],
}: {
  parameters?: readonly ConnectedParameterDefinition[];
  fixtureTypes?: readonly ConnectorFixtureType[];
}): AgentInputSchema {
  const names = new Set<string>();
  const properties: [string, AgentInputProperty][] = [];
  const defs: [string, FixtureJsonSchema][] = [];
  const required: string[] = [];
  for (const { name, list, description, schema } of fixtureTypes) {
    if (names.has(name)) continue;
    names.add(name);
    defs.push([name, schema]);
    properties.push([name, entityProperty({ name, list, description })]);
  }
  for (const parameter of parameters) {
    if (parameter.secret === true || names.has(parameter.name)) continue;
    names.add(parameter.name);
    properties.push([parameter.name, scalarProperty(parameter)]);
    if (parameter.required === true) required.push(parameter.name);
  }
  // fromEntries defines own properties, so no input name can reach a prototype.
  return {
    type: "object",
    properties: Object.fromEntries(properties),
    ...(required.length > 0 ? { required } : {}),
    ...(defs.length > 0 ? { $defs: Object.fromEntries(defs) } : {}),
  };
}

/** The scalar inputs, as the parameter definitions they were declared as. */
export function inputSchemaParameters(schema: AgentInputSchema): ConnectedParameterDefinition[] {
  const required = new Set(schema.required ?? []);
  return Object.entries(schema.properties).flatMap(
    ([name, node]): ConnectedParameterDefinition[] => {
      const input = inputKindOf(node);
      if (input.kind === "entity") return [];
      const { type, description, default: defaultValue, enum: options } = input.schema;
      return [
        {
          name,
          ...(isParameterType(type) ? { type } : {}),
          ...(description === undefined ? {} : { description }),
          ...(isScalar(defaultValue) ? { defaultValue } : {}),
          ...(options === undefined ? {} : { options: options.filter(isScalar) }),
          ...(required.has(name) ? { required: true } : {}),
        },
      ];
    },
  );
}

/** The entity inputs, as the fixture types they were declared as; a dangling `$ref` reads none. */
export function inputSchemaFixtureTypes(schema: AgentInputSchema): ConnectorFixtureType[] {
  const defs = schema.$defs ?? {};
  return Object.entries(schema.properties).flatMap(([name, node]): ConnectorFixtureType[] => {
    const entity = inputKindOf(node);
    if (entity.kind === "scalar" || !entity.ref.startsWith(DEFS_POINTER)) return [];
    const key = entity.ref.slice(DEFS_POINTER.length);
    const defined = Object.hasOwn(defs, key) ? defs[key] : undefined;
    if (!defined) return [];
    const { description } = node;
    return [
      {
        name,
        list: entity.list,
        ...(description === undefined ? {} : { description }),
        schema: defined,
      },
    ];
  });
}

function entityProperty({
  name,
  list,
  description,
}: Pick<ConnectorFixtureType, "name" | "list" | "description">): AgentInputProperty {
  const reference: InputSchemaReference = { $ref: `${DEFS_POINTER}${name}` };
  const described = description === undefined ? {} : { description };
  return list ? { type: "array", ...described, items: reference } : { ...reference, ...described };
}

function scalarProperty({
  type,
  description,
  defaultValue,
  options,
}: ConnectedParameterDefinition): FixtureJsonSchema {
  return {
    ...(type === undefined ? {} : { type }),
    ...(description === undefined ? {} : { description }),
    ...(defaultValue === undefined ? {} : { default: defaultValue }),
    ...(options === undefined ? {} : { enum: options }),
  };
}

/** An entity input, with where it points and whether it takes a list, or a scalar's schema. */
function inputKindOf(
  node: AgentInputProperty,
): { kind: "entity"; list: boolean; ref: string } | { kind: "scalar"; schema: FixtureJsonSchema } {
  if (isReference(node)) return { kind: "entity", list: false, ref: node.$ref };
  if (node.type === "array" && isReference(node.items)) {
    return { kind: "entity", list: true, ref: node.items.$ref };
  }
  return { kind: "scalar", schema: node as FixtureJsonSchema };
}

function isReference(value: unknown): value is InputSchemaReference {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as { $ref?: unknown }).$ref === "string"
  );
}

function isParameterType(type: unknown): type is "string" | "number" | "boolean" {
  return type === "string" || type === "number" || type === "boolean";
}

function isScalar(value: unknown): value is string | number | boolean {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}
