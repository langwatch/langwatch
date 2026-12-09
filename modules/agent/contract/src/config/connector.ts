/**
 * The Scenario Connector agent (ADR-194) and its fixture types: JSON Schemas whose `default`s are
 * the factory, walked by hand because the browser's CSP refuses the `new Function` ajv compiles.
 * @see modules/agent/specs/scenario-connector-agent.feature
 */

import type { Named } from "@langwatch/module";
import { SECRET_NAME_PATTERN } from "@langwatch/secret-contract";
import { z } from "zod";

import { MAX_CALL_TIMEOUT_MS } from "../connected-agent.constants.ts";
import { baseAgentConfigSchema } from "./code.ts";

/** The JSON Schema `type`s a fixture schema may name. */
export const FIXTURE_SCHEMA_TYPES = [
  "object",
  "array",
  "string",
  "number",
  "integer",
  "boolean",
  "null",
] as const;
export type FixtureSchemaType = (typeof FIXTURE_SCHEMA_TYPES)[number];

/** How deep schema nodes nest, the root counted as one. */
export const MAX_FIXTURE_SCHEMA_DEPTH = 8;
/** The most fixture types one connector declares. */
export const MAX_CONNECTOR_FIXTURE_TYPES = 20;
/** All of a connector's fixture types together, serialized, in bytes. */
export const CONNECTOR_FIXTURE_TYPES_MAX_BYTES = 64 * 1024;
const MAX_DESCRIPTION_LENGTH = 500;
const MAX_ENUM_VALUES = 50;
const MAX_PROPERTIES = 100;
const NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_NAME_LENGTH = 64;
const RESERVED_NAMES = new Set(["__proto__", "constructor", "prototype"]);
const REFERENCE_KEY = "$ref";

const jsonValueSchema = z.json();
/** Any JSON value: what a default holds and what a filled fixture is made of. */
export type FixtureJsonValue = z.infer<typeof jsonValueSchema>;
type FixtureSchemaScalar = string | number | boolean | null;

/** One node of a fixture schema: the JSON Schema keywords LangWatch reads, and no others. */
export type FixtureJsonSchema = {
  type?: FixtureSchemaType;
  description?: string;
  default?: FixtureJsonValue;
  enum?: FixtureSchemaScalar[];
  properties?: Record<string, FixtureJsonSchema>;
  required?: string[];
  items?: FixtureJsonSchema;
};

/** UTF-8 size without TextEncoder, which this isomorphic package's lib does not declare. */
function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (const char of text) {
    const point = char.codePointAt(0) ?? 0;
    bytes += 1 + Number(point >= 0x80) + Number(point >= 0x800) + Number(point >= 0x10000);
  }
  return bytes;
}

/** Whether a JSON value's objects and lists nest past `limit`, measured over a stack. */
function valueNestsDeeperThan({ value, limit }: { value: unknown; limit: number }): boolean {
  const pending: { node: unknown; depth: number }[] = [{ node: value, depth: 1 }];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { node, depth } = next;
    if (typeof node !== "object" || node === null) continue;
    if (depth > limit) return true;
    for (const child of Object.values(node)) pending.push({ node: child, depth: depth + 1 });
  }
  return false;
}

/** Whether a schema's nodes, or a node's default, nest past the limit, so a fill stays shallow. */
function schemaNestsTooDeep(value: unknown): boolean {
  const pending: { node: unknown; depth: number }[] = [{ node: value, depth: 1 }];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { node, depth } = next;
    if (!isJsonObject(node)) continue;
    if (depth > MAX_FIXTURE_SCHEMA_DEPTH) return true;
    if (valueNestsDeeperThan({ value: node.default, limit: MAX_FIXTURE_SCHEMA_DEPTH })) return true;
    if (isJsonObject(node.items)) pending.push({ node: node.items, depth: depth + 1 });
    if (!isJsonObject(node.properties)) continue;
    for (const child of Object.values(node.properties)) {
      pending.push({ node: child, depth: depth + 1 });
    }
  }
  return false;
}

