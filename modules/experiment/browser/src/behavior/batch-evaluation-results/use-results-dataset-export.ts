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
const RECORDS_PER_REQUEST = 1_000;

export type PickedDataset = { datasetId: string; name: string; columnTypes: DatasetColumns };

const withIds = (records: Record<string, unknown>[]) =>
  records.map((record) => ({ id: generate(RECORD_KSUID_RESOURCE).toString(), ...record }));

export const useResultsDatasetExport = ({ projectId }: { projectId: string | undefined }) => {
  const { openDrawer } = useDrawer();
  const createRecords = datasetClient.datasetRecord.create.useMutation();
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
          datasetRecords: withIds(exported.records),
        },
        onSuccess: () => {
          if (projectId) void utils.dataset.getAll.invalidate({ projectId });
        },
      }),
    /** Appends rows to a dataset, in as many requests as the batch limit needs. */
    addRecords: async ({
      datasetId,
      records,
    }: {
      datasetId: string;
      records: Record<string, unknown>[];
    }) => {
      if (!projectId) return;
      const entries = withIds(records);
      for (let start = 0; start < entries.length; start += RECORDS_PER_REQUEST) {
        await createRecords.mutateAsync({
          projectId,
          datasetId,
          entries: entries.slice(start, start + RECORDS_PER_REQUEST),
        });
      }
      await utils.dataset.getAll.invalidate({ projectId });
    },
    isAdding: createRecords.isPending,
  };
};
