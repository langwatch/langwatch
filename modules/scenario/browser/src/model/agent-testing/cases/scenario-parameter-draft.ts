/**
 * The scenario editor's parameters as rows: a name and its default as text. An untyped row reads
 * text that starts with `{` or `[` as a JSON object or list. Every function here is pure.
 * @see specs/features/agent-testing/cases-table.feature
 */

import {
  displayTypedValue,
  displayValue,
  serializeOptionalTypedScalarValue,
  serializeScalarValue,
} from "@langwatch/design-system/json-value-text";
import {
  type JsonParameterField,
  type RunParameterValues,
  runParameterValuesSchema,
  type ScenarioParameterDefinition,
  type ScenarioParameterType,
  type ScenarioParameterValue,
} from "@langwatch/scenario-contract";

/** One parameter as typed: its name and its default as text. */
export type ScenarioParameterRow = { name: string; raw: string };
/** The non-secret parameters, in the order declared. */
export type ScenarioParameterDraft = ScenarioParameterRow[];

/** One thing a save would refuse about the parameters. */
export type ParameterDraftProblem = {
  /** The row it belongs to; absent for one about the parameters as a whole. */
  row?: number;
  /** Where inside an object or list value: `users[0].role`. */
  path?: string;
  message: string;
};

export const INVALID_JSON_MESSAGE = "Not valid JSON";

/** What a stored scenario's parameters read as in the editor; secrets stay on the scenario. */
export function draftFromDefinitions(
  definitions: readonly ScenarioParameterDefinition[],
): ScenarioParameterDraft {
  return definitions
    .filter((definition) => definition.secret !== true)
    .map(({ name, defaultValue, type }) => ({ name, raw: rowText({ value: defaultValue, type }) }));
}

/**
 * The declarations a draft stands for, keeping every secret the case already declares and what
 * else it said about each name: description, type and options.
 */
export function definitionsFromDraft({
  draft,
  existing,
}: {
  draft: ScenarioParameterDraft;
  /** What the case declares today, for the secrets and the descriptions. */
  existing: readonly ScenarioParameterDefinition[];
}): ScenarioParameterDefinition[] {
  const secrets = existing.filter((definition) => definition.secret === true);
  const secretNames = new Set(secrets.map((definition) => definition.name));
  const known = new Map(existing.map((definition) => [definition.name, definition]));
  const declared = namedRows(draft)
    .filter(({ row }) => !secretNames.has(row.name.trim()))
    .map(({ row }) => declarationOf({ row, known: known.get(row.name.trim()) }));
  return [...declared, ...secrets];
}

/**
 * The whole draft as one JSON object, a parameter with no default as `null`; nothing while a
 * row's JSON does not parse.
 */
export function jsonFromDraft({
  draft,
  existing,
}: {
  draft: ScenarioParameterDraft;
  existing: readonly ScenarioParameterDefinition[];
}): string | undefined {
  const known = new Map(existing.map((definition) => [definition.name, definition]));
  const unreadable = namedRows(draft).some(
    ({ row }) => !readRowValue({ raw: row.raw, type: known.get(row.name.trim())?.type }).ok,
  );
  if (unreadable) return undefined;
  const object: Record<string, ScenarioParameterValue | null> = {};
  for (const definition of definitionsFromDraft({ draft, existing })) {
    if (definition.secret === true) continue;
    object[definition.name] = definition.defaultValue ?? null;
  }
  return JSON.stringify(object, null, 2);
}

/** The rows one JSON object stands for, or why it stands for none. */
export function draftFromJson(
  text: string,
): { ok: true; draft: ScenarioParameterDraft } | { ok: false; message: string } {
  const parsed = parseJsonText(text);
  if (!parsed.ok) return { ok: false, message: parsed.message };
  const object = parsed.value;
  if (typeof object !== "object" || object === null || Array.isArray(object)) {
    return { ok: false, message: "The parameters are one JSON object of names and values" };
  }
  const draft: ScenarioParameterDraft = Object.entries(object).map(([name, value]) => ({
    name,
    raw: value === null ? "" : rowText({ value: value as ScenarioParameterValue }),
  }));
  return { ok: true, draft };
}

/** What a save would refuse, per row and path: JSON that does not parse, and the run limits. */
export function draftProblems({
  draft,
  existing,
}: {
  draft: ScenarioParameterDraft;
  /** What the case declares today, for the type each row is read as. */
  existing: readonly ScenarioParameterDefinition[];
}): ParameterDraftProblem[] {
  const { values, rows, problems } = readDraft({ draft, existing });
  if (problems.length > 0) return problems;

  const parsed = runParameterValuesSchema.safeParse(values);
  if (parsed.success) return [];
  return parsed.error.issues.map((issue) => issueProblem({ issue, rows }));
}

/** A run-limit issue on its row, with where inside the value it sits. */
function issueProblem({
  issue,
  rows,
}: {
  issue: { path: readonly PropertyKey[]; message: string };
  rows: ReadonlyMap<string, number>;
}): ParameterDraftProblem {
  const [name, ...rest] = issue.path;
  if (typeof name !== "string") return { message: issue.message };
  const row = rows.get(name);
  return {
    ...(row === undefined ? {} : { row }),
    ...(rest.length > 0 ? { path: pathText(name, rest) } : {}),
    message: issue.message,
  };
}

