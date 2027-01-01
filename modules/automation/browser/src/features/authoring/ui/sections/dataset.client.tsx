import type { DatasetActionParams, SavedTriggerRow } from "@langwatch/automation-contract";
import { Text, VStack } from "@langwatch/design-system/primitives";
import { Database } from "lucide-react";
import { useEffect } from "react";

import { useProjectDatasets } from "../../../../behavior/use-automation-reads.ts";
import { useAutomationHost } from "../../../../model/automation-host.ts";
import type {
  ClientDef,
  ConfigFormProps,
  SummaryIdentity,
} from "../../../../model/provider-types.ts";
import { keepDraftOnSubFlowReturn, announceSubFlowDeparture } from "../../behavior/sub-flow.ts";
import {
  columnsOf,
  deriveMappingFromColumns,
  hasMapping,
  metadataFallbackColumns,
} from "../../model/dataset-mapping.ts";
import type { DatasetMapping, DatasetSlice } from "../../model/dataset-slice.ts";
import { DatasetSelector } from "../blocks/dataset-selector.tsx";
import { DatasetMappingEditor } from "./dataset-mapping-editor.tsx";

const EMPTY_MAPPING: DatasetMapping = { mapping: {}, expansions: [] };

function initialSlice(): DatasetSlice {
  return { datasetId: "", mapping: EMPTY_MAPPING };
}

function isComplete(slice: DatasetSlice): boolean {
  return slice.datasetId.length > 0 && hasMapping(slice.mapping);
}

function summary(slice: DatasetSlice, identity: SummaryIdentity): string {
  const name = identity.name || "(unnamed)";
  if (!slice.datasetId) return `${name} → dataset (not chosen)`;
  return slice.namedDataset?.id === slice.datasetId
    ? `${name} → dataset ${slice.namedDataset.name}`
    : `${name} → a dataset`;
}

function fromTriggerRow(row: SavedTriggerRow): DatasetSlice {
  const params = (row.actionParams ?? {}) as Partial<DatasetActionParams> & {
    datasetMapping?: DatasetMapping;
  };
  return {
    datasetId: typeof params.datasetId === "string" ? params.datasetId : "",
    mapping:
      params.datasetMapping &&
      typeof params.datasetMapping === "object" &&
      "mapping" in params.datasetMapping
        ? params.datasetMapping
        : EMPTY_MAPPING,
  };
}

function toActionParams(slice: DatasetSlice): DatasetActionParams {
  return {
    datasetId: slice.datasetId,
    datasetMapping: slice.mapping,
  };
}

function DatasetConfigForm({ slice, onChange, ctx }: ConfigFormProps<DatasetSlice>) {
  const datasets = useProjectDatasets({ projectId: ctx.projectId });
  const host = useAutomationHost();
  const fallbacks = metadataFallbackColumns(slice.mapping);
  // Picking a dataset derives a default column mapping from its columns, so
  // the saved trigger never writes blank rows; the editor below refines it.
  const selectDataset = (datasetId: string) => {
    const dataset = datasets.data?.find((d) => d.id === datasetId);
    onChange({
      ...slice,
      datasetId,
      mapping: deriveMappingFromColumns(columnsOf(dataset)),
    });
  };

  // Backfill a default mapping for a row that already has a dataset but no
  // mapping yet (a legacy/blank trigger opened for edit) once the dataset list
  // loads, so saving it can't re-persist the empty mapping.
  useEffect(() => {
    if (!slice.datasetId || hasMapping(slice.mapping)) return;
    const dataset = datasets.data?.find((d) => d.id === slice.datasetId);
    if (!dataset) return;
    const derived = deriveMappingFromColumns(columnsOf(dataset));
    if (!hasMapping(derived)) return;
    onChange({ ...slice, mapping: derived });
    // onChange / slice are stable enough for this one-shot backfill; re-running
    // on the relevant inputs is sufficient and idempotent (guarded above).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [slice.datasetId, slice.mapping, datasets.data]);

  return (
    <VStack align="stretch" gap={3}>
      <DatasetSelector
        datasets={datasets.data}
        isLoading={datasets.isLoading}
        isError={datasets.isError}
        value={slice.datasetId}
        onChange={selectDataset}
        onCreateNew={createDataset}
      />
      {slice.datasetId && hasMapping(slice.mapping) ? (
        <VStack align="stretch" gap={2}>
          <Text color="fg.muted" textStyle="xs">
            Each column is filled from the trace field chosen for it. Columns start matched by name;
            change any of them here, and the mapping is saved with the automation.
          </Text>
          <DatasetMappingEditor
            key={slice.datasetId}
            columns={columnsOf(datasets.data?.find((d) => d.id === slice.datasetId)).map(
              (column) => column.name,
            )}
            mapping={slice.mapping}
            onMappingChange={(mapping) => onChange({ ...slice, mapping })}
          />
          {fallbacks.length > 0 ? (
            <Text color="orange.fg" textStyle="xs" data-testid="metadata-fallback">
              Filled from the trace metadata key with the same name: {fallbacks.join(", ")}. A trace
              without that key leaves the column empty, so pick the field it should come from.
            </Text>
          ) : null}
        </VStack>
      ) : null}
    </VStack>
  );

  /** Hands over to the dataset drawer and comes back. `returned` runs on both
   *  endings, so an ending without a created dataset puts the previous target
   *  back rather than leaving the section silently incomplete. */
  function createDataset() {
    const previousDatasetId = slice.datasetId;
    let hasCreatedDataset = false;

    announceSubFlowDeparture();
    host.createDataset({
      created: ({ datasetId, columnTypes }) => {
        hasCreatedDataset = true;
        void datasets.refetch();
        onChange({
          ...slice,
          datasetId,
          mapping: deriveMappingFromColumns(columnTypes),
        });
      },
      returned: () => {
        if (!hasCreatedDataset && previousDatasetId) {
          onChange({ ...slice, datasetId: previousDatasetId });
        }
        keepDraftOnSubFlowReturn();
      },
    });
  }
}

const client: ClientDef<DatasetSlice> = {
  Icon: Database,
  initialSlice,
  isComplete,
  summary,
  fromTriggerRow,
  toActionParams,
  ConfigForm: DatasetConfigForm,
};

export default client;
