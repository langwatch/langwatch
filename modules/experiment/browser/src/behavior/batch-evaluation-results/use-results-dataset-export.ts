/**
 * Results into datasets through dataset's own drawers: its picker for an existing dataset, its
 * create drawer pre-filled for a new one, and its record create for the rows added.
 */
import { useDrawer } from "@langwatch/browser-host/drawer";
import {
  AddOrEditDatasetRoutedDrawerToken,
  datasetClient,
  SelectDatasetDrawerToken,
} from "@langwatch/dataset-client";
import type { DatasetColumns } from "@langwatch/dataset-contract";
import { generate } from "@langwatch/ksuid";

import type { ResultDatasetExport } from "../../model/batch-evaluation-results.dataset-export.ts";

const RECORD_KSUID_RESOURCE = "record";
/** Below the smallest plan's limit on entries in one request. */
export const RECORDS_PER_REQUEST = 1_000;

export type PickedDataset = { datasetId: string; name: string; columnTypes: DatasetColumns };

export type DatasetEntry = Record<string, unknown> & { id: string };

/** Each record with a new record id, made once per selection so a retry resends the same ids. */
export const withRecordIds = (records: Record<string, unknown>[]): DatasetEntry[] =>
  records.map((record) => ({ ...record, id: generate(RECORD_KSUID_RESOURCE).toString() }));

export const useResultsDatasetExport = ({ projectId }: { projectId: string | undefined }) => {
  const { openDrawer } = useDrawer();
  const createRecords = datasetClient.datasetRecord.create.useMutation();
  const deleteRecords = datasetClient.datasetRecord.deleteMany.useMutation();
  const utils = datasetClient.useUtils();

  return {
    /** Dataset's own picker; the pick comes back to `onPicked`. */
    pickDataset: (onPicked: (dataset: PickedDataset) => void) =>
      openDrawer(SelectDatasetDrawerToken, { onSelect: onPicked }),
    /** Dataset's create drawer, holding the result columns and rows to save. */
    createDataset: ({ name, exported }: { name: string; exported: ResultDatasetExport }) =>
      openDrawer(AddOrEditDatasetRoutedDrawerToken, {
        datasetToSave: {
          name,
          columnTypes: exported.columns,
          datasetRecords: withRecordIds(exported.records),
        },
        onSuccess: () => {
          if (projectId) void utils.dataset.getAll.invalidate({ projectId });
        },
      }),
    /**
     * Appends rows in as many requests as the batch limit needs; `onSaved` hears the stored count
     * after each. `unconfirmedIds` (a failed attempt's last request, maybe stored with its answer
     * lost) are removed first, so a retry cannot add them twice.
     */
    addRecords: async ({
      datasetId,
      entries,
      unconfirmedIds,
      onSaved,
    }: {
      datasetId: string;
      entries: DatasetEntry[];
      unconfirmedIds: string[];
      onSaved: (count: number) => void;
    }) => {
      if (!projectId) throw new Error("The project is not loaded yet");
      for (let start = 0; start < unconfirmedIds.length; start += RECORDS_PER_REQUEST) {
        await deleteRecords.mutateAsync({
          projectId,
          datasetId,
          recordIds: unconfirmedIds.slice(start, start + RECORDS_PER_REQUEST),
        });
      }
      for (let start = 0; start < entries.length; start += RECORDS_PER_REQUEST) {
        const batch = entries.slice(start, start + RECORDS_PER_REQUEST);
        await createRecords.mutateAsync({ projectId, datasetId, entries: batch });
        onSaved(start + batch.length);
      }
      await utils.dataset.getAll.invalidate({ projectId });
    },
    isAdding: createRecords.isPending,
  };
};