/**
 * A value as its row shows it: an object or list as one line of JSON. Untyped text that would
 * read back as JSON is quoted, so `{ broken` saved as text reopens as text.
 */
function rowText({
  value,
  type,
}: {
  value: ScenarioParameterValue | undefined;
  type?: ScenarioParameterType;
}): string {
  if (value === undefined) return "";
  if (type) return displayTypedValue({ value, type });
  if (typeof value === "string" && looksLikeJson(value)) return JSON.stringify(value);
  return displayValue(value);
}

/** Text an untyped row reads as a JSON object or list rather than as a scalar. */
function looksLikeJson(text: string): boolean {
  const start = text.trimStart();
  return start.startsWith("{") || start.startsWith("[");
}

type ParsedJson = { ok: true; value: JsonParameterField } | { ok: false; message: string };

/** JSON text, read, or why it does not parse. */
function parseJsonText(text: string): ParsedJson {
  try {
    return { ok: true, value: JSON.parse(text) as JsonParameterField };
  } catch (error) {
    const detail = error instanceof Error ? `: ${error.message}` : "";
    return { ok: false, message: `${INVALID_JSON_MESSAGE}${detail}` };
  }
}

/**
 * A row's value: none for blank text, the declared type's reading of a typed row, and for an
 * untyped one an object or list when it looks like JSON, else a scalar.
 */
function readRowValue({
  raw,
  type,
}: {
  raw: string;
  type: ScenarioParameterType | undefined;
}): { ok: true; value: ScenarioParameterValue | undefined } | { ok: false; message: string } {
  if (type) return { ok: true, value: serializeOptionalTypedScalarValue({ raw, type }) };
  if (raw === "") return { ok: true, value: undefined };
  if (!looksLikeJson(raw)) return { ok: true, value: serializeScalarValue(raw) };
  const parsed = parseJsonText(raw);
  if (!parsed.ok) return { ok: false, message: INVALID_JSON_MESSAGE };
  return { ok: true, value: parsed.value as ScenarioParameterValue };
}

/** The rows a save reads: those with a name, each with its place in the draft. */
function namedRows(draft: ScenarioParameterDraft): { row: ScenarioParameterRow; index: number }[] {
  return draft.map((row, index) => ({ row, index })).filter(({ row }) => row.name.trim() !== "");
}

/** The draft's values by name, the row each name sits on, and what stops them being read. */
function readDraft({
  draft,
  existing,
}: {
  draft: ScenarioParameterDraft;
  existing: readonly ScenarioParameterDefinition[];
}): {
  values: RunParameterValues;
  rows: Map<string, number>;
  problems: ParameterDraftProblem[];
} {
  const known = new Map(existing.map((definition) => [definition.name, definition]));
  const values: RunParameterValues = {};
  const rows = new Map<string, number>();
  const problems: ParameterDraftProblem[] = [];
  for (const { row, index } of namedRows(draft)) {
    const name = row.name.trim();
    if (rows.has(name)) {
      problems.push({ row: index, message: `"${name}" is declared more than once` });
      continue;
    }
    rows.set(name, index);
    const read = readRowValue({ raw: row.raw, type: known.get(name)?.type });
    if (!read.ok) {
      problems.push({ row: index, message: read.message });
    } else if (read.value !== undefined) {
      values[name] = read.value;
    }
  }
  return { values, rows, problems };
}

/** A schema-issue path: `users[0].role`. */
function pathText(name: string, rest: readonly PropertyKey[]): string {
  return rest.reduce<string>(
    (text, key) => (typeof key === "number" ? `${text}[${key}]` : `${text}.${String(key)}`),
    name,
  );
}

/**
 * The stored object or list default when its row still shows it unchanged. A declaration typed
 * as a scalar may hold one; reading its text back by that type would turn it into a string.
 */
function unchangedStoredObject({
  row,
  known,
}: {
  row: ScenarioParameterRow;
  known: ScenarioParameterDefinition | undefined;
}): ScenarioParameterValue | undefined {
  const stored = known?.defaultValue;
  if (typeof stored !== "object" || stored === null) return undefined;
  return row.raw === rowText({ value: stored, type: known?.type }) ? stored : undefined;
}

function readRowDefault({
  row,
  type,
}: {
  row: ScenarioParameterRow;
  type: ScenarioParameterType | undefined;
}): ScenarioParameterValue | undefined {
  const read = readRowValue({ raw: row.raw, type });
  return read.ok ? read.value : undefined;
}

/**
 * One declaration read off a row. A row carries the name and the default alone; what else the
 * case already said about the name, its description, type and options, stays.
 */
function declarationOf({
  row,
  known,
}: {
  row: ScenarioParameterRow;
  known: ScenarioParameterDefinition | undefined;
}): ScenarioParameterDefinition {
  const name = row.name.trim();
  const { description, type, options } = known ?? {};
  const defaultValue = unchangedStoredObject({ row, known }) ?? readRowDefault({ row, type });
  return {
    name,
    ...(description ? { description } : {}),
    ...(type ? { type } : {}),
    ...(options ? { options } : {}),
    ...(defaultValue === undefined ? {} : { defaultValue }),
  };
}
