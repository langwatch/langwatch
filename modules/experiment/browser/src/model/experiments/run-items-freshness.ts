export type RunTimestamps = { updatedAt?: unknown; finishedAt?: unknown; stoppedAt?: unknown };

/** Changes whenever the run is touched, finished or stopped. */
export function runStampOf(timestamps: RunTimestamps | undefined): string | undefined {
  if (!timestamps) return undefined;
  return [timestamps.updatedAt, timestamps.finishedAt, timestamps.stoppedAt].join(":");
}

export const hasEnded = (timestamps: RunTimestamps | undefined) =>
  timestamps?.finishedAt != null || timestamps?.stoppedAt != null;

/** True when `items` show an earlier state of the run than `runs`; newer items are not behind. */
export function itemsOlderThanRuns({
  items,
  runs,
}: {
  items: RunTimestamps | undefined;
  runs: RunTimestamps | undefined;
}): boolean {
  if (!items || !runs) return false;
  if (typeof items.updatedAt === "number" && typeof runs.updatedAt === "number") {
    if (items.updatedAt < runs.updatedAt) return true;
  }
  return hasEnded(runs) && !hasEnded(items);
}
