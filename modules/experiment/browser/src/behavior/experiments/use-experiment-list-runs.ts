import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MutableRefObject,
} from "react";

import { experimentApi } from "../experiment-api.ts";
import type { RunSlotQueue } from "./run-slot-queue.ts";

export const RUNS_CACHE_MS = 5 * 60 * 1000;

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
