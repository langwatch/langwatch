/**
 * The fixture types a connector editor shows as rows, and what a save of them sends.
 * @see modules/agent/specs/scenario-connector-agent.feature
 */

import { connectorFixtureTypesSchema } from "@langwatch/agent-contract";

/** One fixture type as the user types it: the schema is JSON text. */
export type FixtureTypeRow = {
  name: string;
  list: boolean;
  description: string;
  schemaText: string;
};

/**
 * The rows, whether the user edited them, and the list as stored: an untouched list saves the
 * stored one back as it was, since the server keeps only run parameters a save leaves out.
 */
export type FixtureTypeRows = {
  rows: readonly FixtureTypeRow[];
  touched: boolean;
  stored?: unknown;
};

/** A problem per row index, and one for the list as a whole (the count and size caps). */
export type FixtureTypeErrors = { rows: readonly (string | undefined)[]; list?: string };

export type FixtureTypesSave =
  | { ok: true; patch: { fixtureTypes?: unknown } }
  | { ok: false; errors: FixtureTypeErrors };

export const NO_FIXTURE_TYPES: FixtureTypeRows = { rows: [], touched: false };

export const BLANK_FIXTURE_TYPE_ROW: FixtureTypeRow = {
  name: "",
  list: false,
  description: "",
  schemaText: '{"type":"object","properties":{},"required":[]}',
};

const NAME_MISSING = "Enter a fixture type name.";
const SCHEMA_NOT_JSON = "The schema is not valid JSON.";

/** The rows a stored list seeds, read per entry; they start untouched, keeping the stored list. */
export function fixtureTypeRowsFrom({ stored }: { stored: unknown }): FixtureTypeRows {
  if (stored === void 0) return NO_FIXTURE_TYPES;
  const entries = Array.isArray(stored) ? stored.filter(isRecord) : [];
  return { rows: entries.map(rowFromEntry), touched: false, stored };
}

/** The rows after a user edit. */
export function editedFixtureTypeRows({
  rows,
}: {
  rows: readonly FixtureTypeRow[];
}): FixtureTypeRows {
  return { rows, touched: true };
}

/**
 * What a save sends: the stored list while untouched, else the checked rows or their problems.
 * Run parameter names come from the rows, since an untouched run parameter list is not saved.
 */
export function fixtureTypesToSave({
  state,
  runParameterNames,
}: {
  state: FixtureTypeRows;
  runParameterNames: ReadonlySet<string>;
}): FixtureTypesSave {
  if (!state.touched) {
    return { ok: true, patch: state.stored === void 0 ? {} : { fixtureTypes: state.stored } };
  }

  const read = state.rows.map((row) => readRow({ row, runParameterNames }));
  const rowErrors: (string | undefined)[] = read.map((row) => row.error);
  const parsed = connectorFixtureTypesSchema.safeParse(read.map((row) => row.definition));
  let list: string | undefined;
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const [index] = issue.path;
      if (typeof index === "number") rowErrors[index] ??= rowIssueMessage(issue);
      else list ??= issue.message;
    }
  }
  if (parsed.success && rowErrors.every((error) => error === void 0)) {
    return { ok: true, patch: { fixtureTypes: parsed.data } };
  }
  return { ok: false, errors: { rows: rowErrors, ...(list ? { list } : {}) } };
}

/** A row's problem from a schema issue, naming where in its schema the issue sits. */
export function rowIssueMessage({
  path,
  message,
}: {
  path: readonly PropertyKey[];
  message: string;
}): string {
  const [, field, ...within] = path;
  if (field !== "schema" || within.length === 0) return message;
  return `At ${within.map(String).join(".")}: ${message}`;
}

function readRow({
  row,
  runParameterNames,
}: {
  row: FixtureTypeRow;
  runParameterNames: ReadonlySet<string>;
}): { definition: unknown; error: string | undefined } {
  const name = row.name.trim();
  const description = row.description.trim();
  let schema: unknown;
  let schemaError: string | undefined;
  try {
    schema = JSON.parse(row.schemaText);
  } catch {
    schemaError = SCHEMA_NOT_JSON;
  }
  return {
    definition: { name, list: row.list, ...(description ? { description } : {}), schema },
    error: nameError({ name, runParameterNames }) ?? schemaError,
  };
}

function nameError({
  name,
  runParameterNames,
}: {
  name: string;
  runParameterNames: ReadonlySet<string>;
}): string | undefined {
  if (name === "") return NAME_MISSING;
  if (runParameterNames.has(name)) {
    return `"${name}" is declared as both a run parameter and a fixture type`;
  }
  return void 0;
}

function rowFromEntry(entry: Record<string, unknown>): FixtureTypeRow {
  return {
    name: typeof entry.name === "string" ? entry.name : "",
    list: entry.list === true,
    description: typeof entry.description === "string" ? entry.description : "",
    schemaText: entry.schema === void 0 ? "" : JSON.stringify(entry.schema, null, 2),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
