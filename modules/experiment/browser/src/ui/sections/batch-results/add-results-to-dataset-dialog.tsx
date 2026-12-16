/**
 * After a dataset is picked: which result column fills each of its columns, matched by name to
 * start with, then the rows are added.
 */
import { Dialog } from "@langwatch/design-system/dialog";
import { HStack, NativeSelect, Text, VStack } from "@langwatch/design-system/primitives";
import { toaster } from "@langwatch/design-system/toaster";
import { useState } from "react";

import type { PickedDataset } from "../../../behavior/batch-evaluation-results/use-results-dataset-export.ts";
import {
  autoMapColumns,
  recordsForDataset,
  type ResultDatasetExport,
} from "../../../model/batch-evaluation-results.dataset-export.ts";

type AddResultsToDatasetDialogProps = {
  dataset: PickedDataset;
  exported: ResultDatasetExport;
  onAdd: (input: { datasetId: string; records: Record<string, unknown>[] }) => Promise<void>;
  onClose: () => void;
};

const rowsText = (count: number) => `${count} ${count === 1 ? "row" : "rows"}`;

export const AddResultsToDatasetDialog = ({
  dataset,
  exported,
  onAdd,
  onClose,
}: AddResultsToDatasetDialogProps) => {
  const [mapping, setMapping] = useState(() =>
    autoMapColumns({ datasetColumns: dataset.columnTypes, resultColumns: exported.columns }),
  );
  const [busy, setBusy] = useState(false);
  const [nothingMapped, setNothingMapped] = useState(false);
  const mappedCount = Object.values(mapping).filter(Boolean).length;

  const add = async () => {
    if (mappedCount === 0) {
      setNothingMapped(true);
      return;
    }
    setBusy(true);
    try {
      await onAdd({
        datasetId: dataset.datasetId,
        records: recordsForDataset({
          records: exported.records,
          mapping,
          columnTypes: dataset.columnTypes,
        }),
      });
      toaster.create({
        title: `Added ${rowsText(exported.records.length)} to ${dataset.name}`,
        type: "success",
      });
      onClose();
    } catch {
      toaster.create({
        title: `Couldn't add the rows to ${dataset.name}`,
        description: "Nothing was added. Try again.",
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Add ${rowsText(exported.records.length)} to ${dataset.name}`}
      description="Pick the result column that fills each dataset column."
      size="md"
      busy={busy}
      data-testid="add-results-to-dataset-dialog"
      primaryAction={{
        label: `Add ${rowsText(exported.records.length)}`,
        onClick: () => void add(),
        loading: busy,
        "data-testid": "add-results-to-dataset-confirm",
      }}
    >
      <VStack align="stretch" gap={2}>
        {dataset.columnTypes.map((column) => (
          <HStack key={column.name} gap={3}>
            <Text textStyle="sm" flex={1} truncate title={column.name}>
              {column.name}
            </Text>
            <NativeSelect.Root size="sm" flex={1}>
              <NativeSelect.Field
                aria-label={`Result column for ${column.name}`}
                value={mapping[column.name] ?? ""}
                onChange={(e) => setMapping((prev) => ({ ...prev, [column.name]: e.target.value }))}
              >
                <option value="">Leave empty</option>
                {exported.columns.map((result) => (
                  <option key={result.name} value={result.name}>
                    {result.name}
                  </option>
                ))}
              </NativeSelect.Field>
              <NativeSelect.Indicator />
            </NativeSelect.Root>
          </HStack>
        ))}
        {nothingMapped && mappedCount === 0 && (
          <Text textStyle="sm" color="red.fg" role="alert">
            Pick a result column for at least one dataset column.
          </Text>
        )}
      </VStack>
    </Dialog>
  );
};
