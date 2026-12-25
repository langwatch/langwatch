/**
 * A backtest above 100 rows, which the worker judges in the background (ADR-284): started here,
 * read on the clock while it runs, found again after a reload, and stopped.
 */
import type {
  OnlineEvaluationBacktestRun,
  OnlineEvaluationBacktestRunStartInput,
} from "@langwatch/evaluation-contract";
import { useState } from "react";

import { isBacktestActive } from "../model/online-evaluation-background-backtest.ts";
import { monitorApi } from "./monitor-api.ts";

const POLL_MS = 3000;
/** A started run is kept a moment after its start answers, so its first read is asked sooner. */
const FIRST_READ_MS = 1000;

export type BackgroundBacktest = Readonly<{
  /** The run to show: the one started here, else the evaluation's latest of the last day. */
  run: OnlineEvaluationBacktestRun | undefined;
  /** Until the run started here can be read. */
  isStarting: boolean;
  startError: unknown;
  start: (input: Omit<OnlineEvaluationBacktestRunStartInput, "projectId" | "monitorId">) => void;
  stop: () => void;
  isStopping: boolean;
  stopError: unknown;
  /** When the run was last read, which its rows are read up to. */
  readAt: number;
}>;

/** How soon to read the run again: until a started run is kept, then until it ends. */
function runPollMsOf({
  run,
  isStarted,
}: {
  run: OnlineEvaluationBacktestRun | null | undefined;
  isStarted: boolean;
}): number | false {
  if (!run) return isStarted ? FIRST_READ_MS : false;
  return isBacktestActive(run) ? POLL_MS : false;
}

export function useBackgroundBacktest({
  projectId,
  monitorId = null,
}: {
  projectId: string;
  /** The saved evaluation being edited; a new one finds only the member's own run. */
  monitorId?: string | null | undefined;
}): BackgroundBacktest {
  const [startedId, setStartedId] = useState<string | undefined>(undefined);
  // A new evaluation shows an earlier run only while it is active, and keeps it once it ends.
  const [seenActiveId, setSeenActiveId] = useState<string | undefined>(undefined);
  const latest = monitorApi.evaluations.getOnlineEvaluationBacktestRun.useQuery(
    { projectId, monitorId, ...(startedId === undefined ? {} : { backtestId: startedId }) },
    {
      // The answer kept from before a run was started here must not hide that run on a reopening.
      refetchOnMount: "always",
      refetchInterval: (query) =>
        runPollMsOf({ run: query.state.data?.run, isStarted: startedId !== undefined }),
    },
  );
  const starting = monitorApi.evaluations.startOnlineEvaluationBacktestRun.useMutation({
    onSuccess: ({ backtestId }) => setStartedId(backtestId),
  });
  const stopping = monitorApi.evaluations.stopOnlineEvaluationBacktestRun.useMutation({
    onSuccess: () => void latest.refetch(),
  });
  const found = latest.data?.run ?? undefined;
  if (isBacktestActive(found) && found?.backtestId !== seenActiveId) {
    setSeenActiveId(found?.backtestId);
  }
  const isShown =
    monitorId !== null || startedId !== undefined || found?.backtestId === seenActiveId;
  const run = isShown ? found : undefined;
  return {
    run,
    isStarting: starting.isPending || (startedId !== undefined && run === undefined),
    startError: starting.error ?? undefined,
    start: (input) => starting.mutate({ ...input, projectId, monitorId }),
    stop: () => {
      if (run) stopping.mutate({ projectId, backtestId: run.backtestId });
    },
    isStopping: stopping.isPending || run?.status === "stopping",
    stopError: stopping.error ?? undefined,
    readAt: latest.dataUpdatedAt,
  };
}

/** One page of a run's judged rows, read again while it runs and once after it ends. */
export function useBackgroundBacktestRows({
  projectId,
  background: { run, readAt },
  only,
  page,
}: {
  projectId: string;
  background: Pick<BackgroundBacktest, "run" | "readAt">;
  only: "all" | "disagrees";
  page: number;
}) {
  const isActive = isBacktestActive(run);
  return monitorApi.evaluations.listOnlineEvaluationBacktestRunRows.useQuery(
    { projectId, backtestId: run?.backtestId ?? "", only, page },
    {
      enabled: run !== undefined && run.judged > 0,
      refetchInterval: (query) => {
        if (isActive) return POLL_MS;
        return query.state.dataUpdatedAt < readAt ? FIRST_READ_MS : false;
      },
    },
  );
}
