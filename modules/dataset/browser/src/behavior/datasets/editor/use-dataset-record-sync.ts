import { datasetClient } from "@langwatch/dataset-client";
import { createLogger } from "@langwatch/observability/browser";
import { useCallback, useEffect, useRef } from "react";

/**
 * Debounced sync of locally-edited dataset records. Drains pending
 * changes through datasetRecord.update with the FULL record. A failed
 * sync keeps the change for retry — never report silent success.
 */
import type { AutosaveState } from "../../../model/dataset-table-context.tsx";
import type { PendingSavedChanges } from "../../../model/pending-saved-changes.ts";

const logger = createLogger("langwatch:dataset:record-sync");

export const DATASET_SYNC_DEBOUNCE_MS = 500;

/** The code a record write is refused with when a column edit landed after it read the columns. */
const STALE_COLUMNS = "dataset_stale_columns";

/** pendingChanges shape: dbDatasetId -> recordId -> column changes.
 *  A record with `_delete: true` is a pending deletion. */
export type DatasetRecordSyncParams = {
  projectId: string | undefined;
  pendingSavedChanges: PendingSavedChanges;
  /** Resolve the full current record (all columns + id) for an update.
   *  Return undefined to skip syncing that record this round. */
  resolveFullRecord: (
    dbDatasetId: string,
    recordId: string,
  ) => ({ id: string } & Record<string, unknown>) | undefined;
  /** The dataset's column names in order as this editor holds them, sent so a write keyed
   *  by columns a later edit renamed, removed or swapped is refused. */
  resolveColumns: (dbDatasetId: string) => string[] | undefined;
  clearPendingChange: (dbDatasetId: string, recordId: string) => void;
  onStatus: (state: AutosaveState, error?: string) => void;
  /** Called once after a sync batch that deleted records fully settles. The
   *  paginated editor uses it to refresh the server total, so the pager can't
   *  strand the user on a now-empty last page (the local store only holds the
   *  current page, so it can't know the new whole-dataset count on its own). */
  onRecordsDeleted?: () => void;
};

type RowFailure = { datasetId: string; recordId: string; message: string };

// A different row succeeding cannot acknowledge a failed edit.
function pendingFailure(failures: Map<string, RowFailure>, pending: PendingSavedChanges) {
  for (const [key, { datasetId, recordId }] of failures) {
    if (!pending[datasetId]?.[recordId]) failures.delete(key);
  }
  return failures.values().next().value;
}

