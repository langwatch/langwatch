/**
 * The rows handed to "Add to Dataset" as entries of the picked dataset, with what the member
 * mapped, changed and deselected.
 * @see modules/trace/specs/add-rows-to-dataset.feature
 */
import type { DatasetColumns, DatasetRecordEntry } from "@langwatch/dataset-contract";
import { nowInstant } from "@langwatch/time";
import type { DatasetRowValues } from "@langwatch/trace-client";
import { useState } from "react";

import { columnValuesOf, entriesOfRows, valueNamesOf } from "../model/dataset/row-values.ts";
import { useRowsToDatasetDraftStore } from "./rows-to-dataset-draft.store.ts";

const NO_ROWS: readonly DatasetRowValues[] = [];

export function useRowsToDataset({
  rows = NO_ROWS,
  datasetId,
  columns,
}: {
  rows: readonly DatasetRowValues[] | undefined;
  datasetId: string;
  columns: DatasetColumns;
}) {
  const [now] = useState(() => nowInstant().epochMilliseconds);
  const { draft, hold, moveTo, clear } = useRowsToDatasetDraftStore();
  const held = draft?.rows === rows ? draft : undefined;
  const picks = held?.picks ?? {};
  const names = valueNamesOf(rows);
  const columnValues = columnValuesOf({ columns, names, picks });
  const entries = entriesOfRows({ rows, columnValues, held, now });
  const current = { rows, datasetId, picks, filled: columnValues, entries };
  return {
    names,
    columnValues,
    entries,
    pick: ({ column, name }: { column: string; name: string }) =>
      hold({ ...current, picks: { ...picks, [column]: name } }),
    change: (changed: readonly DatasetRecordEntry[]) => hold({ ...current, entries: changed }),
    /** Keeps the rows as they are while another drawer takes this one's place. */
    keep: () => hold(current),
    moveTo,
    clear,
  };
}
