/**
 * What one property of a caller's schema is. An allow list: a property made only of keywords
 * read here in full can be written or left out; any other is refused, even when it is optional,
 * so no invalid schema and no unread word gets past it. Never recurses and never throws.
 * @see modules/instant-eval-judge/specs/json-schema-passthrough.feature
 */

import type { InstantEvalJsonSchemaRefusal } from "./instant-eval-json-schema-refusal.ts";
import { INSTANT_EVAL_CLASSIFIER_LIMITS } from "./instant-eval-judge.api.ts";

export type JsonObject = Readonly<Record<string, unknown>>;
type Scalar = string | number | boolean;

/**
 * `omittable` is understood but cannot be written: `reason` applies when it is required.
 * `refused` is not understood, or not valid, so nothing is filled whether required or not.
 */
export type JsonSchemaShape =
  | Readonly<{ kind: "boolean" }>
  | Readonly<{ kind: "choices"; options: readonly string[] }>
  | Readonly<{ kind: "constant"; value: Scalar }>
  | Readonly<{ kind: "number"; minimum: unknown; maximum: unknown }>
  | Readonly<{ kind: "omittable"; reason: InstantEvalJsonSchemaRefusal }>
  | Readonly<{ kind: "refused"; reason: InstantEvalJsonSchemaRefusal }>;

/** The words every property may carry. The question takes up the first two. */
const ANNOTATIONS = ["title", "description", "default"];
const REFERENCE_KEYWORDS = ["$ref", "$dynamicRef", "$recursiveRef"];
const UNION_KEYWORDS = ["anyOf", "oneOf", "allOf", "not", "if", "then", "else"];
const NESTED_KEYWORDS = ["properties", "items", "additionalProperties"];
const SCALAR_TYPES = ["string", "number", "integer", "boolean", "null"];
const TYPE_NAMES = [...SCALAR_TYPES, "object", "array"];
const UNSAFE_NAME = "__proto__";

const refused = (reason: InstantEvalJsonSchemaRefusal): JsonSchemaShape => ({
  kind: "refused",
  reason,
});

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The shape of one property's schema, its faults first. */
export function jsonSchemaShapeOf({
  name,
  schema,
}: {
  name: string;
  schema: unknown;
}): JsonSchemaShape {
  if (name === UNSAFE_NAME) return refused("unsafe_name");
  if (schema === true) return { kind: "omittable", reason: "free_text" };
  if (schema === false) return { kind: "omittable", reason: "unsupported_keyword" };
  if (!isJsonObject(schema) || hasInvalidText(schema)) return refused("invalid_schema");
  const types = readTypes(schema.type);
  if (types === "invalid" || hasInvalidValues({ schema, types })) return refused("invalid_schema");
  const keys = Object.keys(schema);
  if (keys.some((key) => REFERENCE_KEYWORDS.includes(key))) return refused("reference");
  if (keys.some((key) => UNION_KEYWORDS.includes(key))) return shapeOfUnion(schema);
  if (isNullable({ schema, types })) return plainTypes({ schema, types, reason: "nullable" });
  if (types.length > 1) return plainTypes({ schema, types, reason: "union" });
  if (keys.includes("const") || keys.includes("enum")) return shapeOfValues(schema);
  return shapeOfType({ schema, type: types[0] });
}

/** A title or description that is not a string is not a valid schema. */
export function hasInvalidText(schema: JsonObject): boolean {
  return [schema.title, schema.description].some(
    (text) => text !== undefined && typeof text !== "string",
  );
}

/** The declared types, an empty list when none are declared, or "invalid". */
function readTypes(type: unknown): readonly string[] | "invalid" {
  if (type === undefined) return [];
  const list: unknown[] = Array.isArray(type) ? type : [type];
  const names = list.filter((one): one is string => TYPE_NAMES.includes(one as string));
  const isValid = names.length > 0 && new Set(names).size === list.length;
  return isValid ? names : "invalid";
}

/** An enum, a constant or a bound that breaks the schema's own rules, or cannot be written. */
function hasInvalidValues({
  schema,
  types,
}: {
  schema: JsonObject;
  types: readonly string[];
}): boolean {
  const { enum: list, const: constant, minimum, maximum } = schema;
  const isBound = (bound: unknown) => bound === undefined || Number.isFinite(bound);
  if (!isBound(minimum) || !isBound(maximum)) return true;
  if (isOfNoType({ value: constant, types })) return true;
  if (list === undefined) return false;
  if (!Array.isArray(list) || list.length === 0) return true;
  const scalars = list.filter(isScalar);
  if (new Set(scalars).size !== scalars.length || list.some(isInfinite)) return true;
  return list.length === 1 && isOfNoType({ value: list[0], types });
}

