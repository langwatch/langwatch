import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MutableRefObject,
} from "react";

import type { WorkbenchDatasets } from "../../model/experiments/experiment-list-row.ts";
import { LIVE_RUN_READ_META } from "../batch-evaluation-results/live-run-read.ts";
import { experimentApi } from "../experiment-api.ts";
import type { RunSlotQueue } from "./run-slot-queue.ts";

const RUNS_CACHE_MS = 5 * 60 * 1000;

/**
 * Waits for a slot while `wanted`, and gives it back only when the row stops wanting one or goes
 * away. `urgent` and a new `round` just ask again: a row holding a slot keeps it mid-call.
 */
function useRunSlot({
  slots,
  id,
  wanted,
  urgent,
  round,
  callInFlight,
}: {
  slots: RunSlotQueue;
  id: string;
  wanted: boolean;
  urgent: boolean;
  round: number;
  /** Returns the call still on the wire, if any; read when the row goes away. */
  callInFlight: MutableRefObject<() => Promise<unknown> | undefined>;
}): { granted: boolean; queued: boolean } {
  const leaving = useRef(false);
  useEffect(() => {
    leaving.current = false;
    return () => {
      leaving.current = true;
    };
  }, []);
  const leavingCall = useCallback(
    () => (leaving.current ? callInFlight.current() : undefined),
    [callInFlight],
  );
  useEffect(() => {
    if (!wanted) return;
    return () => {
      // A row that goes away mid-call keeps its slot until the call ends: the fetch goes on.
      const pending = leavingCall();
      if (pending)
        void pending.then(
          () => slots.release(id),
          () => slots.release(id),
        );
      else slots.release(id);
    };
  }, [slots, id, wanted, leavingCall]);
  useEffect(() => {
    if (wanted) slots.request({ id, urgent });
  }, [slots, id, wanted, urgent, round]);
  const granted = useSyncExternalStore(
    slots.subscribe,
    () => slots.granted(id),
    () => false,
  );
  const queued = useSyncExternalStore(
    slots.subscribe,
    () => slots.queued(id),
    () => false,
  );
  return { granted, queued };
}

/**
 * Every run of one list row, without items. Every row waits for a slot, so at most the
 * limit are in flight; an open row (`urgent`) goes first. Cached five minutes; a failure
 * leaves the list's row. `requeue` sends a closed row back through the slots to fetch again.
 */
export function useExperimentListRuns({
  projectId,
  experimentId,
  enabled,
  urgent,
  slots,
}: {
  projectId: string;
  experimentId: string;
  enabled: boolean;
  /** The row is open: it goes to the head of the line. */
  urgent: boolean;
  slots: RunSlotQueue;
}) {
  const utils = experimentApi.useUtils();
  const [round, setRound] = useState(0);
  const callInFlight = useRef<() => Promise<unknown> | undefined>(() => undefined);
  const { granted, queued } = useRunSlot({
    slots,
    id: experimentId,
    wanted: enabled,
    urgent,
    round,
    callInFlight,
  });
  const query = experimentApi.experiments.getExperimentBatchEvaluationRuns.useQuery(
    { projectId, experimentId },
    {
      enabled: enabled && granted,
      refetchOnWindowFocus: false,
      staleTime: RUNS_CACHE_MS,
      gcTime: RUNS_CACHE_MS,
      retry: false,
    },
  );
  // A cached answer older than the cache time is "settled" at once but refetches right after, so
  // the slot is kept until nothing is being fetched.
  const settled = (query.isSuccess || query.isError) && query.fetchStatus === "idle";
  const behind = useRef(false);
  const requeue = useCallback(() => {
    // A call in flight is left alone (a second one would break the cap); it is redone once it ends.
    behind.current = true;
    setRound((current) => current + 1);
  }, []);
  const fetching = query.fetchStatus === "fetching";
  // fetch() on a query already in flight hands back that same call, so it can be waited on.
  callInFlight.current = () =>
    fetching
      ? utils.experiments.getExperimentBatchEvaluationRuns.fetch({ projectId, experimentId })
      : undefined;
  useEffect(() => {
    if (granted && settled && !behind.current) slots.release(experimentId);
  }, [granted, settled, slots, experimentId, round]);
  useEffect(() => {
    if (!behind.current || fetching) return;
    behind.current = false;
    void utils.experiments.getExperimentBatchEvaluationRuns.invalidate(
      { projectId, experimentId },
      undefined,
      { cancelRefetch: false },
    );
  }, [round, fetching, utils, projectId, experimentId]);
  // A call is on the wire, holds a slot or waits for one: an answer is still to come.
  const busy = query.isFetching || granted || queued;
  return { ...query, requeue, busy };
}

type RunTimestamps = { updatedAt?: unknown; finishedAt?: unknown; stoppedAt?: unknown };

/** Changes whenever the run is touched, finished or stopped. */
function runStampOf(timestamps: RunTimestamps | undefined): string | undefined {
  if (!timestamps) return undefined;
  return [timestamps.updatedAt, timestamps.finishedAt, timestamps.stoppedAt].join(":");
}

const hasEnded = (timestamps: RunTimestamps | undefined) =>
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
  // result hints read it again as they land. A stopped run is left as it is.
  const finished = timestamps?.finishedAt != null || query.data?.timestamps?.finishedAt != null;
  const storingResults = finished && query.data?.completeness.complete === false;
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

/**
 * The datasets a workbench experiment is set up with, read only while `enabled` (a row is open
 * and the list named none). Cached five minutes, so a closed row keeps the name it learned.
 */
export function useWorkbenchDatasets({
  projectId,
  experimentSlug,
  enabled,
}: {
  projectId: string;
  experimentSlug: string;
  enabled: boolean;
}): WorkbenchDatasets | undefined {
  const query = experimentApi.experiments.getEvaluationsV3BySlug.useQuery(
    { projectId, experimentSlug },
    {
      enabled,
      refetchOnWindowFocus: false,
      staleTime: RUNS_CACHE_MS,
      gcTime: RUNS_CACHE_MS,
      retry: false,
    },
  );
  return query.data?.workbenchState ?? undefined;
}

/**
 * Brings a row's cached runs up to what the list reports, once per change (its run count or its
 * newest run). The row goes back through the slots, at the head of the line when it is open.
 */
export function useRefetchWhenStale({
  active,
  stamp,
  requeue,
}: {
  /** The row's cached runs no longer match the list. */
  active: boolean;
  /** Identifies what the list says now: acts once per distinct stamp. */
  stamp: string;
  requeue: () => unknown;
}) {
  const handled = useRef<string | undefined>(undefined);
  const latest = useRef(requeue);
  latest.current = requeue;
  useEffect(() => {
    if (!active || handled.current === stamp) return;
    handled.current = stamp;
    void latest.current();
  }, [active, stamp]);
}

/**
 * While a row reads Running, asks for its runs again each minute (through the slots for a closed
 * row), so a run that is still going keeps its status and one that finished shows it. The tick
 * that turns Running into Stopped asks once more, so a run touched since is not shown Stopped.
 */
export function useRefreshWhileRunning({
  running,
  minute,
  requeue,
}: {
  running: boolean;
  /** Changes once a minute. */
  minute: number;
  requeue: () => unknown;
}) {
  const seen = useRef(minute);
  const wasRunning = useRef(running);
  const latest = useRef(requeue);
  latest.current = requeue;
  useEffect(() => {
    if (seen.current === minute) {
      wasRunning.current ||= running;
      return;
    }
    seen.current = minute;
    const ask = running || wasRunning.current;
    wasRunning.current = running;
    if (ask) void latest.current();
  }, [running, minute]);
}
