/**
 * What `npm run sync` would change: the rows files against the synthetic dataset's records,
 * matched on the `rowId` column. Pure, so the decisions are tested without a stack.
 */
import { ROW_COLUMNS, toDatasetEntry, type RowColumn, type SignUpRow } from "./rows.ts";

export type RemoteRecord = Readonly<{ id: string; entry: Record<string, unknown> }>;

export type SyncChange =
  | Readonly<{ kind: "create"; row: SignUpRow }>
  | Readonly<{
      kind: "update";
      recordId: string;
      row: SignUpRow;
      fields: RowColumn[];
      /** The record's entry as stored, so columns the sync does not own survive the update. */
      stored: Record<string, unknown>;
    }>
  | Readonly<{ kind: "delete"; recordId: string; rowId: string }>
  | Readonly<{ kind: "unchanged"; recordId: string; rowId: string }>;

export type DatasetDiff = Readonly<{
  changes: SyncChange[];
  /** Records with no `rowId`: not the sync's, so left alone and reported. */
  foreign: string[];
}>;

/** Every column as text: the dataset stores strings, and absent, null and "" are all blank. */
export const DATASET_COLUMN_TYPES: readonly { name: RowColumn; type: string }[] = ROW_COLUMNS.map(
  (name) => ({ name, type: "string" }),
);

function cellOf(value: unknown): string | null {
  if (value === undefined || value === null || value === "") return null;
  return typeof value === "string" ? value : JSON.stringify(value);
}

function rowIdOf(record: RemoteRecord): string | null {
  return cellOf(record.entry.rowId);
}

/**
 * A row no record holds is created, a differing record updated on its differing columns, a
 * record whose row left the files deleted. A row id two records hold stops the sync.
 */
export function diffDataset({
  rows,
  records,
}: {
  rows: readonly SignUpRow[];
  records: readonly RemoteRecord[];
}): DatasetDiff {
  const byRowId = new Map<string, RemoteRecord[]>();
  const foreign: string[] = [];
  for (const record of records) {
    const rowId = rowIdOf(record);
    if (rowId === null) foreign.push(record.id);
    else byRowId.set(rowId, [...(byRowId.get(rowId) ?? []), record]);
  }
  const twice = [...byRowId].filter(([, held]) => held.length > 1);
  if (twice.length > 0) {
    const named = twice.map(([rowId, held]) => `${rowId} (${held.map((r) => r.id).join(", ")})`);
    throw new Error(`The dataset holds a row id more than once: ${named.join("; ")}`);
  }

  const wanted = new Set(rows.map((row) => row.rowId));
  const changes: SyncChange[] = rows.map((row) => {
    const record = byRowId.get(row.rowId)?.[0];
    if (!record) return { kind: "create", row };
    const entry = toDatasetEntry(row);
    const fields = ROW_COLUMNS.filter((column) => cellOf(record.entry[column]) !== entry[column]);
    return fields.length === 0
      ? { kind: "unchanged", recordId: record.id, rowId: row.rowId }
      : { kind: "update", recordId: record.id, row, fields, stored: record.entry };
  });
  for (const [rowId, [record]] of byRowId) {
    if (!wanted.has(rowId) && record) changes.push({ kind: "delete", recordId: record.id, rowId });
  }
  return { changes, foreign };
}

/** The columns the dataset lacks; records keep only the columns their dataset declares. */
export function missingColumnsOf({
  columnTypes,
}: {
  columnTypes: readonly { name: string }[];
}): RowColumn[] {
  const present = new Set(columnTypes.map((column) => column.name));
  return ROW_COLUMNS.filter((column) => !present.has(column));
}