function isScalar(value: unknown): value is Scalar {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

/** JSON text such as 1e400 parses to Infinity, which JSON.stringify would write as null. */
const isInfinite = (value: unknown): boolean =>
  typeof value === "number" && !Number.isFinite(value);

/** A single legal value that its own declared type forbids. */
function isOfNoType({ value, types }: { value: unknown; types: readonly string[] }): boolean {
  if (isInfinite(value)) return true;
  if (!isScalar(value) || types.length === 0) return false;
  return !types.some((type) =>
    type === "integer" ? Number.isInteger(value) : typeof value === type,
  );
}

function isNullable({ schema, types }: { schema: JsonObject; types: readonly string[] }): boolean {
  const { const: constant, enum: list, nullable } = schema;
  if (types.includes("null") || nullable === true || constant === null) return true;
  return Array.isArray(list) && list.includes(null);
}

/** Whether a schema holds only `allowed` keywords and the words any property may carry. */
function hasOnly({ schema, allowed }: { schema: JsonObject; allowed: readonly string[] }) {
  return Object.keys(schema).every((key) => allowed.includes(key) || ANNOTATIONS.includes(key));
}

/** A field that cannot be written: left out when it is plain, refused when anything is unread. */
function omittable({
  isPlain,
  reason,
}: {
  isPlain: boolean;
  reason: InstantEvalJsonSchemaRefusal;
}): JsonSchemaShape {
  return { kind: isPlain ? "omittable" : "refused", reason };
}

function plainTypes({
  schema,
  types,
  reason,
}: {
  schema: JsonObject;
  types: readonly string[];
  reason: InstantEvalJsonSchemaRefusal;
}): JsonSchemaShape {
  const isScalars = types.length > 0 && types.every((type) => SCALAR_TYPES.includes(type));
  return omittable({ isPlain: isScalars && hasOnly({ schema, allowed: ["type"] }), reason });
}

/** `anyOf` a scalar or null, as generators write an optional field; any other union is unread. */
function shapeOfUnion(schema: JsonObject): JsonSchemaShape {
  const { anyOf } = schema;
  const isPlain =
    hasOnly({ schema, allowed: ["anyOf"] }) &&
    Array.isArray(anyOf) &&
    anyOf.length === 2 &&
    anyOf.every(isBareScalarType) &&
    anyOf.some((one: JsonObject) => one.type === "null");
  return omittable({ isPlain, reason: "union" });
}

const isBareScalarType = (schema: unknown): boolean =>
  isJsonObject(schema) &&
  Object.keys(schema).length === 1 &&
  SCALAR_TYPES.includes(schema.type as string);

function shapeOfType({
  schema,
  type,
}: {
  schema: JsonObject;
  type: string | undefined;
}): JsonSchemaShape {
  const isBare = hasOnly({ schema, allowed: ["type"] });
  if (type === undefined) return shapeOfUntyped({ schema, isBare });
  if (type === "string") return omittable({ isPlain: isBare, reason: "free_text" });
  if (type === "object") return omittable({ isPlain: isBare, reason: "nested_value" });
  if (type === "boolean") return isBare ? { kind: "boolean" } : refused("unsupported_keyword");
  if (type === "array") {
    const isPlain =
      isBare || (hasOnly({ schema, allowed: ["type", "items"] }) && isBareScalarType(schema.items));
    return omittable({ isPlain, reason: "nested_value" });
  }
  const isBounded = hasOnly({ schema, allowed: ["type", "minimum", "maximum"] });
  return isBounded && type === "number"
    ? { kind: "number", minimum: schema.minimum, maximum: schema.maximum }
    : omittable({ isPlain: isBounded, reason: "number_meaning_unknown" });
}

/** No type, enum or const: anything at all, unless it hints at a shape or a rule. */
function shapeOfUntyped({
  schema,
  isBare,
}: {
  schema: JsonObject;
  isBare: boolean;
}): JsonSchemaShape {
  if (isBare) return { kind: "omittable", reason: "free_text" };
  const isNested = Object.keys(schema).some((key) => NESTED_KEYWORDS.includes(key));
  return refused(isNested ? "nested_value" : "unsupported_keyword");
}

/** A constant, a one-value enum, which is a constant too, or a list of choices. */
function shapeOfValues(schema: JsonObject): JsonSchemaShape {
  const isConstant = Object.hasOwn(schema, "const");
  if (isConstant && Object.hasOwn(schema, "enum")) return refused("unsupported_keyword");
  const values: unknown[] = isConstant ? [schema.const] : (schema.enum as unknown[]);
  if (!values.every(isScalar)) return refused("nested_value");
  const [value] = values;
  const isSingle = values.length === 1 && value !== undefined;
  const shape = isSingle ? shapeOfConstant(value) : shapeOfChoices({ values, type: schema.type });
  const isKnown = hasOnly({ schema, allowed: ["type", "const", "enum"] });
  return shape.kind === "refused" || isKnown ? shape : refused("unsupported_keyword");
}

/** JSON.parse has already rounded an integer past 2^53, so writing it back would change it. */
function shapeOfConstant(value: Scalar): JsonSchemaShape {
  const isRounded = Number.isInteger(value) && !Number.isSafeInteger(value);
  return isRounded ? refused("unsupported_keyword") : { kind: "constant", value };
}

function shapeOfChoices({
  values,
  type,
}: {
  values: readonly Scalar[];
  type: unknown;
}): JsonSchemaShape {
  const options = values.filter((value) => typeof value === "string");
  if (options.includes(UNSAFE_NAME)) return refused("unsafe_name");
  const heard = new Set(options.map((option) => option.trim().toLowerCase()));
  const isUsable =
    heard.size === options.length &&
    (type === undefined || type === "string") &&
    options.length === values.length &&
    options.length <= INSTANT_EVAL_CLASSIFIER_LIMITS.maxCategoryOptions &&
    options.every((option) => option.trim() !== "");
  return isUsable ? { kind: "choices", options } : refused("unusable_choices");
}