const fixtureSchemaNodeSchema: z.ZodType<FixtureJsonSchema> = z.lazy(() =>
  z
    .object({
      type: z.enum(FIXTURE_SCHEMA_TYPES).optional(),
      description: z.string().max(MAX_DESCRIPTION_LENGTH).optional(),
      default: jsonValueSchema.optional(),
      enum: z
        .array(z.union([z.string(), z.number(), z.boolean(), z.null()]))
        .min(1)
        .max(MAX_ENUM_VALUES, `An enum lists at most ${MAX_ENUM_VALUES} values`)
        .optional(),
      properties: z
        .record(z.string(), fixtureSchemaNodeSchema)
        .refine((properties) => Object.keys(properties).length <= MAX_PROPERTIES, {
          message: `An object schema lists at most ${MAX_PROPERTIES} properties`,
        })
        .optional(),
      required: z.array(z.string()).optional(),
      items: fixtureSchemaNodeSchema.optional(),
    })
    .strict()
    .superRefine((node, context) => {
      for (const issue of nodeIssues(node)) context.addIssue({ code: "custom", ...issue });
    }),
);

type NodeIssue = { path: (string | number)[]; message: string };

/** What one schema node gets wrong that its keywords' own shapes cannot refuse. */
function nodeIssues(node: FixtureJsonSchema): NodeIssue[] {
  return [
    ...misplacedKeywordIssues(node),
    ...reservedPropertyIssues(node),
    ...undeclaredRequiredIssues(node),
  ];
}

/** `properties` on a non-object schema, `items` on a non-array one. */
function misplacedKeywordIssues(node: FixtureJsonSchema): NodeIssue[] {
  const issues: NodeIssue[] = [];
  if (node.properties !== undefined && node.type !== "object") {
    issues.push({
      path: ["properties"],
      message: 'Only an object schema ("type": "object") lists properties',
    });
  }
  if (node.items !== undefined && node.type !== "array") {
    issues.push({ path: ["items"], message: 'Only an array schema ("type": "array") has items' });
  }
  return issues;
}

function reservedPropertyIssues(node: FixtureJsonSchema): NodeIssue[] {
  return Object.keys(node.properties ?? {})
    .filter((key) => RESERVED_NAMES.has(key))
    .map((key) => ({ path: ["properties", key], message: `A property cannot be named ${key}` }));
}

function undeclaredRequiredIssues(node: FixtureJsonSchema): NodeIssue[] {
  const properties = node.properties ?? {};
  return (node.required ?? [])
    .filter((key) => !Object.hasOwn(properties, key))
    .map((key) => ({
      path: ["required"],
      message: `"${key}" is required but is not one of the schema's properties`,
    }));
}

// The depth check refuses first, so the lazy schema never recurses past the limit.
const fixtureJsonSchemaDefinition = z.preprocess<
  unknown,
  typeof fixtureSchemaNodeSchema,
  z.input<typeof fixtureSchemaNodeSchema>
>((value, context) => {
  if (schemaNestsTooDeep(value)) {
    context.addIssue({
      code: "custom",
      message: `A fixture schema, and each default in it, nests at most ${MAX_FIXTURE_SCHEMA_DEPTH} levels`,
    });
  }
  return value;
}, fixtureSchemaNodeSchema);
/** A JSON Schema subset: type, description, default, enum, properties, required and items. */
export const fixtureJsonSchema: z.ZodType<FixtureJsonSchema> = fixtureJsonSchemaDefinition;

