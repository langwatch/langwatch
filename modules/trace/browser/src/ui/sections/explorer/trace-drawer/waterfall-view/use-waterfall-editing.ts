import type { SpanTreeNode, TraceEditOverlayPatch } from "@langwatch/trace-contract";
import { expandDeletedSpanIds } from "@langwatch/trace-contract";
import { useCallback, useMemo } from "react";

import { useTraceDrawer, getTraceDrawer } from "../../../../../behavior/trace-drawer.ts";
import type { SpanEditDraft } from "../../../../../features/trace-drawer/behavior/trace-edit.store.ts";
import {
  selectIsSpanDeleted,
  useTraceEditStore,
} from "../../../../../features/trace-drawer/behavior/trace-edit.store.ts";

const NO_DRAFT_NAMES: ReadonlyMap<string, string> = new Map();

/**
 * The name each row should read with while the correction is being written: what an
 * earlier correction renamed it to, with this session's rename on top. A deleted row
 * reads as captured; its rename comes back with it.
 */
function correctedNames({
  basePatch,
  spanDrafts,
  deletedSpanIds,
}: {
  basePatch: TraceEditOverlayPatch | null;
  spanDrafts: Record<string, SpanEditDraft>;
  deletedSpanIds: Set<string>;
}): ReadonlyMap<string, string> {
  const names = new Map<string, string>();
  for (const span of basePatch?.spans ?? []) {
    if (span.name != null) names.set(span.spanId, span.name);
  }
  for (const [spanId, draft] of Object.entries(spanDrafts)) {
    if (draft.name !== undefined) names.set(spanId, draft.name);
  }
  for (const spanId of deletedSpanIds) names.delete(spanId);
  return names;
}

/**
 * The waterfall's half of edit mode: which rows the correction removes, what the
 * reviewer has renamed so far, and how to remove a span or bring one back.
 */
export function useWaterfallEditing(spans: SpanTreeNode[]): {
  isEditing: boolean;
  deletedSpanIds: Set<string>;
  draftNames: ReadonlyMap<string, string>;
  toggleSpanDeleted: (spanId: string) => void;
} {
  const isEditing = useTraceDrawer((s) => s.isEditing);
  const clearSpan = useTraceDrawer((s) => s.clearSpan);
  const unpinSpan = useTraceDrawer((s) => s.unpinSpan);
  const basePatch = useTraceEditStore((s) => s.basePatch);
  const sessionDeleted = useTraceEditStore((s) => s.deletedSpanIds);
  const restoredSpanIds = useTraceEditStore((s) => s.restoredSpanIds);
  const spanDrafts = useTraceEditStore((s) => s.spanDrafts);

  const deletedSpanIds = useMemo(() => {
    if (!isEditing) return new Set<string>();
    const roots = spans
      .map((span) => span.spanId)
      .filter((spanId) =>
        selectIsSpanDeleted({ basePatch, deletedSpanIds: sessionDeleted, restoredSpanIds }, spanId),
      );
    return expandDeletedSpanIds({
      links: spans.map((span) => ({
        id: span.spanId,
        parentId: span.parentSpanId,
      })),
      deletedSpanIds: roots,
    });
  }, [isEditing, spans, basePatch, sessionDeleted, restoredSpanIds]);

  const draftNames = useMemo(
    () => (isEditing ? correctedNames({ basePatch, spanDrafts, deletedSpanIds }) : NO_DRAFT_NAMES),
    [isEditing, basePatch, spanDrafts, deletedSpanIds],
  );

  const toggleSpanDeleted = useCallback(
    (spanId: string) => {
      const store = useTraceEditStore.getState();
      const isDeleted = selectIsSpanDeleted(store, spanId);
      if (isDeleted) {
        store.restoreSpan(spanId);
        return;
      }
      store.deleteSpan(spanId);
      // A span the correction removes can no longer be inspected, so it stops
      // being the open detail and stops holding a tab.
      const drawer = getTraceDrawer();
      if (drawer.selectedSpanId === spanId) clearSpan();
      if (drawer.pinnedSpanIds.includes(spanId)) unpinSpan(spanId);
    },
    [clearSpan, unpinSpan],
  );

  return { isEditing, deletedSpanIds, draftNames, toggleSpanDeleted };
}