export const useDatasetRecordSync = ({
  projectId,
  pendingSavedChanges,
  resolveFullRecord,
  resolveColumns,
  clearPendingChange,
  onStatus,
  onRecordsDeleted,
}: DatasetRecordSyncParams) => {
  const savedTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(void 0);
  const active = useRef(new Set<string>());
  const failures = useRef(new Map<string, RowFailure>());

  // Mutations stored in refs so mutation state changes (isLoading, etc.)
  // don't re-trigger the sync effect.
  const updateSavedRecord = datasetClient.datasetRecord.update.useMutation();
  const deleteSavedRecords = datasetClient.datasetRecord.deleteMany.useMutation();
  const updateRef = useRef(updateSavedRecord);
  updateRef.current = updateSavedRecord;
  const deleteRef = useRef(deleteSavedRecords);
  deleteRef.current = deleteSavedRecords;

  // Refs to avoid stale closures in the debounced effect
  const pendingChangesRef = useRef(pendingSavedChanges);
  pendingChangesRef.current = pendingSavedChanges;
  const resolveFullRecordRef = useRef(resolveFullRecord);
  resolveFullRecordRef.current = resolveFullRecord;
  const resolveColumnsRef = useRef(resolveColumns);
  resolveColumnsRef.current = resolveColumns;
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;
  const onRecordsDeletedRef = useRef(onRecordsDeleted);
  onRecordsDeletedRef.current = onRecordsDeleted;
  // Set when the current batch successfully deletes records; consumed when the
  // batch fully drains so the count refresh runs exactly once, after all writes
  // (never mid-batch, which would reload the store and strand a pending update).
  const batchHadDeleteRef = useRef(false);

  useEffect(() => () => clearTimeout(savedTimeoutRef.current), []);

  // Transition to "saved" then back to "idle" after a short delay
  const markSaved = useCallback(() => {
    onStatusRef.current("saved");
    savedTimeoutRef.current = setTimeout(() => {
      onStatusRef.current("idle");
    }, 2000);
  }, []);

  const handleSyncStart = useCallback(() => {
    clearTimeout(savedTimeoutRef.current);
    onStatusRef.current("saving");
  }, []);

  const handleSyncFinish = useCallback(() => {
    const failure = pendingFailure(failures.current, pendingChangesRef.current);
    if (failure) onStatusRef.current("error", failure.message);
    if (active.current.size !== 0) return;
    if (!failure) markSaved();

    if (batchHadDeleteRef.current) {
      batchHadDeleteRef.current = false;
      onRecordsDeletedRef.current?.();
    }
  }, [markSaved]);

  // Drain pending changes to the DB (debounced)
  useEffect(() => {
    if (!projectId) return;

    const datasetsToSync = Object.keys(pendingSavedChanges);
    if (datasetsToSync.length === 0) return;

    const timeoutId = setTimeout(() => {
      syncPendingDatasets({
        projectId,
        datasetIds: datasetsToSync,
        pending: pendingChangesRef.current,
        deleteMutation: deleteRef.current,
        updateMutation: updateRef.current,
        active: active.current,
        failures: failures.current,
        // Read through the refs: a retry after a refusal needs the record and columns as they are.
        resolveFullRecord: (dbDatasetId, recordId) =>
          resolveFullRecordRef.current(dbDatasetId, recordId),
        resolveColumns: (dbDatasetId) => resolveColumnsRef.current(dbDatasetId),
        currentChange: (dbDatasetId, recordId) =>
          pendingChangesRef.current[dbDatasetId]?.[recordId],
        clearPendingChange,
        start: handleSyncStart,
        finish: handleSyncFinish,
        markDeleted: () => {
          batchHadDeleteRef.current = true;
        },
      });
    }, DATASET_SYNC_DEBOUNCE_MS);

    return () => clearTimeout(timeoutId);
  }, [pendingSavedChanges, projectId, clearPendingChange, handleSyncStart, handleSyncFinish]);
};

type RecordSyncMutations = {
  deleteMutation: Pick<
    ReturnType<typeof datasetClient.datasetRecord.deleteMany.useMutation>,
    "mutateAsync"
  >;
  updateMutation: Pick<
    ReturnType<typeof datasetClient.datasetRecord.update.useMutation>,
    "mutateAsync"
  >;
};

/** Drains every named dataset's pending changes, one dataset at a time. */
function syncPendingDatasets({
  datasetIds,
  pending,
  ...rest
}: Omit<Parameters<typeof syncDatasetChanges>[0], "dbDatasetId" | "recordChanges"> & {
  datasetIds: string[];
  pending: PendingSavedChanges;
}): void {
  for (const dbDatasetId of datasetIds) {
    syncDatasetChanges({ ...rest, dbDatasetId, recordChanges: pending[dbDatasetId] });
  }
}

type DatasetChangeSync = RecordSyncMutations & {
  projectId: string;
  dbDatasetId: string;
  recordChanges: PendingSavedChanges[string] | undefined;
  resolveFullRecord: DatasetRecordSyncParams["resolveFullRecord"];
  resolveColumns: DatasetRecordSyncParams["resolveColumns"];
  active: Set<string>;
  failures: Map<string, RowFailure>;
  /** The record's queued change now; a column edit re-keys it into a new object. */
  currentChange: (dbDatasetId: string, recordId: string) => Record<string, unknown> | undefined;
  clearPendingChange: DatasetRecordSyncParams["clearPendingChange"];
  start: () => void;
  finish: () => void;
  markDeleted: () => void;
};

function rowKey({ projectId, dbDatasetId }: DatasetChangeSync, recordId: string): string {
  return JSON.stringify([projectId, dbDatasetId, recordId]);
}

