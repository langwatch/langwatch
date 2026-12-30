/**
 * "Add to Dataset": pick a dataset, map the traces or the rows handed over onto its columns, add
 * the rows.
 */

import { useDrawer } from "@langwatch/browser-host/drawer";
import { Link as RoutedLink } from "@langwatch/browser-host/link";
import { AddOrEditDatasetRoutedDrawerToken } from "@langwatch/dataset-client";
import type { DatasetColumns, DatasetRecordEntry } from "@langwatch/dataset-contract";
import { Drawer } from "@langwatch/design-system/drawer";
import { Alert, Box, Button, VStack } from "@langwatch/design-system/primitives";
import { toaster } from "@langwatch/design-system/toaster";
import { useFloatingLangyAtOpen } from "@langwatch/langy-client";
import type { DatasetRowValues, UiAddDatasetRecordDrawerProps } from "@langwatch/trace-client";
import { useEffect, useMemo, useRef, useState } from "react";
import { type SubmitHandler, useForm } from "react-hook-form";

import { useDatasets } from "../../../behavior/reads/use-project-reads.ts";
import { useTracesWithSpans } from "../../../behavior/reads/use-trace-mapping-reads.ts";
import { useRowsToDatasetDraftStore } from "../../../behavior/rows-to-dataset-draft.store.ts";
import { useLocalStorageSelectedDataSetId } from "../../../behavior/use-local-storage-selected-dataset-id.ts";
import { useOrganizationTeamProject } from "../../../behavior/use-organization-team-project.ts";
import { useRowsToDataset } from "../../../behavior/use-rows-to-dataset.ts";
import {
  useCreateDatasetRecord,
  useInvalidateDatasets,
} from "../../../behavior/writes/use-trace-writes.ts";
import { useAnnotationQueueSessionStore } from "../../../features/annotation/behavior/annotation-queue-session.store.ts";
import { columnsForRows } from "../../../model/dataset/row-values.ts";
import { showErrorToast } from "../errors/index.ts";
import { DatasetMappingPreview } from "./dataset-mapping-preview.tsx";
import { DatasetSelector } from "./dataset-selector.tsx";
import { RowValuesMapping } from "./row-values-mapping.tsx";

/** Form values for dataset selection */
type FormValues = {
  datasetId: string;
};

/** The traces a bulk selection or a single trace is adding, blanks dropped. */
function traceIdsOf({
  selectedTraceIds,
  traceId,
}: {
  selectedTraceIds: string[] | string | undefined;
  traceId: string | undefined;
}): string[] {
  const selected = Array.isArray(selectedTraceIds) ? selectedTraceIds : [selectedTraceIds];
  return [...selected, traceId].filter((id): id is string => !!id);
}

/**
 * A cell as its column stores it. Anything but a `string` column holds JSON,
 * read back out of the string the editor holds; text that is not JSON stays text.
 */
