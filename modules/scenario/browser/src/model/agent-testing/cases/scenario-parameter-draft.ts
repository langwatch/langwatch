/**
 * The scenario editor's parameters as rows: a scalar per name, or a fixture per entity type
 * (decision 2026-12-02, scenario params as fixtures). Every function here is pure.
 * @see specs/features/agent-testing/cases-table.feature
 */

import type { FixtureJsonValue } from "@langwatch/agent-contract";
import {
  displayTypedValue,
  displayValue,
  serializeOptionalScalarValue,
  serializeOptionalTypedScalarValue,
  serializeScalarValue,
} from "@langwatch/design-system/json-value-text";
import {
  findUnresolvableFixtureReference,
  isFixtureValue,
  type RunParameterValues,
  runParameterValuesSchema,
  type ScenarioParameterDefinition,
  type ScenarioParameterValue,
} from "@langwatch/scenario-contract";

/** A scalar parameter as typed: its name and its default as text. */
export type ScalarParameterRow = { kind: "scalar"; name: string; raw: string };
/** A fixture parameter: the entity type it fills, and its entity or entities as JSON text. */
export type FixtureParameterRow = { kind: "fixture"; name: string; json: string };
export type ScenarioParameterRow = ScalarParameterRow | FixtureParameterRow;
/** The non-secret parameters, in the order setup creates the fixtures in. */
export type ScenarioParameterDraft = ScenarioParameterRow[];

/** One thing a save would refuse about the parameters. */
export type ParameterDraftProblem = {
  /** The row it belongs to; absent for one about the parameters as a whole. */
  row?: number;
  /** Where inside a fixture, read like a `$ref`: `users[0].role`. */
  path?: string;
  message: string;
};

const NOT_A_FIXTURE = "A fixture is one object or a list of objects";

