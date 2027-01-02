import { useLayoutEffect, useState } from "react";

import { useExplorerStore } from "./explorer.store.ts";
import { freshSearchState, INITIAL_TIME_RANGE } from "./query.slice.ts";
import { useUIStore } from "./ui.store.ts";
import { DEFAULT_SORT, persistDrafts } from "./view.slice.ts";

/** The view a picker opens on: every trace, newest first, whatever the page was left on. */
const ALL_TRACES_LENS_ID = "all-traces";

/**
 * The Explorer's table, search and selection live in one store, so a picker over another page
 * uses that store for as long as it is open and puts back what the Trace Explorer had.
 * Returns whether the store is ready for the table to draw.
 * @see modules/trace/specs/trace-picker.feature
 */
export function useBorrowedExplorer({
  projectId,
  selectedTraceIds,
}: {
  projectId: string | undefined;
  selectedTraceIds: readonly string[];
}): boolean {
  const [isReady, setIsReady] = useState(false);

  useLayoutEffect(() => {
    if (!projectId) return;
    const { allLenses: _lenses, ...before } = useExplorerStore.getState();
    const { sidebarCollapsed, sidebarWidth, mobileExpandedOverride } = useUIStore.getState();
    openOnAllTraces({ projectId, selectedTraceIds });
    setIsReady(true);
    return () => {
      useExplorerStore.setState(before);
      persistDrafts(before.draftState);
      useUIStore.setState({ sidebarCollapsed, sidebarWidth, mobileExpandedOverride });
      useUIStore.getState().persistSidebarLayout();
    };
    // The selection only seeds the table: picking rows must not open it afresh.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  return isReady;
}

function openOnAllTraces({
  projectId,
  selectedTraceIds,
}: {
  projectId: string;
  selectedTraceIds: readonly string[];
}): void {
  const store = useExplorerStore.getState();
  store.setProject(projectId);
  store.selectLens(ALL_TRACES_LENS_ID, { persist: false });
  const { grouping, allLenses } = useExplorerStore.getState();
  const lens = allLenses.find((l) => l.id === ALL_TRACES_LENS_ID);
  useExplorerStore.setState({
    ...freshSearchState(""),
    ...(grouping === "flat"
      ? {}
      : { grouping: "flat", sort: DEFAULT_SORT, columnOrder: lens?.columns ?? [] }),
    timeRange: INITIAL_TIME_RANGE,
    debouncedTimeRange: INITIAL_TIME_RANGE,
    expandedRows: new Set<string>(),
    selection: { mode: "explicit", traceIds: new Set(selectedTraceIds) },
  });
}