function cellValue({ value, columnType }: { value: unknown; columnType: string | undefined }) {
  if (columnType === "string" || typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/** The selected rows as dataset entries, without the selection flag. */
function entriesToAdd({
  rows,
  columnTypes,
}: {
  rows: DatasetRecordEntry[];
  columnTypes: DatasetColumns | undefined;
}): DatasetRecordEntry[] {
  return rows.map(
    (row) =>
      Object.fromEntries(
        Object.entries(row)
          .filter(([key]) => key !== "selected")
          .map(([key, value]) => [
            key,
            cellValue({ value, columnType: columnTypes?.find((c) => c.name === key)?.type }),
          ]),
      ) as DatasetRecordEntry,
  );
}

const FORM_ID = "add-dataset-record-form";

function submitLabel({ rowCount, isReady }: { rowCount: number; isReady: boolean }): string {
  if (!isReady) return "Add  to dataset";
  return `Add ${rowCount} ${rowCount === 1 ? "row" : "rows"} to dataset`;
}

function toastAddedToDataset({
  projectSlug,
  datasetId,
}: {
  projectSlug: string | undefined;
  datasetId: string;
}) {
  toaster.create({
    title: "Successfully added to dataset",
    description: (
      <RoutedLink
        href={`/${projectSlug}/datasets/${datasetId}`}
        style={{ color: "inherit", textDecoration: "underline" }}
      >
        View the dataset
      </RoutedLink>
    ),
    type: "success",
  });
}

type EditedDataset = { id: string; name: string | null; columnTypes: DatasetColumns | null };

/** What the dataset editor opens on: the dataset to edit, or the columns the rows need. */
function datasetToSaveOf({
  dataset,
  rows,
}: {
  dataset: EditedDataset | undefined;
  rows: readonly DatasetRowValues[] | undefined;
}) {
  if (dataset) {
    return {
      datasetId: dataset.id,
      name: dataset.name ?? "",
      columnTypes: dataset.columnTypes ?? [],
    };
  }
  return rows && { columnTypes: columnsForRows(rows) };
}

/** The dataset handed rows were on when another drawer took this one's place. */
function heldDatasetIdOf(rows: readonly DatasetRowValues[] | undefined): string | undefined {
  const { draft } = useRowsToDatasetDraftStore.getState();
  return rows !== undefined && draft?.rows === rows ? draft.datasetId : undefined;
}

/** Said when the address names rows the page no longer holds, such as after a reload. */
function RowsGone() {
  return (
    <Alert.Root status="info" marginTop={4} data-testid="add-to-dataset-rows-gone">
      <Alert.Indicator />
      <Alert.Content>
        <Alert.Title>These rows are gone. Pick them again to add them.</Alert.Title>
      </Alert.Content>
    </Alert.Root>
  );
}

export function AddDatasetRecordDrawer(props: UiAddDatasetRecordDrawerProps) {
  const invalidateDatasets = useInvalidateDatasets();
  const { project } = useOrganizationTeamProject();
  const createDatasetRecord = useCreateDatasetRecord();
  // Leaving this drawer hands the reader back to whatever opened it, the
  // trace they were reading say, rather than clearing the page. Opened with
  // nothing underneath (a bulk selection, the end-of-queue hand-off), going
  // back closes the drawer outright.
  const { goBack, openDrawer } = useDrawer();

  const rows = props.isFromRows ? props.readRows?.() : undefined;

  // Selected Dataset ID - Local Storage
  const {
    selectedDataSetId: localStorageDatasetId,
    setSelectedDataSetId: setLocalStorageDatasetId,
    rememberCreatedDataset,
  } = useLocalStorageSelectedDataSetId();

  const {
    handleSubmit,
    reset,
    watch,
    formState: { errors },
    setValue,
  } = useForm<FormValues>({
    defaultValues: {
      datasetId: heldDatasetIdOf(rows) || props.datasetId || localStorageDatasetId,
    },
  });

  const datasetId = watch("datasetId");
  const datasets = useDatasets({ projectId: project?.id });

  const selectedDataset = datasets.data?.find((dataset) => dataset.id === datasetId);

  const traceIds = useMemo(
    () => traceIdsOf({ selectedTraceIds: props.selectedTraceIds, traceId: props.traceId }),
    [props.selectedTraceIds, props.traceId],
  );

  const handed = useRowsToDataset({
    rows,
    datasetId,
    columns: selectedDataset?.columnTypes ?? [],
  });

  // Fetch traces with spans data. Reviewer corrections apply here so a dataset
  // record carries exactly what the reviewer corrected.
  const tracesWithSpans = useTracesWithSpans({
    projectId: project?.id,
    traceIds,
    withEditOverlay: true,
  });

  // Dataset's editor is its own routed drawer: go there, and come back to the dataset it saved.
  const openDatasetEditor = (dataset?: EditedDataset) => {
    const datasetToSave = datasetToSaveOf({ dataset, rows });
    if (rows) handed.keep();
    openDrawer(AddOrEditDatasetRoutedDrawerToken, {
      ...(datasetToSave ? { datasetToSave } : {}),
      onSuccess: (saved) => {
        rememberCreatedDataset(saved.datasetId);
        handed.moveTo(saved.datasetId);
        invalidateDatasets();
      },
      onClose: goBack,
    });
  };

  const waitForFloatingLangy = useFloatingLangyAtOpen();

  const handleOnClose = () => {
    handed.clear();
    goBack();
    reset();
  };

  // State for editable row data
  const [editableRowData, setEditableRowData] = useState<DatasetRecordEntry[]>([]);
  const rowsToAdd = (rows ? handed.entries : editableRowData).filter((row) => row.selected);
  const columnTypes = selectedDataset?.columnTypes;

  const onSubmit: SubmitHandler<FormValues> = async (_data) => {
    if (!selectedDataset || !project) return;

    const entries = entriesToAdd({ rows: rowsToAdd, columnTypes });

    await createDatasetRecord.mutateAsync(
      {
        projectId: project.id ?? "",
        datasetId: datasetId,
        entries,
      },
      {
        onSuccess: () => {
          // Whoever opened the drawer gets told the records landed, so a flow
          // that led here can finish itself off.
          props.onSuccess?.();
          handed.clear();
          // The annotation queue's hand-off is the one flow whose next step
          // outlives this drawer: the walk is over, and the celebration it
          // crowns waits on the records actually landing.
          const session = useAnnotationQueueSessionStore.getState();
          if (session.active) session.noteHandoffAdded();
          goBack();
          toastAddedToDataset({ projectSlug: project?.slug, datasetId });
        },
        onError: (error) => {
          showErrorToast({
            error,
            fallbackTitle: "Failed to add to the dataset",
            description: "Please check if the rows were not already inserted in the dataset",
          });
        },
      },
    );

    // We do this here since if we do it before, or attempt to do keep the
    // datasetId in sync, it will force a re-render and the drawers will close.
    await setLocalStorageDatasetId(_data.datasetId);
  };

  // State for row data from dataset
  const [rowDataFromDataset, setRowDataFromDataset] = useState<DatasetRecordEntry[]>([]);

  // Update editable row data when dataset row data changes
  useEffect(() => {
    if (!rowDataFromDataset) return;

    setEditableRowData(rowDataFromDataset);
  }, [rowDataFromDataset]);

  const editorPortalRef = useRef<HTMLDivElement>(null);
  const isRead = rows !== undefined || !!tracesWithSpans.data;
  const submitDisabled = !selectedDataset || !isRead || rowsToAdd.length === 0;

  return (
    <Drawer
      open={true}
      onClose={handleOnClose}
      size="workspace"
      title="Add to Dataset"
      body="flush"
      preventScroll={true}
      companionMotion={waitForFloatingLangy ? "wait" : "follow"}
      // Escape while the floating cell editor is open only closes the editor (its own handler).
      closeOnEscape={() => !editorPortalRef.current?.querySelector("[data-floating-cell-editor]")}
      footerAppearance="raised"
      footerContent={
        <Button
          type="submit"
          form={FORM_ID}
          colorPalette="orange"
          variant="solid"
          marginTop={6}
          marginBottom={4}
          loading={createDatasetRecord.isPending}
          disabled={submitDisabled}
        >
          {submitLabel({
            rowCount: rowsToAdd.length,
            isReady: !!selectedDataset && isRead,
          })}
        </Button>
      }
    >
      <Box ref={editorPortalRef}>
        <form id={FORM_ID} onSubmit={(event) => void handleSubmit(onSubmit)(event)}>
          <VStack paddingX={6} paddingBottom={4}>
            <DatasetSelector
              isLoading={datasets.isLoading}
              isError={datasets.isError}
              datasets={datasets.data}
              localStorageDatasetId={datasetId}
              errors={errors}
              setValue={setValue}
              onCreateNew={() => openDatasetEditor()}
            />
            {props.isFromRows && !rows && <RowsGone />}
            {selectedDataset && rows && (
              <RowValuesMapping
                names={handed.names}
                columns={selectedDataset.columnTypes ?? []}
                columnValues={handed.columnValues}
                rowData={handed.entries}
                onPick={handed.pick}
                onEditColumns={() => openDatasetEditor(selectedDataset)}
                onRowDataChange={handed.change}
                editorPortalRef={editorPortalRef}
              />
            )}
            {selectedDataset && !props.isFromRows && (
              <DatasetMappingPreview
                traces={tracesWithSpans.data ?? []}
                columnTypes={selectedDataset.columnTypes}
                rowData={rowDataFromDataset}
                selectedDataset={selectedDataset}
                onEditColumns={() => openDatasetEditor(selectedDataset)}
                onRowDataChange={setRowDataFromDataset}
                editorPortalRef={editorPortalRef}
              />
            )}
          </VStack>
        </form>
      </Box>
    </Drawer>
  );
}
