/**
 * An agent's input schema as the rows a parameters table lists: one per top-level property, an
 * entity's fields one level below it. Read only: the defaults are the ones its code declares.
 * @see specs/features/agents/connected-agents-ui.feature
 */

import type { InputSchemaDocument } from "@langwatch/agent-contract";

/** One input, or one field of an entity input. */
export type InputSchemaRow = {
  name: string;
  /** "string", "integer", "object", "list of object", "any value"... */
  type: string;
  options: readonly string[];
  required: boolean;
  /** The code's default as text; null while it declares none. */
  defaultText: string | null;
  /** An entity's fields; empty for a scalar and below the last level shown. */
  fields: readonly InputSchemaRow[];
};

type SchemaNode = Record<string, unknown>;

const ANY_VALUE = "any value";
const DEFS_POINTER = "#/$defs/";
/** Top-level inputs and their fields; deeper entities read as "object" without fields. */
const MAX_LEVELS = 2;
const SCALAR_TYPES = new Set(["string", "number", "integer", "boolean"]);

/** The rows of an input schema, in the order its properties are declared. */
export function inputSchemaRows(schema: InputSchemaDocument | undefined): InputSchemaRow[] {
  if (!schema) return [];
  return rowsOf({
    properties: schema.properties,
    required: schema.required,
    defs: schema.$defs ?? {},
    level: 1,
  });
}

function rowsOf({
  properties,
  required,
  defs,
  level,
}: {
  properties: unknown;
  required: unknown;
  defs: Readonly<Record<string, SchemaNode>>;
  level: number;
}): InputSchemaRow[] {
  if (!isRecord(properties)) return [];
  const requiredNames = new Set(Array.isArray(required) ? required : []);
  return Object.entries(properties).flatMap(([name, node]) =>
    isRecord(node) ? [rowOf({ name, node, required: requiredNames.has(name), defs, level })] : [],
  );
}

function rowOf({
  name,
  node,
  required,
  defs,
  level,
}: {
  name: string;
  node: SchemaNode;
  required: boolean;
  defs: Readonly<Record<string, SchemaNode>>;
  level: number;
}): InputSchemaRow {
  const { schema, nullable } = withoutNull(node);
  const resolved = followRef({ node: schema, defs });
  const items =
    resolved.type === "array" && isRecord(resolved.items)
      ? followRef({ node: resolved.items, defs })
      : undefined;
  const entity = [resolved, items].find((node) => node !== undefined && isObjectSchema(node));
  const defaultValue = [node, schema, resolved].find((candidate) =>
    Object.hasOwn(candidate, "default"),
  )?.default;
  return {
    name,
    type: typeOf({ node: resolved, items, defaultValue }),
    options: Array.isArray(resolved.enum) ? resolved.enum.map(textOf) : [],
    // A value that may be null is optional, whatever "required" lists.
    required: required && !nullable,
    defaultText: defaultValue === undefined ? null : textOf(defaultValue),
    fields:
      entity && level < MAX_LEVELS
        ? rowsOf({
            properties: entity.properties,
            required: entity.required,
            defs,
            level: level + 1,
          })
        : [],
  };
}

/** The node without its null branch: `anyOf` with null, or a type list naming "null". */
function withoutNull(node: SchemaNode): { schema: SchemaNode; nullable: boolean } {
  if (Array.isArray(node.type)) {
    const types = node.type.filter((type) => type !== "null");
    const type = types.length === 1 ? types[0] : undefined;
    return { schema: { ...node, type }, nullable: types.length < node.type.length };
  }
  const branches = node.anyOf ?? node.oneOf;
  if (!Array.isArray(branches)) return { schema: node, nullable: false };
  const records = branches.filter(isRecord);
  const values = records.filter((branch) => branch.type !== "null");
  const nullable = values.length < records.length;
  return { schema: values.length === 1 && values[0] ? values[0] : {}, nullable };
}

/** A `$defs` reference followed once; a single-entry `allOf` reads as its entry. */
function followRef({
  node,
  defs,
}: {
  node: SchemaNode;
  defs: Readonly<Record<string, SchemaNode>>;
}): SchemaNode {
  const [only] = Array.isArray(node.allOf) && node.allOf.length === 1 ? node.allOf : [];
  const target = isRecord(only) ? only : node;
  const ref = target.$ref;
  if (typeof ref !== "string" || !ref.startsWith(DEFS_POINTER)) return target;
  const key = ref.slice(DEFS_POINTER.length);
  const defined = Object.hasOwn(defs, key) ? defs[key] : undefined;
  return isRecord(defined) ? defined : {};
}

function typeOf({
  node,
  items,
  defaultValue,
}: {
  node: SchemaNode;
  items: SchemaNode | undefined;
  defaultValue: unknown;
}): string {
  if (isObjectSchema(node)) return "object";
  if (node.type === "array") {
    if (!items) return "list";
    if (isObjectSchema(items)) return "list of object";
    return typeof items.type === "string" && SCALAR_TYPES.has(items.type)
      ? `list of ${items.type}`
      : "list";
  }
  if (typeof node.type === "string" && SCALAR_TYPES.has(node.type)) return node.type;
  // An untyped declaration takes any JSON (ADR-230): an object or list default names its kind.
  if (Array.isArray(defaultValue)) return "list";
  if (isRecord(defaultValue)) return "object";
  const values = [...(Array.isArray(node.enum) ? node.enum : []), defaultValue];
  const typed = values.find((value) => ["string", "number", "boolean"].includes(typeof value));
  return typed === undefined ? ANY_VALUE : typeof typed;
}

function isObjectSchema(node: SchemaNode): boolean {
  return node.type === "object" || isRecord(node.properties);
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

function isRecord(value: unknown): value is SchemaNode {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
