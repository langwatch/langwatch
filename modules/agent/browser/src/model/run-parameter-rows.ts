/**
 * The run parameters an agent editor shows as rows, and what a save of them sends.
 * @see specs/scenarios/scenario-run-parameters.feature
 */

import {
  agentRunParametersSchema,
  type AgentRunParameterDefinition,
} from "@langwatch/agent-contract";
import {
  INVALID_JSON_DEFAULT_MESSAGE,
  jsonKindOf,
  opensJsonObject,
  parseJsonObjectValue,
} from "@langwatch/design-system/json-value-text";

export const RUN_PARAMETER_TYPES = ["string", "number", "boolean"] as const;
export type RunParameterType = (typeof RUN_PARAMETER_TYPES)[number];
type RunParameterValue = NonNullable<AgentRunParameterDefinition["options"]>[number];
type StoredDefault = NonNullable<AgentRunParameterDefinition["defaultValue"]>;

/** One declaration as the user types it: options are comma-separated, values are text. */
export type RunParameterRow = {
  name: string;
  type: RunParameterType;
  options: string;
  defaultValue: string;
  required: boolean;
  description: string;
  /** The options as stored, kept while `options` is unedited so a comma inside one survives. */
  loadedOptions?: { text: string; type: RunParameterType; values: RunParameterValue[] };
  /** The default is an object or list, edited as JSON text; absent for one value. */
  defaultAsJson?: true;
};

/** The rows, and whether the user edited them: an untouched list is left out of a save. */
export type RunParameterRows = { rows: readonly RunParameterRow[]; touched: boolean };

/** A problem per row index, and one for the list as a whole (the limit). */
export type RunParameterErrors = { rows: readonly (string | undefined)[]; list?: string };

export type RunParametersSave =
  | { ok: true; patch: { runParameters?: AgentRunParameterDefinition[] } }
  | { ok: false; errors: RunParameterErrors };

export const NO_RUN_PARAMETERS: RunParameterRows = { rows: [], touched: false };

export const BLANK_RUN_PARAMETER_ROW: RunParameterRow = {
  name: "",
  type: "string",
  options: "",
  defaultValue: "",
  required: false,
  description: "",
};

const NAME_MISSING = "Enter a parameter name.";

/**
 * The rows a stored list seeds, read per entry so a list the schema now refuses still shows
 * what it holds. The rows start untouched, so saving without an edit keeps the stored list.
 */
export function runParameterRowsFrom({ stored }: { stored: unknown }): RunParameterRows {
  if (!Array.isArray(stored)) return NO_RUN_PARAMETERS;
  return { rows: stored.filter(isRecord).map(rowFromEntry), touched: false };
}

/**
 * The row with its default text replaced. Text that starts to open an object or list turns the
 * default into JSON, so a stored string such as "[draft]" stays one value while it is edited.
 */
export function rowWithDefault({
  row,
  text,
}: {
  row: RunParameterRow;
  text: string;
}): RunParameterRow {
  const opensNow = opensJsonObject(text) && !opensJsonObject(row.defaultValue);
  const asJson = text.trim() !== "" && (row.defaultAsJson === true || opensNow);
  const next: RunParameterRow = { ...row, defaultValue: text };
  if (asJson) next.defaultAsJson = true;
  else delete next.defaultAsJson;
  return next;
}

/** Why the row's JSON default cannot be saved, or nothing when it parses. */
export function jsonDefaultError(row: RunParameterRow): string | undefined {
  const text = row.defaultValue.trim();
  if (!row.defaultAsJson || text === "" || parseJsonObjectValue(text) !== void 0) return void 0;
  return INVALID_JSON_DEFAULT_MESSAGE;
}

/** The type a JSON default implies: object or list, or JSON while its text does not parse. */
export function jsonDefaultKind(row: RunParameterRow): string {
  return jsonKindOf(parseJsonObjectValue(row.defaultValue.trim())) ?? "JSON";
}

/** The rows after a user edit. */
export function editedRunParameterRows({
  rows,
}: {
  rows: readonly RunParameterRow[];
}): RunParameterRows {
  return { rows, touched: true };
}

/** A row switched to another type: values the new type cannot hold are cleared. */
export function rowWithType({
  row,
  type,
}: {
  row: RunParameterRow;
  type: RunParameterType;
}): RunParameterRow {
  if (type !== "boolean") return { ...row, type };
  const keepsDefault = row.defaultValue === "true" || row.defaultValue === "false";
  const text = keepsDefault ? row.defaultValue : "";
  return rowWithDefault({ row: { ...row, type, options: "" }, text });
}