const connectorFixtureTypeSchemaDefinition = z
  .object({
    /** The scenario parameter this type fills, an entity type such as `users`. */
    name: z
      .string()
      .min(1)
      .max(MAX_NAME_LENGTH)
      .regex(
        NAME_PATTERN,
        "A fixture type name starts with a letter or underscore and may contain only letters, digits and underscores",
      )
      .refine((name) => !RESERVED_NAMES.has(name), {
        message: `A fixture type cannot be named ${[...RESERVED_NAMES].join(", ")}`,
      }),
    /** Whether the scenario sets a list of entities rather than one. */
    list: z.boolean(),
    description: z.string().max(MAX_DESCRIPTION_LENGTH).optional(),
    schema: fixtureJsonSchema.refine((schema) => schema.type === "object", {
      message: 'A fixture type\'s schema is an object schema ("type": "object")',
    }),
  })
  .strict();
/** One entity type a connector's setup can create. */
export const connectorFixtureTypeSchema: z.ZodType<ConnectorFixtureType> =
  connectorFixtureTypeSchemaDefinition;
export type ConnectorFixtureType = {
  name: string;
  list: boolean;
  description?: string;
  schema: FixtureJsonSchema;
};

/** Every node of a schema with a default, and where it sits for a refusal. */
function nodesWithDefaults(
  node: FixtureJsonSchema,
  at: (string | number)[],
): { node: FixtureJsonSchema; at: (string | number)[] }[] {
  const own = node.default === undefined ? [] : [{ node, at }];
  const items = node.items ? nodesWithDefaults(node.items, [...at, "items"]) : [];
  const properties = Object.entries(node.properties ?? {}).flatMap(([key, child]) =>
    nodesWithDefaults(child, [...at, "properties", key]),
  );
  return [...own, ...items, ...properties];
}

const connectorFixtureTypesSchemaDefinition = z
  .array(connectorFixtureTypeSchema)
  .max(
    MAX_CONNECTOR_FIXTURE_TYPES,
    `A connector declares at most ${MAX_CONNECTOR_FIXTURE_TYPES} fixture types`,
  )
  .superRefine((types, context) => {
    if (utf8ByteLength(JSON.stringify(types)) > CONNECTOR_FIXTURE_TYPES_MAX_BYTES) {
      context.addIssue({
        code: "custom",
        message: `A connector's fixture types are at most ${CONNECTOR_FIXTURE_TYPES_MAX_BYTES / 1024} KiB together`,
      });
      return;
    }
    const names = new Set<string>();
    for (const [index, type] of types.entries()) {
      if (names.has(type.name)) {
        context.addIssue({
          code: "custom",
          path: [index, "name"],
          message: `Duplicate fixture type name "${type.name}"`,
        });
      }
      names.add(type.name);
      for (const { node, at } of nodesWithDefaults(type.schema, [index, "schema"])) {
        const budget: FillBudget = { bytes: FIXTURE_FILL_MAX_BYTES };
        const filled = fillNode({ value: node.default ?? null, node, path: type.name, budget });
        if (filled.ok) continue;
        context.addIssue({
          code: "custom",
          path: [...at, "default"],
          message: `The default does not fit its own schema: ${filled.reason}`,
        });
      }
    }
  });
/** The fixture types a connector declares: unique names, defaults that fit, at most 64 KiB. */
export const connectorFixtureTypesSchema: z.ZodType<ConnectorFixtureType[]> =
  connectorFixtureTypesSchemaDefinition;

/**
 * The fixture types a stored connector config declares, read per entry: an unreadable entry, a
 * repeated name or a name its run parameters also declare is dropped, so one bad entry never
 * hides the rest.
 */
export function readConnectorFixtureTypes(config: unknown): ConnectorFixtureType[] {
  if (!isJsonObject(config) || !Array.isArray(config.fixtureTypes)) return [];
  const runParameterNames = new Set(
    (Array.isArray(config.runParameters) ? config.runParameters : []).flatMap((entry: unknown) =>
      isJsonObject(entry) && typeof entry.name === "string" ? [entry.name] : [],
    ),
  );
  const names = new Set<string>();
  const readable = config.fixtureTypes.flatMap((entry: unknown): ConnectorFixtureType[] => {
    const parsed = connectorFixtureTypesSchema.safeParse([entry]);
    const [type] = parsed.success ? parsed.data : [];
    if (!type || names.has(type.name) || runParameterNames.has(type.name)) return [];
    names.add(type.name);
    return [type];
  });
  return readable.slice(0, MAX_CONNECTOR_FIXTURE_TYPES);
}

