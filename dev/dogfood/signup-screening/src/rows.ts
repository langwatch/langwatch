/**
 * The rows the eval scores: `rows/*.jsonl` (synthetic) and the private dataset in our own project
 * (real), one shape and one set of columns for both. Errors name the place and the field, never
 * a value, so a private row's values never reach a log.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Where the account is being written, as production names it. */
export const SIGN_UP_DOORS = ["social", "passkey", "email", "existing", "company"] as const;
export type SignUpDoor = (typeof SIGN_UP_DOORS)[number];

export const EXPECTATIONS = ["refuse", "allow"] as const;
export type Expectation = (typeof EXPECTATIONS)[number];

/** The dataset's columns. Not `id`: the dataset API takes an entry's `id` as the record's own. */
export const ROW_COLUMNS = [
  "rowId",
  "expect",
  "source",
  "door",
  "email",
  "name",
  "companyName",
] as const;
export type RowColumn = (typeof ROW_COLUMNS)[number];

export type SignUpRow = Readonly<{
  rowId: string;
  expect: Expectation;
  /** Where the row came from, such as "synthetic: numbered company series". */
  source: string;
  door: SignUpDoor;
  email: string;
  name: string | null;
  companyName: string | null;
}>;

export type DatasetEntry = Record<RowColumn, string | null>;

const ROW_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

function fail({ where, message }: { where: string; message: string }): never {
  throw new Error(`${where}: ${message}`);
}

function requiredText({
  json,
  key,
  where,
}: {
  json: Record<string, unknown>;
  key: RowColumn;
  where: string;
}): string {
  const value = json[key];
  if (typeof value !== "string" || value.trim() === "") {
    fail({ where, message: `"${key}" must be a non-empty string` });
  }
  return value.trim();
}

/** An optional field: absent, null and "" all read as null, as a blank dataset cell does. */
function optionalText({
  json,
  key,
  where,
}: {
  json: Record<string, unknown>;
  key: RowColumn;
  where: string;
}): string | null {
  const value = json[key] ?? null;
  if (value === null) return null;
  if (typeof value !== "string") fail({ where, message: `"${key}" must be a string or absent` });
  return value.trim() === "" ? null : value;
}

function oneOf<T extends string>({
  value,
  allowed,
  key,
  where,
}: {
  value: string;
  allowed: readonly T[];
  key: RowColumn;
  where: string;
}): T {
  if (!(allowed as readonly string[]).includes(value)) {
    fail({ where, message: `"${key}" must be one of ${allowed.join(", ")}` });
  }
  return value as T;
}

/** One row. Files refuse unknown keys (a typo); a dataset may carry columns of its own. */
export function parseRow({
  value,
  where,
  allowExtraColumns = false,
}: {
  value: unknown;
  where: string;
  allowExtraColumns?: boolean;
}): SignUpRow {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    fail({ where, message: "must be a JSON object" });
  }
  const json = value as Record<string, unknown>;
  if (!allowExtraColumns) {
    const unknown = Object.keys(json).filter(
      (key) => !(ROW_COLUMNS as readonly string[]).includes(key),
    );
    if (unknown.length > 0) fail({ where, message: `unknown keys ${unknown.join(", ")}` });
  }
  const rowId = requiredText({ json, key: "rowId", where });
  if (!ROW_ID.test(rowId)) {
    fail({ where, message: `"rowId" must be letters, digits, ".", "_", ":" or "-", at most 128` });
  }
  const email = requiredText({ json, key: "email", where });
  if (!email.includes("@")) fail({ where, message: `"email" must hold an "@"` });
  return {
    rowId,
    expect: oneOf({
      value: requiredText({ json, key: "expect", where }),
      allowed: EXPECTATIONS,
      key: "expect",
      where,
    }),
    source: requiredText({ json, key: "source", where }),
    door: oneOf({
      value: requiredText({ json, key: "door", where }),
      allowed: SIGN_UP_DOORS,
      key: "door",
      where,
    }),
    email,
    name: optionalText({ json, key: "name", where }),
    companyName: optionalText({ json, key: "companyName", where }),
  };
}

/** Two rows with one id would make the sync and the misses ambiguous, so they stop everything. */
export function assertUniqueRowIds({ rows }: { rows: readonly SignUpRow[] }): void {
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const { rowId } of rows) (seen.has(rowId) ? twice : seen).add(rowId);
  if (twice.size > 0) throw new Error(`Row ids used more than once: ${[...twice].join(", ")}`);
}

/** One JSONL file; blank lines are skipped, every other line is one row. */
export function parseRowsJsonl({ text, source }: { text: string; source: string }): SignUpRow[] {
  return text.split("\n").flatMap((line, index) => {
    if (line.trim() === "") return [];
    const where = `${source}:${index + 1}`;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      fail({ where, message: "is not valid JSON" });
    }
    return [parseRow({ value, where })];
  });
}

/** Every `*.jsonl` in the directory, by file name. */
export function readRowFiles({ dir }: { dir: string }): SignUpRow[] {
  const rows = readdirSync(dir)
    .filter((file) => file.endsWith(".jsonl"))
    .toSorted()
    .flatMap((file) =>
      parseRowsJsonl({ text: readFileSync(join(dir, file), "utf8"), source: file }),
    );
  assertUniqueRowIds({ rows });
  return rows;
}

/** The row as a dataset record's entry: every column present, blanks as null. */
export function toDatasetEntry(row: SignUpRow): DatasetEntry {
  return {
    rowId: row.rowId,
    expect: row.expect,
    source: row.source,
    door: row.door,
    email: row.email,
    name: row.name,
    companyName: row.companyName,
  };
}
