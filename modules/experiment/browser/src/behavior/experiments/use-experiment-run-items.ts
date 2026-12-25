import { useEffect, useRef } from "react";

import {
  hasEnded,
  itemsOlderThanRuns,
  runStampOf,
  type RunTimestamps,
} from "../../model/experiments/run-items-freshness.ts";
import { LIVE_RUN_READ_META } from "../batch-evaluation-results/live-run-read.ts";
import { experimentApi } from "../experiment-api.ts";
import { RUNS_CACHE_MS } from "./use-experiment-list-runs.ts";
import { useMinuteClock } from "./use-minute-clock.ts";

const STORING_RESULTS_MS = 5 * 60 * 1000;

/** One run with its items, fetched when a row is opened: the per-target numbers come from it. */
export function useExperimentRunItems({
  projectId,
  experimentId,
  runId,
  timestamps,
}: {
  projectId: string;
  experimentId: string;
  runId: string | undefined;
  /** The list's timestamps of the run; items older than these are read again. */
  timestamps?: RunTimestamps;
}) {
  const stamp = runStampOf(timestamps);
  const query = experimentApi.experiments.getExperimentBatchEvaluationRun.useQuery(
    { projectId, experimentId, runId: runId ?? "" },
    {
      meta: LIVE_RUN_READ_META,
      enabled: !!runId,
      refetchOnWindowFocus: false,
      staleTime: RUNS_CACHE_MS,
      gcTime: RUNS_CACHE_MS,
      retry: false,
    },
  );
  // The cached answer itself is compared with the stamp, so a row reopened after its run
  // finished does not keep the half-done items. Asked once per stamp, so a mismatch cannot loop.
  const asked = useRef<string | undefined>(undefined);
  const { refetch } = query;
  // The finish marker can land before the last results are stored: the read says so, and the
  // result hints read it again as they land. A run that stays short for five minutes after it
  // finished, or one that was stopped, is drawn as stored.
  const nowMs = useMinuteClock();
  const finishedAt = timestamps?.finishedAt ?? query.data?.timestamps?.finishedAt;
  const storingResults =
    typeof finishedAt === "number" &&
    nowMs - finishedAt < STORING_RESULTS_MS &&
    query.data?.completeness.complete === false;
  const behindList =
    !!stamp && itemsOlderThanRuns({ items: query.data?.timestamps, runs: timestamps });
  useEffect(() => {
    if (!runId || !behindList || asked.current === stamp || query.fetchStatus === "fetching")
      return;
    asked.current = stamp;
    void refetch();
  }, [runId, behindList, stamp, refetch, query.fetchStatus]);
  // Only an ended run hides its older items: a live one keeps them drawn until newer ones land.
  // Items that no read has been asked for yet are behind too, before the effect runs.
  const itemsBehind =
    (behindList &&
      hasEnded(timestamps) &&
      ((!!runId && asked.current !== stamp) || query.fetchStatus === "fetching")) ||
    storingResults;
  // The items saw the run end before the list's runs did, so the row still reads Running.
  const endedBeforeRuns = hasEnded(query.data?.timestamps) && !!timestamps && !hasEnded(timestamps);
  return { ...query, itemsBehind, endedBeforeRuns };
}
