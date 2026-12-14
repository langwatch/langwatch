import { toaster } from "@langwatch/browser-host/toaster";

import type { EvaluationsV3Store } from "../../model/experiments-v3/types.ts";
import { readWorkbenchAccess } from "./use-workbench-access.ts";

type RecordData = Record<string, unknown>;

/** The two dataset writes an experiment being left may still owe. */
export type DatasetWrites = {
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

const inFlight = new Map<string, number>();
const keyOf = (datasetId: string, recordId: string) => `${datasetId}\u0000${recordId}`;

/** The dataset's record sync says which records it has a write on its way for. */
export const markDatasetRecordsInFlight = (
  datasetId: string,
  recordIds: string[],
  sending: boolean,
): void => {
  for (const recordId of recordIds) {
    const key = keyOf(datasetId, recordId);
    const count = Math.max(0, (inFlight.get(key) ?? 0) + (sending ? 1 : -1));
    if (count === 0) inFlight.delete(key);
    else inFlight.set(key, count);
  }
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
  // A record whose regular sync is already on its way is not sent a second time.
  const queued = Object.keys(changes).filter((id) => !inFlight.has(keyOf(datasetId, id)));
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

/**
 * Sends what the experiment being left still has queued for its saved datasets, once,
 * to the datasets it names. A reader who cannot save sends nothing; a failure is told.
 */
export const flushLeftDatasetChanges = ({
  left,
  projectId,
}: {
  left: EvaluationsV3Store;
  projectId: string | undefined;
}): void => {
  const writes = registeredWrites;
  if (!writes || !projectId || Object.keys(left.pendingSavedChanges).length === 0) return;
  if (!readWorkbenchAccess().maySave) return;
  void sendLeftDatasetChanges({ left, projectId, writes }).then((failure) => {
    if (!failure) return;
    console.error("Failed to save dataset changes of the previous experiment:", failure.error);
    toaster.create({
      title: "Failed to save the previous experiment's dataset changes",
      type: "error",
    });
  });
};
