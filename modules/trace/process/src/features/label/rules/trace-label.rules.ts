import type { TracePlatformLabel } from "@langwatch/trace-contract";

/** One stored `trace_labels` row; the latest by `updatedAt` per (trace, label, source) wins. */
export type TraceLabelRow = Readonly<{
  tenantId: string;
  traceId: string;
  label: string;
  source: string;
  removed: boolean;
  updatedAt: number;
  /** The retention the row was stamped with, on a read; 0 keeps it for good. */
  retentionDays?: number;
}>;

/** The rows one write stores: each added label kept, each removed one taken off, for one source. */
export function buildTraceLabelRows(input: {
  tenantId: string;
  traceId: string;
  source: string;
  add: readonly string[];
  remove: readonly string[];
  now: number;
}): TraceLabelRow[] {
  const { tenantId, traceId, source, now } = input;
  const added = new Set(input.add);
  const removed = new Set(input.remove.filter((label) => !added.has(label)));
  const row = (label: string, isRemoved: boolean): TraceLabelRow => ({
    tenantId,
    traceId,
    label,
    source,
    removed: isRemoved,
    updatedAt: now,
  });
  return [
    ...[...added].map((label) => row(label, false)),
    ...[...removed].map((label) => row(label, true)),
  ];
}

/**
 * The retention a removal is stamped with: at least that of every stored row of the same label and
 * source, so an older add in another month never outlives the removal that took it off.
 */
export function deriveRemovalRetentionDays(input: {
  current: number;
  removals: readonly TraceLabelRow[];
  stored: readonly TraceLabelRow[];
}): number {
  const keys = new Set(input.removals.map((row) => `${row.label}\u0000${row.source}`));
  const superseded = input.stored
    .filter((row) => keys.has(`${row.label}\u0000${row.source}`))
    .map((row) => row.retentionDays ?? input.current);
  const all = [input.current, ...superseded];
  return all.includes(0) ? 0 : Math.max(...all);
}

/** The labels held now: the latest row of each (label, source), when it is not a removal. */
export function deriveCurrentTraceLabels(rows: readonly TraceLabelRow[]): TracePlatformLabel[] {
  const latest = new Map<string, TraceLabelRow>();
  for (const row of rows) {
    const key = `${row.label}\u0000${row.source}`;
    const held = latest.get(key);
    if (!held || row.updatedAt >= held.updatedAt) latest.set(key, row);
  }
  return [...latest.values()]
    .filter((row) => !row.removed)
    .map((row) => ({ label: row.label, source: row.source }))
    .toSorted((a, b) => a.label.localeCompare(b.label) || a.source.localeCompare(b.source));
}
