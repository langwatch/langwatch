/**
 * The root of a caller's schema, checked, with every property it declares in the caller's order.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import type { InstantEvalJsonSchemaRefusal } from "./instant-eval-json-schema-refusal.ts";
import {
  hasInvalidText,
  isJsonObject,
  type JsonObject,
  type JsonSchemaShape,
  jsonSchemaShapeOf,
} from "./instant-eval-json-schema-shape.ts";

/** The words a caller wrote on the whole answer or on one field. */
export type JsonSchemaWords = Readonly<{ title: string; description: string }>;

export type JsonSchemaField = Readonly<{
  name: string;
  shape: JsonSchemaShape;
  isRequired: boolean;
  words: JsonSchemaWords;
  /** What a reader takes the field to be when it is left out; undefined when nothing is said. */
  defaultValue: unknown;
}>;

export type JsonSchemaFields = Readonly<{
  words: JsonSchemaWords;
  fields: readonly JsonSchemaField[];
}>;

const ROOT_KEYWORDS = [
  "type",
  "properties",
  "required",
  "additionalProperties",
  "$schema",
  "$defs",
  "definitions",
  "title",
  "description",
  "default",
];

/** The drafts an answer check can read, under the exact names ajv registers them by. */
const DRAFTS = [
  "http://json-schema.org/draft-07/schema",
  "https://json-schema.org/draft/2019-09/schema",
  "https://json-schema.org/draft/2020-12/schema",
];

/** The checked root, or the first thing in it that stops a decision from filling it. */
export function readJsonSchemaFields(
  schema: unknown,
): JsonSchemaFields | InstantEvalJsonSchemaRefusal {
  if (!isJsonObject(schema) || schema.type !== "object") return "root_not_object";
  const { properties = {}, required = [] } = schema;
  const refusal = findRootRefusal(schema);
  if (refusal) return refusal;
  if (!isJsonObject(properties) || !isNameList(required)) return "invalid_schema";
  if (required.some((name) => !Object.hasOwn(properties, name))) return "required_field_undeclared";
  const names = new Set(required);
  const fields = Object.entries(properties).map(([name, property]) =>
    fieldOf({ name, property, isRequired: names.has(name) }),
  );
  return (
    findFieldRefusal(fields) ?? findDefinitionsRefusal(schema) ?? { words: wordsOf(schema), fields }
  );
}

function findRootRefusal(schema: JsonObject): InstantEvalJsonSchemaRefusal | undefined {
  const { additionalProperties = true, $schema = DRAFTS[0], $defs = {}, definitions = {} } = schema;
  const unread = Object.keys(schema).filter((key) => !ROOT_KEYWORDS.includes(key));
  if (unread.length > 0) return "unsupported_keyword";
  if (typeof additionalProperties !== "boolean") return "unsupported_keyword";
  if (hasInvalidText(schema) || typeof $schema !== "string") return "invalid_schema";
  if (!isJsonObject($defs) || !isJsonObject(definitions)) return "invalid_schema";
  return DRAFTS.includes($schema.replace(/#$/, "")) ? undefined : "unsupported_keyword";
}

/** `required` must be a list of names, none given twice. */
function isNameList(value: unknown): value is readonly string[] {
  if (!Array.isArray(value)) return false;
  return value.every((name) => typeof name === "string") && new Set(value).size === value.length;
}

function fieldOf({
  name,
  property,
  isRequired,
}: {
  name: string;
  property: unknown;
  isRequired: boolean;
}): JsonSchemaField {
  const schema = isJsonObject(property) ? property : {};
  return {
    name,
    shape: jsonSchemaShapeOf({ name, schema: property }),
    isRequired,
    words: wordsOf(schema),
    defaultValue: schema.default,
  };
}

function wordsOf({ title, description }: JsonObject): JsonSchemaWords {
  return {
    title: typeof title === "string" ? title : "",
    description: typeof description === "string" ? description : "",
  };
}

/** The first property that is not understood, or that is required and cannot be written. */
function findFieldRefusal(
  fields: readonly JsonSchemaField[],
): InstantEvalJsonSchemaRefusal | undefined {
  for (const { shape, isRequired } of fields) {
    if (shape.kind === "refused" || (shape.kind === "omittable" && isRequired)) return shape.reason;
  }
  return undefined;
}

/** Definitions exist to be referred to, and no reference is read, so any at all is refused. */
function findDefinitionsRefusal({
  $defs = {},
  definitions = {},
}: JsonObject): InstantEvalJsonSchemaRefusal | undefined {
  const isEmpty = [$defs, definitions].every((one) => Object.keys(one as object).length === 0);
  return isEmpty ? undefined : "reference";
}
