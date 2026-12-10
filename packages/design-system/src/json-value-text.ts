/** Parse editable text as JSON, preserving invalid JSON as ordinary text. */
export function serializeValue(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/** Parse only JSON scalar values; objects, arrays and null remain text. */
export function serializeScalarValue(raw: string): string | number | boolean {
  const parsed = serializeValue(raw);
  const isScalar =
    typeof parsed === "string" || typeof parsed === "number" || typeof parsed === "boolean";

  return isScalar ? parsed : raw;
}

/** Quote strings that would otherwise be parsed back as another JSON type. */
export function displayValue(value: unknown): string {
  if (typeof value !== "string") {
    return JSON.stringify(value) ?? "";
  }

  try {
    JSON.parse(value);
    return JSON.stringify(value);
  } catch {
    return value;
  }
}

/** An empty optional scalar input represents an absent value. */
export function serializeOptionalScalarValue(raw: string): string | number | boolean | undefined {
  return raw === "" ? void 0 : serializeScalarValue(raw);
}

export function displayOptionalValue(value: unknown): string {
  return value === void 0 ? "" : displayValue(value);
}

/** Types caller can declare for editable scalars; structural to avoid coupling with features. */
export type TypedScalarValueType = "string" | "number" | "boolean";

/** Parse input as declared type: strings, numbers, booleans. Invalid text stays text. */
export function serializeTypedScalarValue({
  raw,
  type,
}: {
  raw: string;
  type?: TypedScalarValueType;
}): string | number | boolean {
  if (type === "string") return asDeclaredString(raw);
  if (type === "number") return asDeclaredNumber(raw);
  if (type === "boolean") return asDeclaredBoolean(raw);
  return serializeScalarValue(raw);
}

/** The text of a string parameter; a quoted one loses its quotes here. */
function asDeclaredString(raw: string): string {
  const parsed = serializeValue(raw);
  return typeof parsed === "string" ? parsed : raw;
}

/** The number a number parameter holds; the text itself when it is not one. */
function asDeclaredNumber(raw: string): string | number {
  const asNumber = Number(raw);
  return raw.trim() !== "" && Number.isFinite(asNumber) ? asNumber : raw;
}

/** The boolean a boolean parameter holds; the text itself when it is not one. */
function asDeclaredBoolean(raw: string): string | boolean {
  if (raw === "true") return true;
  if (raw === "false") return false;
  return raw;
}

/** {@link serializeTypedScalarValue} for an optional input: empty is absent. */
export function serializeOptionalTypedScalarValue({
  raw,
  type,
}: {
  raw: string;
  type?: TypedScalarValueType;
}): string | number | boolean | undefined {
  return raw === "" ? void 0 : serializeTypedScalarValue({ raw, type });
}

/**
 * Renders an optional stored value as editable text, given its type. A string
 * shows bare, "007" not "\"007\"" — already text, nothing to quote. Other
 * cases read as {@link displayOptionalValue}.
 */
export function displayTypedValue({
  value,
  type,
}: {
  value: unknown;
  type?: TypedScalarValueType;
}): string {
  if (type === "string" && typeof value === "string") return value;
  return displayOptionalValue(value);
}

/** What an object or list default field says when its text does not parse to one. */
export const INVALID_JSON_DEFAULT_MESSAGE = "Enter the default as a JSON object or list.";

/** A JSON value inside an object or list. */
export type JsonField =
  | string
  | number
  | boolean
  | null
  | JsonFieldList
  | { [key: string]: JsonField };
/** An interface, not `JsonField[]`, so deep form types do not recurse on it without end. */
export interface JsonFieldList extends Array<JsonField> {}
/** A JSON object or list, as a run parameter value may hold. */
export type JsonObjectValue = { [key: string]: JsonField } | JsonFieldList;

/** Whether text opens a JSON object or list, so it is edited as JSON rather than one value. */
export function opensJsonObject(text: string): boolean {
  return /^\s*[{[]/.test(text);
}

/** Text parsed as a JSON object or list; anything else, or invalid JSON, is undefined. */
export function parseJsonObjectValue(text: string): JsonObjectValue | undefined {
  try {
    // JSON.parse yields JSON by construction; the annotation names that shape.
    const parsed: JsonField = JSON.parse(text);
    return typeof parsed === "object" && parsed !== null ? parsed : void 0;
  } catch {
    return void 0;
  }
}

/** What kind of JSON value a default is, to name a parameter's type: object, list or neither. */
export function jsonKindOf(value: unknown): "object" | "list" | undefined {
  if (Array.isArray(value)) return "list";
  return typeof value === "object" && value !== null ? "object" : void 0;
}
