/**
 * Rows another screen holds as values by name, put into a dataset's columns. Pure.
 * @see modules/trace/specs/add-rows-to-dataset.feature
 */
import {
  type DatasetColumns,
  type DatasetRecordEntry,
  renameReservedColumns,
} from "@langwatch/dataset-contract";
import type { DatasetRowValues } from "@langwatch/trace-client";

/** The names the expected answer of a tested row goes by; it comes after the row's variables. */
const EXPECTED_NAMES: readonly string[] = ["expected_output", "expected_answer"];

/** The value each column is filled with, by its name; "" leaves the column empty. */
export type ColumnValues = Readonly<Record<string, string>>;

/** The rows as the member left them: their picks, the entries, and the values that filled them. */
export type HeldEntries = Readonly<{
  picks: ColumnValues;
  filled: ColumnValues;
  entries: readonly DatasetRecordEntry[];
}>;

/** Every value name the rows hold, in the order they first come. */
export function valueNamesOf(rows: readonly DatasetRowValues[]): string[] {
  return [...new Set(rows.flatMap((row) => Object.keys(row)))];
}

/**
 * The columns a new dataset for these rows starts with. A value named `id` or `selected`, which
 * every entry keeps for itself, gets a column of another name.
 */
export function columnsForRows(rows: readonly DatasetRowValues[]): DatasetColumns {
  return renameReservedColumns(valueNamesOf(rows)).map((name) => ({ name, type: "string" }));
}

/** The value named like the column; the expected answer also answers to expected... and label. */
function valueNamedFor({
  column,
  names,
}: {
  column: string;
  names: readonly string[];
}): string | undefined {
  const own = renameReservedColumns([...names]);
  const wanted = column.toLowerCase();
  const exact = own.indexOf(column);
  const at = exact === -1 ? own.findIndex((name) => name.toLowerCase() === wanted) : exact;
  if (at !== -1) return names[at];
  const isExpected = wanted.startsWith("expected") || wanted === "label";
  return isExpected ? names.findLast((name) => EXPECTED_NAMES.includes(name)) : undefined;
}

export function columnValuesOf({
  columns,
  names,
  picks,
}: {
  columns: DatasetColumns;
  names: readonly string[];
  /** What the member picked, by column. */
  picks: ColumnValues;
}): ColumnValues {
  return Object.fromEntries(
    columns.map(({ name }) => [
      name,
      Object.hasOwn(picks, name)
        ? (picks[name] ?? "")
        : (valueNamedFor({ column: name, names }) ?? ""),
    ]),
  );
}

/**
 * The rows as entries of the dataset, each with an id of its own and selected. An entry the member
 * already has keeps both, and every cell whose column is still filled with the same value.
 */
export function entriesOfRows({
  rows,
  columnValues,
  held,
  now,
}: {
  rows: readonly DatasetRowValues[];
  columnValues: ColumnValues;
  held?: HeldEntries | undefined;
  now: number;
}): DatasetRecordEntry[] {
  return rows.map((row, index) => {
    const entry = held?.entries[index];
    const cells = Object.entries(columnValues).map(([column, name]) => {
      const isKept = held && Object.hasOwn(held.filled, column) && held.filled[column] === name;
      if (entry && isKept) return [column, entry[column]];
      return [column, Object.hasOwn(row, name) ? row[name] : ""];
    });
    return {
      ...(Object.fromEntries(cells) as Record<string, unknown>),
      id: entry?.id ?? `${now}-${index}`,
      selected: entry?.selected ?? true,
    };
  });
}
