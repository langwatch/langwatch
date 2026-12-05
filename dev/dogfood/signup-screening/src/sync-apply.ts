/**
 * Carries out a dataset diff through a writer, or only prints it on a dry run. The writer is the
 * SDK's datasets facade in `sync.ts` and a recording fake in the tests.
 */
import { toDatasetEntry, type DatasetEntry } from "./rows.ts";
import type { SyncChange } from "./sync-diff.ts";

export interface DatasetWriter {
  createRecords(input: { entries: DatasetEntry[] }): Promise<void>;
  updateRecord(input: { recordId: string; entry: Record<string, unknown> }): Promise<void>;
  deleteRecords(input: { recordIds: string[] }): Promise<void>;
}

export type SyncCounts = Readonly<{
  created: number;
  updated: number;
  deleted: number;
  unchanged: number;
}>;

/** Rows sent per create request. */
export const CREATE_BATCH = 200;

export async function applyChanges({
  changes,
  writer,
  dryRun,
  log,
}: {
  changes: readonly SyncChange[];
  writer: DatasetWriter;
  dryRun: boolean;
  log: (line: string) => void;
}): Promise<SyncCounts> {
  const creates = changes.flatMap((change) => (change.kind === "create" ? [change] : []));
  const updates = changes.flatMap((change) => (change.kind === "update" ? [change] : []));
  const deletes = changes.flatMap((change) => (change.kind === "delete" ? [change] : []));
  for (const { row } of creates) log(`  + ${row.rowId}`);
  for (const { row, fields } of updates) log(`  ~ ${row.rowId}: ${fields.join(", ")}`);
  for (const { rowId } of deletes) log(`  - ${rowId}`);
  if (!dryRun) await writeChanges({ creates, updates, deletes, writer });
  return {
    created: creates.length,
    updated: updates.length,
    deleted: deletes.length,
    unchanged: changes.filter((change) => change.kind === "unchanged").length,
  };
}

/** Updates one by one, creates in batches, deletes in one call. */
async function writeChanges({
  creates,
  updates,
  deletes,
  writer,
}: {
  creates: readonly Extract<SyncChange, { kind: "create" }>[];
  updates: readonly Extract<SyncChange, { kind: "update" }>[];
  deletes: readonly Extract<SyncChange, { kind: "delete" }>[];
  writer: DatasetWriter;
}): Promise<void> {
  // An update replaces the whole entry: start from the stored one, so other columns survive.
  for (const { recordId, row, stored } of updates) {
    await writer.updateRecord({ recordId, entry: { ...stored, ...toDatasetEntry(row) } });
  }
  for (let start = 0; start < creates.length; start += CREATE_BATCH) {
    const batch = creates.slice(start, start + CREATE_BATCH);
    await writer.createRecords({ entries: batch.map(({ row }) => toDatasetEntry(row)) });
  }
  if (deletes.length > 0) {
    await writer.deleteRecords({ recordIds: deletes.map(({ recordId }) => recordId) });
  }
}
