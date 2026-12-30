import type { ExperimentRun } from "@langwatch/experiment-contract";

import type { ListedRunsSummary } from "./experiment-list-row.ts";

export type RunStatus = "completed" | "stopped" | "running" | "none";

export const RUN_STATUS_LABELS: Record<Exclude<RunStatus, "none">, string> = {
  completed: "Finished",
  stopped: "Stopped",
  running: "Running",
};

/** How many targets the latest run recorded; undefined when it recorded none. */
export function targetCountOfRun({ run }: { run: ExperimentRun | undefined }): number | undefined {
  const count = run?.targets?.length ?? 0;
  return count > 0 ? count : undefined;
}

const RUNNING_WINDOW_MS = 5 * 60 * 1000;

/**
 * What the latest run's timestamps say: unfinished and recently touched means running; one
 * untouched for five minutes was cut off, which the experiment page calls Stopped.
 */
export function runStatusOf({
  runsSummary,
  nowMs,
}: {
  runsSummary: ListedRunsSummary;
  nowMs: number;
}): RunStatus {
  const timestamps = runsSummary.latestRun?.timestamps;
  if (timestamps?.finishedAt) return "completed";
  if (timestamps?.stoppedAt) return "stopped";
  if (runsSummary.count === 0) return "none";
  const touchedAt = timestamps?.updatedAt;
  if (!touchedAt) return "completed";
  return nowMs - touchedAt < RUNNING_WINDOW_MS ? "running" : "stopped";
}
