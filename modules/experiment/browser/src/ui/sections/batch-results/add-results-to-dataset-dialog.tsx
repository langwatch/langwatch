/**
 * After a dataset is picked: which result column fills each of its columns, matched by name to
 * start with, then the rows are added.
 */
import { Dialog } from "@langwatch/design-system/dialog";
import { HStack, NativeSelect, Text, VStack } from "@langwatch/design-system/primitives";
import { toaster } from "@langwatch/design-system/toaster";
import { useState } from "react";

import {
  type DatasetEntry,
  type PickedDataset,
  RECORDS_PER_REQUEST,
  withRecordIds,
} from "../../../behavior/batch-evaluation-results/use-results-dataset-export.ts";
import {
  autoMapColumns,
  recordsForDataset,
  type ResultDatasetExport,
} from "../../../model/batch-evaluation-results.dataset-export.ts";

type AddResultsToDatasetDialogProps = {
  dataset: PickedDataset;
  exported: ResultDatasetExport;
  onAdd: (input: {
    datasetId: string;
    entries: DatasetEntry[];
    unconfirmedIds: string[];
    onSaved: (count: number) => void;
  }) => Promise<void>;
  onClose: () => void;
};

const rowsText = (count: number) => `${count} ${count === 1 ? "row" : "rows"}`;

type FailedAttempt = { entries: DatasetEntry[]; saved: number; unconfirmedIds: string[] };

/** The ids of the request that failed: the one after the rows confirmed saved. */
const unconfirmedIdsOf = ({ entries, saved }: { entries: DatasetEntry[]; saved: number }) =>
  entries.slice(saved, saved + RECORDS_PER_REQUEST).map((entry) => entry.id);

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
  // A failed add keeps what it sent: rows saved so far are not sent again, and the request that
  // failed is removed before the retry in case it was stored with its answer lost.
  const [failed, setFailed] = useState<FailedAttempt | null>(null);
  const partial = failed && failed.saved > 0 ? failed : null;
  const mappedCount = Object.values(mapping).filter(Boolean).length;
  const total = partial?.entries.length ?? exported.records.length;

  const add = async () => {
    if (busy) return;
    if (mappedCount === 0) {
      setNothingMapped(true);
      return;
    }
    const entries =
      partial?.entries ??
      withRecordIds(
        recordsForDataset({ records: exported.records, mapping, columnTypes: dataset.columnTypes }),
      );
    const before = partial?.saved ?? 0;
    let saved = before;
    setBusy(true);
    try {
      await onAdd({
        datasetId: dataset.datasetId,
        entries: entries.slice(before),
        unconfirmedIds: failed?.unconfirmedIds ?? [],
        onSaved: (count) => {
          saved = before + count;
        },
      });
      toaster.create({ title: `Added ${rowsText(total)} to ${dataset.name}`, type: "success" });
      onClose();
    } catch {
      // With no request through this time, the earlier unconfirmed ids may not be removed yet.
      const carried = saved === before ? (failed?.unconfirmedIds ?? []) : [];
      const unconfirmedIds = [...new Set([...carried, ...unconfirmedIdsOf({ entries, saved })])];
      setFailed({ entries, saved, unconfirmedIds });
      toaster.create({
        title: `Couldn't add the rows to ${dataset.name}`,
        description:
          saved > 0
            ? `${rowsText(saved)} of ${total} were added. Try again to add the rest.`
            : "Nothing was added. Try again.",
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };
  const remaining = total - (partial?.saved ?? 0);

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Add ${rowsText(total)} to ${dataset.name}`}
      description="Pick the result column that fills each dataset column."
      size="md"
      busy={busy}
      data-testid="add-results-to-dataset-dialog"
      primaryAction={{
        label: partial ? `Add the other ${rowsText(remaining)}` : `Add ${rowsText(total)}`,
        onClick: () => void add(),
        loading: busy,
        "data-testid": "add-results-to-dataset-confirm",
      }}
    >
      <VStack align="stretch" gap={2}>
        {partial && (
          <Text textStyle="sm" data-testid="add-results-partial">
            {`${rowsText(partial.saved)} of ${total} are already in ${dataset.name}. Adding again sends only the other ${rowsText(remaining)}.`}
          </Text>
        )}
        {dataset.columnTypes.map((column) => (
          <HStack key={column.name} gap={3}>
            <Text textStyle="sm" flex={1} truncate title={column.name}>
              {column.name}
            </Text>
            <NativeSelect.Root size="sm" flex={1} disabled={!!partial}>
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
