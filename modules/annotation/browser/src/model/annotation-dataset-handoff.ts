/**
 * At most this many traces go to the add-to-dataset drawer in one go: their ids ride in the
 * address bar and the drawer reads each trace with its spans, so a long list would fail there.
 */
export const DATASET_HANDOFF_MAX_TRACES = 200;

/** The traces one hand-off takes, and the notice that says what was left out, if anything. */
export function datasetHandoff({ traceIds }: { traceIds: readonly string[] }): {
  traceIds: string[];
  leftOut?: { title: string; description: string };
} {
  const taken = traceIds.slice(0, DATASET_HANDOFF_MAX_TRACES);
  if (taken.length === traceIds.length) return { traceIds: taken };
  return {
    traceIds: taken,
    leftOut: {
      title: `Adding the first ${taken.length} of ${traceIds.length} traces`,
      description:
        "A dataset takes up to this many traces at a time. Narrow the date range or the queues to add the rest.",
    },
  };
}
