import type { ExperimentRun } from "@langwatch/experiment-contract";

type ListedTimestamps = {
  createdAt?: number | null;
  finishedAt?: number | null;
  stoppedAt?: number | null;
  updatedAt?: number | null;
};

type ListedRuns = {
  count: number;
  latestRun?: { timestamps?: ListedTimestamps | null } | null;
};

/** What the list says about the newest run, as one string: it changes when the run does. */
export function listStampOf(runsSummary: ListedRuns): string {
  const listed = runsSummary.latestRun?.timestamps;
  return [
    runsSummary.count,
    listed?.createdAt,
    listed?.finishedAt,
    listed?.stoppedAt,
    listed?.updatedAt,
  ]
    .map((part) => part ?? "")
    .join(":");
}

/**
 * Whether the cached runs are at least as new as what the list describes: no fewer runs, a newest
 * run that started no earlier, and, for the same run, one touched no earlier and already finished
 * or stopped when the list says so. Runs newer than the list count as fresh.
 */
export function runsAreFresh({
  runs,
  runsSummary,
}: {
  /** Oldest first. */
  runs: ExperimentRun[];
  runsSummary: ListedRuns;
}): boolean {
  if (runs.length === 0 || runs.length < runsSummary.count) return false;
  const newest = runs.at(-1)!.timestamps;
  const listed = runsSummary.latestRun?.timestamps;
  if (!listed) return true;
  if (listed.createdAt != null && newest.createdAt !== listed.createdAt) {
    return newest.createdAt > listed.createdAt;
  }
  if (listed.finishedAt != null && newest.finishedAt == null) return false;
  if (listed.stoppedAt != null && newest.stoppedAt == null) return false;
  return listed.updatedAt == null || (newest.updatedAt ?? 0) >= listed.updatedAt;
}
