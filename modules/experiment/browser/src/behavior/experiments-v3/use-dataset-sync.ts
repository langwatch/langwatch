import { useOrganizationTeamProject } from "@langwatch/browser-host/use-organization-team-project";
import { type DatasetRecordSyncProps, datasetClient } from "@langwatch/dataset-client";
import { useCallback, useEffect } from "react";

import type { AutosaveState } from "../../model/dataset/dataset-table-context.tsx";
import type { DatasetReference } from "../../model/experiments-v3/types.ts";
import { registerDatasetWrites } from "./send-left-dataset-changes.ts";
import { useEvaluationsV3Store } from "./use-evaluations-v3-store.ts";

/**
 * What dataset's lent record sync needs from the workbench store: full records
 * resolved out of the store's dataset state, and status into its autosave indicator.
 */
export const useDatasetSyncProps = (): DatasetRecordSyncProps => {
  const { project } = useOrganizationTeamProject();

  const { datasets, pendingSavedChanges, clearPendingChange, setAutosaveStatus } =
    useEvaluationsV3Store((state) => ({
      datasets: state.datasets,
      pendingSavedChanges: state.pendingSavedChanges,
      clearPendingChange: state.clearPendingChange,
      setAutosaveStatus: state.setAutosaveStatus,
    }));

  // Handed over so an experiment switch can send the edits still waiting out the sync debounce.
  const updateRecord = datasetClient.datasetRecord.update.useMutation();
  const deleteRecords = datasetClient.datasetRecord.deleteMany.useMutation();
  const utils = datasetClient.useUtils();
  useEffect(() => {
    registerDatasetWrites({
      refreshRecords: (datasetId) =>
        void utils.datasetRecord.getAll.invalidate({ projectId: project?.id ?? "", datasetId }),
      updateRecord: (input) => updateRecord.mutateAsync(input),
      deleteRecords: (input) => deleteRecords.mutateAsync(input),
    });
  }, [updateRecord, deleteRecords, utils, project?.id]);

  const resolveFullRecord = useCallback(
    (dbDatasetId: string, recordId: string) => {
      const dataset = datasets.find(
        (
          d,
        ): d is DatasetReference & {
          type: "saved";
          savedRecords: ({ id: string } & Record<string, string>)[];
        } => d.type === "saved" && d.datasetId === dbDatasetId,
      );
      return dataset?.savedRecords?.find((r) => r.id === recordId);
    },
    [datasets],
  );

  const resolveColumns = useCallback(
    (dbDatasetId: string) =>
      datasets
        .find((d) => d.type === "saved" && d.datasetId === dbDatasetId)
        ?.columns.map((column) => column.name),
    [datasets],
  );

  const onStatus = useCallback(
    (state: AutosaveState, error?: string) => {
      setAutosaveStatus("dataset", state, error);
    },
    [setAutosaveStatus],
  );

  return {
    projectId: project?.id,
    pendingSavedChanges,
    resolveFullRecord,
    resolveColumns,
    clearPendingChange,
    onStatus,
  };
};