/**
 * What filling a fixture came to: the value with its defaults, or the first place it broke.
 * `tooLarge` marks a fill refused for passing the byte budget, with the bytes it had copied,
 * not for breaking the schema.
 */
export type FillFixtureResult =
  | { ok: true; value: FixtureJsonValue }
  | { ok: false; path: string; reason: string; tooLarge?: never }
  | { ok: false; path: string; reason: string; tooLarge: true; bytes: number };

/**
 * The bytes of defaults one fill may copy. Nested list defaults multiply as they fill, so the
 * budget is debited while the value is built and refuses before an oversized fill exists.
 */
export const FIXTURE_FILL_MAX_BYTES = 64 * 1024;
/** What one fill has left to copy, shared by every node it visits. */
type FillBudget = { bytes: number };

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Exactly `{"$ref": "<string>"}`: a link setup resolves, which stands in for any field. */
function isReference(value: unknown): boolean {
  if (!isJsonObject(value)) return false;
  const keys = Object.keys(value);
  return keys.length === 1 && keys[0] === REFERENCE_KEY && typeof value[REFERENCE_KEY] === "string";
}

const TYPE_NOUNS: Record<FixtureSchemaType, string> = {
  object: "an object",
  array: "a list",
  string: "a string",
  number: "a number",
  integer: "an integer",
  boolean: "true or false",
  null: "null",
};

function fitsType({ value, type }: { value: unknown; type: FixtureSchemaType }): boolean {
  switch (type) {
    case "object":
      return isJsonObject(value);
    case "array":
      return Array.isArray(value);
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "null":
      return value === null;
  }
}

/** One value against one node: fills missing defaults, recurses, then checks `required`. */
function fillNode({
  value,
  node,
  path,
  budget,
}: {
  value: FixtureJsonValue;
  node: FixtureJsonSchema;
  path: string;
  budget: FillBudget;
}): FillFixtureResult {
  if (isReference(value)) return { ok: true, value };
  const checked = checkValue({ value, node, path });
  if (!checked.ok) return checked;
  if (Array.isArray(value)) return fillItems({ items: value, node, path, budget });
  if (!isJsonObject(value)) return { ok: true, value };
  return fillProperties({ value, node, path, budget });
}

/** Whether a value fits its node's `type` and `enum`, or where and why it breaks one. */
function checkValue({
  value,
  node,
  path,
}: {
  value: FixtureJsonValue;
  node: FixtureJsonSchema;
  path: string;
}): { ok: true } | { ok: false; path: string; reason: string } {
  if (node.type !== undefined && !fitsType({ value, type: node.type })) {
    return { ok: false, path, reason: `must be ${TYPE_NOUNS[node.type]}` };
  }
  if (node.enum !== undefined && !node.enum.some((option) => option === value)) {
    return {
      ok: false,
      path,
      reason: `must be one of ${node.enum.map((option) => JSON.stringify(option)).join(", ")}`,
    };
  }
  return { ok: true };
}

/** Each item of a list against the node's `items`, stopping at the first that breaks. */
function fillItems({
  items,
  node,
  path,
  budget,
}: {
  items: FixtureJsonValue[];
  node: FixtureJsonSchema;
  path: string;
  budget: FillBudget;
}): FillFixtureResult {
  if (!node.items) return { ok: true, value: items };
  const filled: FixtureJsonValue[] = [];
  for (const [index, item] of items.entries()) {
    const result = fillNode({ value: item, node: node.items, path: `${path}[${index}]`, budget });
    if (!result.ok) return result;
    filled.push(result.value);
  }
  return { ok: true, value: filled };
}

