import { toaster } from "@langwatch/browser-host/toaster";

import type { EvaluationsV3Store } from "../../model/experiments-v3/types.ts";
import { readWorkbenchAccess } from "./use-workbench-access.ts";

type RecordData = Record<string, unknown>;

/** The two dataset writes an experiment being left may still owe, and the read they stale. */
export type DatasetWrites = {
  /** Marks the cached rows of a saved dataset old, so the next read is made again. */
  refreshRecords: (datasetId: string) => void;
  updateRecord: (input: {
    projectId: string;
    datasetId: string;
    recordId: string;
    updatedRecord: RecordData;
    columns?: string[];
  }) => Promise<unknown>;
  deleteRecords: (input: {
    projectId: string;
    datasetId: string;
    recordIds: string[];
  }) => Promise<unknown>;
};

type Changes = EvaluationsV3Store["pendingSavedChanges"][string];

/** The writes one saved dataset's queued changes come to, from the store as it was left. */
const writesFor = ({
  left,
  projectId,
  datasetId,
  changes,
  writes,
}: {
  left: EvaluationsV3Store;
  projectId: string;
  datasetId: string;
  changes: NonNullable<Changes>;
  writes: DatasetWrites;
}): Promise<unknown>[] => {
  const dataset = left.datasets.find((d) => d.type === "saved" && d.datasetId === datasetId);
  const columns = dataset?.columns.map((column) => column.name);
  const sends: Promise<unknown>[] = [];
  // A write the regular sync already has on its way is sent again, which is harmless: an update
  // resends the same full record and deleting rows already gone answers a count of 0.
  const queued = Object.keys(changes);
  const deleted = queued.filter((id) => changes[id]?._delete);
  if (deleted.length > 0)
    sends.push(writes.deleteRecords({ projectId, datasetId, recordIds: deleted }));
  const edited = queued.filter((id) => !deleted.includes(id) && changes[id]);
  for (const recordId of edited) {
    const full = dataset?.savedRecords?.find((record) => record.id === recordId);
    if (!full) continue;
    const { id: _id, ...updatedRecord } = full;
    const input = { projectId, datasetId, recordId, updatedRecord };
    sends.push(writes.updateRecord(columns ? { ...input, columns } : input));
  }
  return sends;
};

/**
 * Sends the saved-dataset edits and deletions an experiment still has queued, from the
 * store as it was when it was left: the store then holds another experiment, whose
 * datasets must not decide what is sent. Resolves with the first failure, if any.
 */
const sendLeftDatasetChanges = async ({
  left,
  projectId,
  writes,
}: {
  left: EvaluationsV3Store;
  projectId: string;
  writes: DatasetWrites;
}): Promise<{ error: unknown } | undefined> => {
  const sends = Object.entries(left.pendingSavedChanges).flatMap(([datasetId, changes]) =>
    changes ? writesFor({ left, projectId, datasetId, changes, writes }) : [],
  );
  const failed = (await Promise.allSettled(sends)).find((result) => result.status === "rejected");
  return failed ? { error: failed.reason } : undefined;
};

/** The dataset client's writes, set by the screen that holds the dataset hooks. */
let registeredWrites: DatasetWrites | undefined;

/** The screen hands over the writes the next experiment switch may need. */
export const registerDatasetWrites = (writes: DatasetWrites): void => {
  registeredWrites = writes;
};

/** Saved datasets with writes on their way: their rows are not read into the store meanwhile. */
const held = new Map<string, number>();

/** Whether writes sent on leaving an experiment are still on their way to this dataset. */
export const isDatasetHeld = (datasetId: string): boolean => held.has(datasetId);

const hold = (datasetIds: string[], on: boolean): void => {
  for (const id of datasetIds) {
    const count = (held.get(id) ?? 0) + (on ? 1 : -1);
    if (count > 0) held.set(id, count);
    else held.delete(id);
  }
};

/**
 * Leaving makes the cached rows of its saved datasets old and sends what is queued for them.
 * Rows are read again only after those writes settle, for it or any experiment sharing the
 * dataset. A reader who cannot save sends nothing; a failure is told.
 */
export const flushLeftDatasetChanges = ({
  left,
  projectId,
}: {
  left: EvaluationsV3Store;
  projectId: string | undefined;
}): void => {
  const writes = registeredWrites;
  if (!writes || !projectId) return;
  const savedIds = left.datasets.flatMap((d) =>
    d.type === "saved" && d.datasetId ? [d.datasetId] : [],
  );
  for (const id of savedIds) writes.refreshRecords(id);
  const touched = Object.keys(left.pendingSavedChanges);
  if (touched.length === 0 || !readWorkbenchAccess().maySave) return;
  hold(touched, true);
  void sendLeftDatasetChanges({ left, projectId, writes }).then((failure) => {
    // Marked old first, so the read made once the hold ends starts before it does.
    for (const id of touched) writes.refreshRecords(id);
    hold(touched, false);
    if (!failure) return;
    console.error("Failed to save dataset changes of the previous experiment:", failure.error);
    toaster.create({
      title: "Failed to save the previous experiment's dataset changes",
      type: "error",
    });
  });
};
