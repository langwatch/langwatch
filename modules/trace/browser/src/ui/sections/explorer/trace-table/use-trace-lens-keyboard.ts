import { useDrawer, useDrawerParams } from "@langwatch/browser-host/drawer";
import type React from "react";
import { useCallback, useState } from "react";

import { useExplorerStore } from "../../../../behavior/explorer.store.ts";
import { useRowPick } from "../../../../behavior/explorer/trace-table/row-pick-context.ts";
import type { TraceListItem } from "../../../../behavior/explorer/types/trace.ts";
import { useOpenTraceDrawer } from "../../../../features/trace-drawer/behavior/use-open-trace-drawer.ts";

interface TraceLensKeyboard {
  selectedTraceId: string | null;
  focusedIndex: number;
  expandedTraceId: string | null;
  toggleTrace: (trace: TraceListItem) => void;
  togglePeek: (traceId: string) => void;
  handleKeyDown: (e: React.KeyboardEvent) => void;
}

export function useTraceLensKeyboard({ traces }: { traces: TraceListItem[] }): TraceLensKeyboard {
  const { closeDrawer, currentDrawer } = useDrawer();
  const params = useDrawerParams();
  const openTraceDrawer = useOpenTraceDrawer();
  const isPicking = useRowPick();
  const toggleSelected = useExplorerStore((s) => s.toggleSelected);
  const selectedTraceId = currentDrawer === "traceV2Details" ? (params.traceId ?? null) : null;

  const [focusedIndex, setFocusedIndex] = useState(-1);
  const [expandedTraceId, setExpandedTraceId] = useState<string | null>(null);

  const toggleTrace = useCallback(
    (trace: TraceListItem) => {
      if (isPicking) {
        toggleSelected(trace.traceId);
      } else if (selectedTraceId === trace.traceId) {
        closeDrawer();
      } else {
        openTraceDrawer(trace);
      }
    },
    [isPicking, toggleSelected, selectedTraceId, closeDrawer, openTraceDrawer],
  );

  const togglePeek = useCallback(
    (traceId: string) => setExpandedTraceId((prev) => (prev === traceId ? null : traceId)),
    [],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent) =>
      applyTraceLensKey({
        // A picker closes itself on Escape; the page behind it keeps its drawer.
        closeDrawer: isPicking ? () => undefined : closeDrawer,
        e,
        focusedIndex,
        setFocusedIndex,
        toggleTrace,
        togglePeek,
        traces,
      }),
    [isPicking, traces, focusedIndex, toggleTrace, togglePeek, closeDrawer],
  );

  return {
    selectedTraceId,
    focusedIndex,
    expandedTraceId,
    toggleTrace,
    togglePeek,
    handleKeyDown,
  };
}

/** Arrow keys move the focus, Escape closes, Enter opens and `p` peeks. */
function applyTraceLensKey({
  closeDrawer,
  e,
  focusedIndex,
  setFocusedIndex,
  toggleTrace,
  togglePeek,
  traces,
}: {
  closeDrawer: () => void;
  e: React.KeyboardEvent;
  focusedIndex: number;
  setFocusedIndex: (update: (index: number) => number) => void;
  toggleTrace: (trace: TraceListItem) => void;
  togglePeek: (traceId: string) => void;
  traces: TraceListItem[];
}): void {
  if (e.key === "ArrowDown") {
    e.preventDefault();
    setFocusedIndex((i) => Math.min(i + 1, traces.length - 1));
    return;
  }
  if (e.key === "ArrowUp") {
    e.preventDefault();
    setFocusedIndex((i) => Math.max(i - 1, 0));
    return;
  }
  if (e.key === "Escape") {
    closeDrawer();
    return;
  }
  const focused = traces[focusedIndex];
  if (!focused) return;
  if (e.key === "Enter") toggleTrace(focused);
  else if (e.key === "p") togglePeek(focused.traceId);
}