/** An object's declared fields: fills missing defaults, recurses, then checks `required`. */
function fillProperties({
  value,
  node,
  path,
  budget,
}: {
  value: Record<string, FixtureJsonValue>;
  node: FixtureJsonSchema;
  path: string;
  budget: FillBudget;
}): FillFixtureResult {
  const result: Record<string, FixtureJsonValue> = { ...value };
  for (const [key, child] of Object.entries(node.properties ?? {})) {
    const present = Object.hasOwn(value, key);
    // A field the scenario leaves out without a default stays absent: setup generates it.
    if (!present && child.default === undefined) continue;
    const field = present
      ? { ok: true as const, value: value[key] as FixtureJsonValue }
      : copyDefault({ node: child, budget });
    if (!field.ok) {
      return {
        ok: false,
        path: `${path}.${key}`,
        reason: `brings the filled defaults past ${FIXTURE_FILL_MAX_BYTES / 1024} KiB`,
        tooLarge: true,
        bytes: FIXTURE_FILL_MAX_BYTES - budget.bytes,
      };
    }
    const filled = fillNode({ value: field.value, node: child, path: `${path}.${key}`, budget });
    if (!filled.ok) return filled;
    result[key] = filled.value;
  }
  for (const key of node.required ?? []) {
    if (!Object.hasOwn(result, key)) {
      return { ok: false, path: `${path}.${key}`, reason: "is required and has no default" };
    }
  }
  return { ok: true, value: result };
}

/** A fresh copy of the node's default, debited from the budget, or a refusal once it is spent. */
function copyDefault({
  node,
  budget,
}: {
  node: FixtureJsonSchema;
  budget: FillBudget;
}): { ok: true; value: FixtureJsonValue } | { ok: false; reason: "budget_exhausted" } {
  const text = JSON.stringify(node.default ?? null);
  budget.bytes -= utf8ByteLength(text);
  if (budget.bytes < 0) return { ok: false, reason: "budget_exhausted" };
  return { ok: true, value: JSON.parse(text) as FixtureJsonValue };
}

/**
 * Fills a scenario's fixture from the connector's declared type: each field it leaves out takes
 * the schema's default, each field it sets is checked and kept, extra fields pass. A list type
 * needs a list of objects, a single type one object. Paths read like a `$ref`: `users[0].role`.
 */
export function fillFixture({
  value,
  type,
}: {
  value: unknown;
  type: ConnectorFixtureType;
}): FillFixtureResult {
  const budget: FillBudget = { bytes: FIXTURE_FILL_MAX_BYTES };
  if (!type.list) {
    if (!isJsonObject(value)) return { ok: false, path: type.name, reason: "must be one object" };
    const node = type.schema;
    return fillNode({ value: value as FixtureJsonValue, node, path: type.name, budget });
  }
  if (!Array.isArray(value)) {
    return { ok: false, path: type.name, reason: "must be a list of objects" };
  }
  const entities: FixtureJsonValue[] = [];
  for (const [index, entity] of value.entries()) {
    const path = `${type.name}[${index}]`;
    if (!isJsonObject(entity)) return { ok: false, path, reason: "must be an object" };
    const node = type.schema;
    const filled = fillNode({ value: entity as FixtureJsonValue, node, path, budget });
    if (!filled.ok) return filled;
    entities.push(filled.value);
  }
  return { ok: true, value: entities };
}

/** The languages the code runner offers for a block; JavaScript and TypeScript wait on ADR-183. */
export const CONNECTOR_BLOCK_LANGUAGES = ["python"] as const;
export type ConnectorBlockLanguage = (typeof CONNECTOR_BLOCK_LANGUAGES)[number];

/** A block's code, in bytes. */
export const CONNECTOR_BLOCK_MAX_BYTES = 64 * 1024;
/** All the secret values a setup block returns for its run, together, in bytes. */
export const CONNECTOR_SETUP_SECRETS_MAX_BYTES = 64 * 1024;