/** What a stored scenario's parameters read as in the editor; secrets stay on the scenario. */
export function draftFromDefinitions(
  definitions: readonly ScenarioParameterDefinition[],
): ScenarioParameterDraft {
  return definitions
    .filter((definition) => definition.secret !== true)
    .map(({ name, defaultValue, type }): ScenarioParameterRow => {
      if (defaultValue !== undefined && isFixtureValue(defaultValue)) {
        return { kind: "fixture", name, json: fixtureJson(defaultValue) };
      }
      return { kind: "scalar", name, raw: displayTypedValue({ value: defaultValue, type }) };
    });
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
 * fixture's JSON does not parse.
 */
export function jsonFromDraft({
  draft,
  existing,
}: {
  draft: ScenarioParameterDraft;
  existing: readonly ScenarioParameterDefinition[];
}): string | undefined {
  const unreadable = namedRows(draft).some(
    ({ row }) => row.kind === "fixture" && !parseFixtureJson(row.json).ok,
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
  const parsed = parseFixtureJson(text);
  if (!parsed.ok) return { ok: false, message: parsed.message };
  if (!isJsonObject(parsed.value)) {
    return { ok: false, message: "The parameters are one JSON object of names and values" };
  }
  const draft: ScenarioParameterDraft = [];
  for (const [name, value] of Object.entries(parsed.value)) {
    if (value === null) {
      draft.push({ kind: "scalar", name, raw: "" });
    } else if (typeof value === "object") {
      draft.push({ kind: "fixture", name, json: fixtureJson(value) });
    } else {
      draft.push({ kind: "scalar", name, raw: displayValue(value) });
    }
  }
  return { ok: true, draft };
}

/**
 * What a save would refuse, per row and path: JSON that does not parse, the run limits (depth,
 * keys, size) and a `$ref` to no earlier entity.
 */
export function draftProblems(draft: ScenarioParameterDraft): ParameterDraftProblem[] {
  const { values, rows, problems } = readDraft(draft);
  if (problems.length > 0) return problems;

  const parsed = runParameterValuesSchema.safeParse(values);
  if (!parsed.success) return parsed.error.issues.map((issue) => issueProblem({ issue, rows }));

  return referenceProblems({ values, rows });
}

/** A run-limit issue on its row, its path read like a `$ref`. */
function issueProblem({
  issue,
  rows,
}: {
  issue: { path: readonly PropertyKey[]; message: string };
  rows: ReadonlyMap<string, number>;
}): ParameterDraftProblem {
  const [name, ...rest] = issue.path;
  if (typeof name !== "string") return { message: issue.message };
  return {
    ...rowField(rows.get(name)),
    ...(rest.length > 0 ? { path: pathText(name, rest) } : {}),
    message: issue.message,
  };
}

/** The first `$ref` that points at no earlier entity, on its row. */
function referenceProblems({
  values,
  rows,
}: {
  values: RunParameterValues;
  rows: ReadonlyMap<string, number>;
}): ParameterDraftProblem[] {
  const unresolvable = findUnresolvableFixtureReference(values);
  if (!unresolvable) return [];
  return [
    {
      ...rowField(rows.get(unresolvable.name)),
      message:
        `The $ref ${unresolvable.ref} does not point at an entity before it. ` +
        "Link only to an earlier fixture, or an earlier item of the same list.",
    },
  ];
}

/** A fixture value as the editor shows it. */
function fixtureJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

export type ParsedJson = { ok: true; value: FixtureJsonValue } | { ok: false; message: string };

/** A fixture's JSON text, read, or why it does not parse. */
export function parseFixtureJson(text: string): ParsedJson {
  try {
    return { ok: true, value: JSON.parse(text) as FixtureJsonValue };
  } catch (error) {
    const detail = error instanceof Error ? `: ${error.message}` : "";
    return { ok: false, message: `Not valid JSON${detail}` };
  }
}

function isJsonObject(value: unknown): value is Record<string, FixtureJsonValue> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One object, or a list of objects: the only shapes a fixture takes. */
function isFixtureShape(value: unknown): boolean {
  if (Array.isArray(value)) return value.every(isJsonObject);
  return isJsonObject(value);
}

/** The rows a save reads: those with a name, each with its place in the draft. */
function namedRows(draft: ScenarioParameterDraft): { row: ScenarioParameterRow; index: number }[] {
  return draft.map((row, index) => ({ row, index })).filter(({ row }) => row.name.trim() !== "");
}

/** The draft's values by name, the row each name sits on, and what stops them being read. */
function readDraft(draft: ScenarioParameterDraft): {
  values: RunParameterValues;
  rows: Map<string, number>;
  problems: ParameterDraftProblem[];
} {
  const values: RunParameterValues = {};
  const rows = new Map<string, number>();
  const problems: ParameterDraftProblem[] = [];
  for (const [index, row] of draft.entries()) {
    const name = row.name.trim();
    if (name === "") {
      if (row.kind === "fixture") problems.push({ row: index, message: "Name the fixture" });
      continue;
    }
    if (rows.has(name)) {
      problems.push({ row: index, message: `"${name}" is declared more than once` });
      continue;
    }
    rows.set(name, index);
    const read = readRowValue(row);
    if (!read.ok) {
      problems.push({ row: index, message: read.message });
    } else if (read.value !== undefined) {
      values[name] = read.value;
    }
  }
  return { values, rows, problems };
}

/** A named row's value, none for a blank scalar, or why its fixture cannot be read. */
function readRowValue(
  row: ScenarioParameterRow,
): { ok: true; value: ScenarioParameterValue | undefined } | { ok: false; message: string } {
  if (row.kind === "scalar") {
    return { ok: true, value: row.raw === "" ? undefined : serializeScalarValue(row.raw) };
  }
  const parsed = parseFixtureJson(row.json);
  if (!parsed.ok) return parsed;
  if (!isFixtureShape(parsed.value)) return { ok: false, message: NOT_A_FIXTURE };
  return { ok: true, value: parsed.value as ScenarioParameterValue };
}

function rowField(row: number | undefined): { row?: number } {
  return row === undefined ? {} : { row };
}

/** A schema-issue path read like a `$ref`: `users[0].role`. */
function pathText(name: string, rest: readonly PropertyKey[]): string {
  return rest.reduce<string>(
    (text, key) => (typeof key === "number" ? `${text}[${key}]` : `${text}.${String(key)}`),
    name,
  );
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
  if (row.kind === "fixture") {
    const parsed = parseFixtureJson(row.json);
    const fixture = parsed.ok && isFixtureShape(parsed.value) ? parsed.value : undefined;
    return {
      name,
      ...(description ? { description } : {}),
      ...(fixture === undefined ? {} : { defaultValue: fixture as ScenarioParameterValue }),
    };
  }
  const defaultValue = type
    ? serializeOptionalTypedScalarValue({ raw: row.raw, type })
    : serializeOptionalScalarValue(row.raw);
  return {
    name,
    ...(description ? { description } : {}),
    ...(type ? { type } : {}),
    ...(options ? { options } : {}),
    ...(defaultValue === undefined ? {} : { defaultValue }),
  };
}