/** What a save sends: nothing while untouched, else the checked list or the rows' problems. */
export function runParametersToSave({ state }: { state: RunParameterRows }): RunParametersSave {
  if (!state.touched) return { ok: true, patch: {} };

  const rowErrors: (string | undefined)[] = state.rows.map(ownRowError);
  const definitions = state.rows.map(definitionFromRow);
  const parsed = agentRunParametersSchema.safeParse(definitions);
  let list: string | undefined;
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const index = issue.path[0];
      if (typeof index === "number") rowErrors[index] ??= issue.message;
      else list ??= issue.message;
    }
  }
  if (parsed.success && rowErrors.every((error) => error === void 0)) {
    return { ok: true, patch: { runParameters: parsed.data } };
  }
  return { ok: false, errors: { rows: rowErrors, ...(list ? { list } : {}) } };
}

function rowFromEntry(entry: Record<string, unknown>): RunParameterRow {
  const options = Array.isArray(entry.options) ? entry.options.filter(isRunParameterValue) : [];
  const type = typeOf({ declared: entry.type, values: [entry.defaultValue, ...options] });
  const text = options.map(textOf).join(", ");
  const isJson = typeof entry.defaultValue === "object" && entry.defaultValue !== null;
  return {
    name: typeof entry.name === "string" ? entry.name : "",
    type,
    options: text,
    loadedOptions: { text, type, values: options },
    ...(isJson ? { defaultAsJson: true as const } : {}),
    defaultValue: isJson ? JSON.stringify(entry.defaultValue) : textOf(entry.defaultValue),
    required: entry.required === true,
    description: typeof entry.description === "string" ? entry.description : "",
  };
}

function isRunParameterValue(value: unknown): value is RunParameterValue {
  return ["string", "number", "boolean"].includes(typeof value);
}

/** A declaration with no type reads as its values' type, so a number default stays a number. */
function typeOf({ declared, values }: { declared: unknown; values: unknown[] }): RunParameterType {
  const known = RUN_PARAMETER_TYPES.find((type) => type === declared);
  if (known) return known;
  if (values.some((value) => typeof value === "number")) return "number";
  if (values.some((value) => typeof value === "boolean")) return "boolean";
  return "string";
}

function definitionFromRow(row: RunParameterRow): AgentRunParameterDefinition {
  const description = row.description.trim();
  const options = optionsFromRow(row);
  const defaultValue = defaultFromRow(row);

  return {
    name: row.name.trim(),
    // A JSON default declares an untyped parameter, which takes any JSON, as a connected one does.
    ...(row.defaultAsJson ? {} : { type: row.type }),
    ...(description ? { description } : {}),
    ...(options.length > 0 ? { options } : {}),
    ...(defaultValue === void 0 ? {} : { defaultValue }),
    ...(row.required ? { required: true } : {}),
  };
}

/** The default read as JSON or as the row's type; unparseable JSON stays text for its error. */
function defaultFromRow(row: RunParameterRow): StoredDefault | undefined {
  const text = row.defaultValue.trim();
  if (text === "") return void 0;
  if (row.defaultAsJson) return parseJsonObjectValue(text) ?? text;
  return valueOf({ text, type: row.type });
}

function optionsFromRow(row: RunParameterRow): RunParameterValue[] {
  if (row.type === "boolean" || row.defaultAsJson) return [];
  const loaded = row.loadedOptions;
  if (loaded && loaded.text === row.options && loaded.type === row.type) return loaded.values;
  return row.options
    .split(",")
    .map((option) => option.trim())
    .filter((option) => option !== "")
    .map((option) => valueOf({ text: option, type: row.type }));
}

/** Text a type cannot read stays text; `ownRowError` names it. */
function valueOf({ text, type }: { text: string; type: RunParameterType }) {
  if (type === "number") {
    const number = Number(text.trim());
    return Number.isFinite(number) ? number : text;
  }
  if (type === "boolean") {
    if (text === "true") return true;
    if (text === "false") return false;
  }
  return text;
}

function ownRowError(row: RunParameterRow): string | undefined {
  if (row.name.trim() === "") return NAME_MISSING;
  const jsonError = jsonDefaultError(row);
  if (jsonError !== void 0) return jsonError;
  if (row.type === "number" && !row.defaultAsJson) {
    const values = [...row.options.split(","), row.defaultValue].map((value) => value.trim());
    const notNumber = values.find((value) => value !== "" && !Number.isFinite(Number(value)));
    if (notNumber !== void 0) return `"${notNumber}" is not a number.`;
  }
  return void 0;
}

/** A stored scalar as the row's text; anything else reads as empty. */
function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