/**
 * The shortest call timeout: the block itself runs 5 s under its budget (ADR-194), so the
 * minimum sits above 5 s and leaves the block at least 1 s.
 */
export const CONNECTOR_TIMEOUT_MIN_MS = 6_000;

/** The most project secrets one connector may name; the prefetch refuses more before any read. */
export const CONNECTOR_SECRET_NAMES_MAX = 50;

const connectorBlockSchemaDefinition = z.object({
  language: z.enum(CONNECTOR_BLOCK_LANGUAGES),
  code: z
    .string()
    .min(1, "A connector block needs code.")
    .refine(
      (code) => utf8ByteLength(code) <= CONNECTOR_BLOCK_MAX_BYTES,
      `A connector block's code is at most ${CONNECTOR_BLOCK_MAX_BYTES / 1024} KiB.`,
    ),
});
export interface ConnectorBlockSchema extends Named<typeof connectorBlockSchemaDefinition> {}
export const connectorBlockSchema: ConnectorBlockSchema = connectorBlockSchemaDefinition;
export type ConnectorBlock = z.infer<typeof connectorBlockSchema>;

/** A connector's blocks, in the order a run calls them. */
export const CONNECTOR_BLOCK_KINDS = ["setup", "call", "teardown"] as const;
export type ConnectorBlockKind = (typeof CONNECTOR_BLOCK_KINDS)[number];

/**
 * Why the last derive did not replace a connector's input schema, which stays as it was: a block
 * that does not import (named with its line), a derive past its time, or no code runner.
 */
const connectorInputSchemaIssueSchemaDefinition = z.object({
  reason: z.enum(["code_error", "timed_out", "unavailable"]),
  block: z.enum(CONNECTOR_BLOCK_KINDS).optional(),
  line: z.number().int().positive().optional(),
  message: z.string(),
});
export interface ConnectorInputSchemaIssueSchema extends Named<
  typeof connectorInputSchemaIssueSchemaDefinition
> {}
export const connectorInputSchemaIssueSchema: ConnectorInputSchemaIssueSchema =
  connectorInputSchemaIssueSchemaDefinition;
export type ConnectorInputSchemaIssue = z.infer<typeof connectorInputSchemaIssueSchema>;

/** The blocks each input is a parameter of, by input name. */
const connectorInputSchemaUsedBySchema = z.record(
  z.string(),
  z.array(z.enum(CONNECTOR_BLOCK_KINDS)),
);

/**
 * What deriving a connector's blocks found (ADR-226): each block's schema and the merged one, a
 * name two blocks declare unalike, or why it could not be read. `inputSchema` is null when no
 * block takes a parameter after `input`, so the connector keeps its declared parameters.
 */
const connectorInputSchemaDerivationSchemaDefinition = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("derived"),
    blocks: z.partialRecord(z.enum(CONNECTOR_BLOCK_KINDS), z.record(z.string(), z.unknown())),
    inputSchema: z.record(z.string(), z.unknown()).nullable(),
    inputSchemaHash: z.string().optional(),
    usedBy: connectorInputSchemaUsedBySchema,
  }),
  z.object({
    status: z.literal("conflict"),
    parameter: z.string(),
    blocks: z.array(z.enum(CONNECTOR_BLOCK_KINDS)),
    message: z.string(),
  }),
  z.object({ status: z.literal("failed"), issue: connectorInputSchemaIssueSchema }),
]);
export interface ConnectorInputSchemaDerivationSchema extends Named<
  typeof connectorInputSchemaDerivationSchemaDefinition
> {}
export const connectorInputSchemaDerivationSchema: ConnectorInputSchemaDerivationSchema =
  connectorInputSchemaDerivationSchemaDefinition;
export type ConnectorInputSchemaDerivation = z.infer<typeof connectorInputSchemaDerivationSchema>;