/** Batch free deletes. A busy row's writer picks up its own delete after the update. */
function syncDatasetChanges(sync: DatasetChangeSync): void {
  const deletes: string[] = [];
  for (const [recordId, change] of Object.entries(sync.recordChanges ?? {})) {
    if (!change || Object.keys(change).length === 0) continue;
    if (sync.active.has(rowKey(sync, recordId))) continue;
    if (change._delete === true) {
      deletes.push(recordId);
      continue;
    }
    const row = sync.resolveFullRecord(sync.dbDatasetId, recordId);
    if (row) void trackWrites(sync, [recordId], () => syncRecordUpdate(sync, recordId, row));
  }
  if (deletes.length) void trackWrites(sync, deletes, () => deleteRows(sync, deletes));
}

async function trackWrites(
  sync: DatasetChangeSync,
  recordIds: string[],
  write: () => Promise<void>,
): Promise<void> {
  const keys = recordIds.map((id) => rowKey(sync, id));
  for (const key of keys) sync.active.add(key);
  sync.start();
  try {
    await write();
    for (const key of keys) sync.failures.delete(key);
  } catch (error) {
    logger.error({ error }, "Failed to sync saved records");
    const message = error instanceof Error ? error.message : String(error);
    for (const recordId of recordIds) {
      sync.failures.set(rowKey(sync, recordId), { datasetId: sync.dbDatasetId, recordId, message });
    }
  } finally {
    for (const key of keys) sync.active.delete(key);
    sync.finish();
  }
}

async function deleteRows(sync: DatasetChangeSync, recordIds: string[]): Promise<void> {
  const { projectId, dbDatasetId: datasetId } = sync;
  await sync.deleteMutation.mutateAsync({ projectId, datasetId, recordIds });
  for (const recordId of recordIds) {
    if (sync.currentChange(datasetId, recordId)?._delete === true) {
      sync.clearPendingChange(datasetId, recordId);
    }
  }
  sync.markDeleted();
}

/** Each edit replaces the queued change with a new object. */
async function syncRecordUpdate(
  sync: DatasetChangeSync,
  recordId: string,
  initial: Record<string, unknown>,
): Promise<void> {
  let record = initial;
  const { dbDatasetId, currentChange } = sync;
  let sentChange = currentChange(dbDatasetId, recordId);
  while (sentChange) {
    const error = await writeRecord({ sync, recordId, record, sentChange }).catch(
      (cause: unknown) => (cause instanceof Error ? cause : new Error(String(cause))),
    );
    const next = currentChange(dbDatasetId, recordId);
    if (!next) return;
    if (next === sentChange) {
      if (error) throw error;
      sync.clearPendingChange(dbDatasetId, recordId);
      return;
    }
    if (next._delete === true) return deleteRows(sync, [recordId]);

    // Only a replacement we can send supersedes an earlier failure.
    const replacement = sync.resolveFullRecord(dbDatasetId, recordId);
    if (!replacement)
      throw error ?? new Error("Cannot save the latest edit because the row is unavailable.");
    record = replacement;
    sentChange = next;
  }
}

async function writeRecord({
  sync,
  recordId,
  record,
  sentChange,
}: {
  sync: DatasetChangeSync;
  recordId: string;
  record: Record<string, unknown>;
  sentChange: Record<string, unknown>;
}): Promise<void> {
  const { projectId, dbDatasetId, updateMutation, resolveColumns } = sync;
  const { id: _id, ...updatedRecord } = record;
  let columns = resolveColumns(dbDatasetId);
  for (let attempt = 0; ; attempt++) {
    try {
      await updateMutation.mutateAsync({
        projectId,
        datasetId: dbDatasetId,
        recordId,
        updatedRecord,
        ...(columns ? { columns } : {}),
      });
      return;
    } catch (error) {
      if (sync.currentChange(dbDatasetId, recordId) !== sentChange) throw error;
      if (attempt > 0 || !(error instanceof Error) || error.message !== STALE_COLUMNS) throw error;

      // A reorder moved no values. Retry once under the new column order.
      const latest = resolveColumns(dbDatasetId);
      if (JSON.stringify(columns) === JSON.stringify(latest)) throw error;
      columns = latest;
    }
  }
}
