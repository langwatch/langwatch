import { onUiStorageReaderChange, readerUiStorage } from "@langwatch/browser-host/storage";
import type { ColumnPickerProps } from "@langwatch/design-system/column-picker";
import { useEffect, useMemo, useState } from "react";

import {
  hiddenColumnsStorageKey,
  parseHiddenColumns,
  pruneHiddenColumns,
  setColumnHidden,
  visibleColumnsOf,
} from "../model/dataset-hidden-columns.ts";

const read = (key: string | undefined): string[] =>
  key ? parseHiddenColumns(readerUiStorage.getItem(key)) : [];

/**
 * The columns the reader hid on one dataset, remembered per project and dataset in the reader's
 * own UI storage. Re-read when the dataset changes; saved datasets only.
 */
export function useHiddenDatasetColumns({
  projectId,
  datasetId,
}: {
  projectId: string | undefined;
  datasetId: string | undefined;
}) {
  const key =
    projectId && datasetId ? hiddenColumnsStorageKey({ projectId, datasetId }) : undefined;
  const [state, setState] = useState(() => ({ key, hidden: read(key) }));
  // Re-read during render, not in an effect, so the old dataset's names never reach the new one.
  let current = state;
  if (state.key !== key) {
    current = { key, hidden: read(key) };
    setState(current);
  }

  // Another reader signing in while the grid stays open brings their own choice, never ours.
  useEffect(() => onUiStorageReaderChange(() => setState({ key, hidden: read(key) })), [key]);

  const write = (hidden: string[]) => {
    if (key) {
      if (hidden.length === 0) readerUiStorage.removeItem(key);
      else readerUiStorage.setItem(key, JSON.stringify(hidden));
    }
    setState({ key, hidden });
  };

  /** Forgets names the dataset no longer has, so a name added again later starts visible. */
  const prune = (columnNames: readonly string[]) => {
    const kept = pruneHiddenColumns({ hidden: current.hidden, columnNames });
    if (kept.length !== current.hidden.length) write(kept);
  };

  return { hidden: current.hidden, setHidden: write, prune };
}

type SettledColumns = { columnTypes?: unknown } | null | undefined;

/**
 * Which columns the grid draws, and the Columns menu's state: the reader's hidden names, the
 * rest of the dataset's columns, and the clean-up after a settled read drops a hidden column.
 */
export function useColumnVisibility<TColumn extends { name: string }>({
  enabled,
  projectId,
  datasetId,
  columns,
  data,
  holdingPreviousData,
  hasFailed,
  clearSelection,
}: {
  enabled: boolean;
  projectId: string | undefined;
  datasetId: string | undefined;
  columns: TColumn[];
  data: SettledColumns;
  holdingPreviousData: boolean;
  hasFailed: boolean;
  clearSelection: () => void;
}) {
  const { hidden, setHidden, prune } = useHiddenDatasetColumns({
    projectId,
    datasetId: enabled ? datasetId : undefined,
  });

  useEffect(() => {
    if (!enabled || !data || holdingPreviousData || hasFailed) return;
    const names = ((data.columnTypes ?? []) as { name: string }[]).map((column) => column.name);
    prune(names);
  }, [enabled, data, holdingPreviousData, hasFailed, prune]);

  // Memoised: the grid's column definitions rebuild when this changes, and a rebuild remounts
  // the headers (and any open filter form in them).
  const visibleColumns = useMemo(
    () => (enabled ? visibleColumnsOf({ columns, hidden }) : columns),
    [enabled, columns, hidden],
  );
  const hiddenCount = enabled ? columns.length - visibleColumns.length : 0;
  const onlyVisible = visibleColumns.length === 1 ? visibleColumns[0]?.name : undefined;

  const picker: ColumnPickerProps | undefined = !enabled
    ? undefined
    : {
        columns: columns.map((column) => ({
          value: column.name,
          label: column.name,
          visible: visibleColumns.some((shown) => shown.name === column.name),
          locked: column.name === onlyVisible,
        })),
        onVisibleChange: ({ value, visible }) => {
          // The key handler would swallow Space and Enter for a cell no longer drawn.
          clearSelection();
          setHidden(setColumnHidden({ hidden, name: value, isHidden: !visible }));
        },
      };

  return {
    hidden,
    visibleColumns,
    hiddenCount,
    picker,
    showAll: () => setHidden([]),
  };
}