/** The blocks the editor asks a schema of, saved or not. */
const deriveConnectorInputSchemaInputSchemaDefinition = z.object({
  projectId: z.string(),
  call: connectorBlockSchema,
  setup: connectorBlockSchema.optional(),
  teardown: connectorBlockSchema.optional(),
});
export interface DeriveConnectorInputSchemaInputSchema extends Named<
  typeof deriveConnectorInputSchemaInputSchemaDefinition
> {}
export const deriveConnectorInputSchemaInputSchema: DeriveConnectorInputSchemaInputSchema =
  deriveConnectorInputSchemaInputSchemaDefinition;
export type DeriveConnectorInputSchemaInput = z.infer<typeof deriveConnectorInputSchemaInputSchema>;

const connectorAgentConfigSchemaDefinition = z
  .object({
    ...baseAgentConfigSchema.shape,
    /** Runs each turn: sends the scenario's message to the customer's API, returns the reply. */
    call: connectorBlockSchema,
    /** Makes the run's test data and returns `{ state, secrets? }`. */
    setup: connectorBlockSchema.optional(),
    /** Removes the test data, given the state setup returned. */
    teardown: connectorBlockSchema.optional(),
    /** The project secrets the blocks may read; no other secret travels to them. */
    secretNames: z
      .array(
        z
          .string()
          .regex(
            SECRET_NAME_PATTERN,
            "A secret name is capital letters, digits and underscores, starting with a letter.",
          ),
      )
      .max(
        CONNECTOR_SECRET_NAMES_MAX,
        `A connector names at most ${CONNECTOR_SECRET_NAMES_MAX} secrets.`,
      )
      .default([]),
    fixturesDatasetId: z
      .string()
      .min(1)
      .optional()
      .describe("Deprecated and ignored. Kept so stored configs read and save unchanged."),
    /** The fixture entity types setup creates; each schema's defaults fill what scenarios omit. */
    fixtureTypes: connectorFixtureTypesSchema
      .optional()
      .describe(
        "The fixture entity types this connector's setup creates, up to 20: name, list, description and a JSON Schema whose defaults fill the fields a scenario leaves out.",
      ),
    /** Derived on save from the blocks' typed `__call__`, never written by hand (ADR-226). */
    inputSchema: z.record(z.string(), z.unknown()).optional(),
    inputSchemaHash: z.string().optional(),
    inputSchemaUsedBy: connectorInputSchemaUsedBySchema.optional(),
    /** Set when the last save's derive kept the schema before it; cleared by the next good one. */
    inputSchemaIssue: connectorInputSchemaIssueSchema.optional(),
    /** The call block's budget per turn, in milliseconds. */
    timeoutMs: z
      .number()
      .int()
      .min(
        CONNECTOR_TIMEOUT_MIN_MS,
        `A connector's call timeout is at least ${CONNECTOR_TIMEOUT_MIN_MS / 1000} seconds.`,
      )
      .max(
        MAX_CALL_TIMEOUT_MS,
        `A connector's call timeout is at most ${MAX_CALL_TIMEOUT_MS / 1000} seconds.`,
      )
      .optional(),
  })
  .superRefine((config, context) => {
    const runParameterNames = new Set((config.runParameters ?? []).map(({ name }) => name));
    for (const [index, { name }] of (config.fixtureTypes ?? []).entries()) {
      if (!runParameterNames.has(name)) continue;
      context.addIssue({
        code: "custom",
        path: ["fixtureTypes", index, "name"],
        message: `"${name}" is declared as both a run parameter and a fixture type`,
      });
    }
  });
export interface ConnectorAgentConfigSchema extends Named<
  typeof connectorAgentConfigSchemaDefinition
> {}
export const connectorAgentConfigSchema: ConnectorAgentConfigSchema =
  connectorAgentConfigSchemaDefinition;
export type ConnectorAgentConfig = z.infer<typeof connectorAgentConfigSchema>;
