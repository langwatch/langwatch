/**
 * A backtest above 100 rows, which the worker judges in the background (ADR-284): started here,
 * read on the clock while it runs, found again after a reload, and stopped.
 */
import type {
  OnlineEvaluationBacktestRun,
  OnlineEvaluationBacktestRunStartInput,
} from "@langwatch/evaluation-contract";
import { nowInstant } from "@langwatch/time";
import { useState } from "react";

import { isBacktestActive } from "../model/online-evaluation-background-backtest.ts";
import { monitorApi } from "./monitor-api.ts";

const POLL_MS = 3000;
/** A started run is kept a moment after its start answers, so its first read is asked sooner. */
const FIRST_READ_MS = 1000;
/** A read that failed, or a start that took too long, is asked again at this slower pace. */
const SLOW_POLL_MS = 15_000;
/** A started run still not there after this long is no longer called starting. */
const STARTING_MS = 60_000;

/** What a background run is started with, beside the project and the evaluation. */
export type BackgroundBacktestInput = Omit<
  OnlineEvaluationBacktestRunStartInput,
  "projectId" | "monitorId"
>;
type Source = BackgroundBacktestInput["source"]["kind"];

export type BackgroundBacktest = Readonly<{
  /** The run to show: the one started here, else the evaluation's latest of the last day. */
  run: OnlineEvaluationBacktestRun | undefined;
  /** Until the run started here can be read, or its read failed or took too long. */
  isStarting: boolean;
  /** A started run that cannot be found after a minute. */
  isLate: boolean;
  /** Whether the last read of the run failed. */
  isUnread: boolean;
  retryRead: () => void;
  /** Why a start with exactly these picks was refused; undefined for any other. */
  startErrorFor: (input: BackgroundBacktestInput) => unknown;
  /** `onStarted` is called once the start is accepted, never when it is refused. */
  start: (input: BackgroundBacktestInput, onStarted: () => void) => void;
  /** Makes room for a short run of this source: an ended run and a refused start are left. */
  leave: (source: Source) => void;
  stop: () => void;
  isStopping: boolean;
  stopError: unknown;
  /** When the run was last read, which its rows are read up to. */
  readAt: number;
}>;

/** A run started here, and when its start was accepted. */
type Started = Readonly<{ id: string; at: number }>;

/** How soon to read the run again: until a started run is kept, then until it ends. */
function runPollMsOf({
  run,
  started,
  readAt,
  isFailed,
}: {
  run: OnlineEvaluationBacktestRun | null | undefined;
  started: Started | undefined;
  readAt: number;
  /** Whether the last read failed. */
  isFailed: boolean;
}): number | false {
  const isAwaited = run ? isBacktestActive(run) : started !== undefined;
  if (!isAwaited) return false;
  if (isFailed) return SLOW_POLL_MS;
  if (run) return POLL_MS;
  return isStartLate({ started, readAt }) ? SLOW_POLL_MS : FIRST_READ_MS;
}

/** Whether a run started here was still not there when it was last read, a minute on. */
function isStartLate({
  started,
  readAt,
}: {
  started: Started | undefined;
  readAt: number;
}): boolean {
  return started !== undefined && readAt - started.at > STARTING_MS;
}

/** Stops the run shown. A failed stop is about the run it was asked for, and shows on no other. */
function useBacktestStop({
  projectId,
  run,
  onStopped,
}: {
  projectId: string;
  run: OnlineEvaluationBacktestRun | undefined;
  onStopped: () => void;
}): Pick<BackgroundBacktest, "stop" | "isStopping" | "stopError"> {
  const [askedFor, setAskedFor] = useState<string | undefined>(undefined);
  const stopping = monitorApi.evaluations.stopOnlineEvaluationBacktestRun.useMutation({
    onSuccess: onStopped,
  });
  const isOfRun = run !== undefined && askedFor === run.backtestId;
  return {
    stop: () => {
      if (!run) return;
      setAskedFor(run.backtestId);
      stopping.mutate({ projectId, backtestId: run.backtestId });
    },
    isStopping: (isOfRun && stopping.isPending) || run?.status === "stopping",
    stopError: isOfRun ? (stopping.error ?? undefined) : undefined,
  };
}

export function useBackgroundBacktest({
  projectId,
  monitorId = null,
}: {
  projectId: string;
  /** The saved evaluation being edited; a new one finds only the member's own run. */
  monitorId?: string | null | undefined;
}): BackgroundBacktest {
  const [started, setStarted] = useState<Started | undefined>(undefined);
  /** The picks the last start was asked with, which its refusal is about. */
  const [askedFor, setAskedFor] = useState<string | undefined>(undefined);
  /** An ended run a later short run took the place of. */
  const [leftId, setLeftId] = useState<string | undefined>(undefined);
  const latest = monitorApi.evaluations.getOnlineEvaluationBacktestRun.useQuery(
    { projectId, monitorId, ...(started === undefined ? {} : { backtestId: started.id }) },
    {
      // The answer kept from before a run was started here must not hide that run on a reopening.
      refetchOnMount: "always",
      refetchInterval: ({ state }) =>
        runPollMsOf({
          run: state.data?.run,
          started,
          readAt: state.dataUpdatedAt,
          isFailed: state.status === "error",
        }),
    },
  );
  const starting = monitorApi.evaluations.startOnlineEvaluationBacktestRun.useMutation({
    onSuccess: ({ backtestId }) =>
      setStarted({ id: backtestId, at: nowInstant().epochMilliseconds }),
  });
  const found = latest.data?.run ?? undefined;
  const run = found?.backtestId === leftId ? undefined : found;
  const isAwaited = started !== undefined && found === undefined;
  const isUnread = latest.isError;
  const isLate = isAwaited && isStartLate({ started, readAt: latest.dataUpdatedAt });
  const stop = useBacktestStop({ projectId, run, onStopped: () => void latest.refetch() });
  return {
    run,
    isStarting: starting.isPending || (isAwaited && !isUnread && !isLate),
    isLate,
    isUnread,
    retryRead: () => void latest.refetch(),
    startErrorFor: (input) =>
      askedFor === JSON.stringify(input) ? (starting.error ?? undefined) : undefined,
    start: (input, onStarted) => {
      setAskedFor(JSON.stringify(input));
      starting.mutate({ ...input, projectId, monitorId }, { onSuccess: onStarted });
    },
    leave: (source) => {
      setAskedFor(undefined);
      if (run?.source === source && !isBacktestActive(run)) setLeftId(run.backtestId);
    },
    ...stop,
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
      refetchInterval: ({ state }) => {
        if (state.status === "error") return isActive && SLOW_POLL_MS;
        if (isActive) return POLL_MS;
        return state.dataUpdatedAt < readAt ? FIRST_READ_MS : false;
      },
    },
  );
}
