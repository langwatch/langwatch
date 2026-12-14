/**
 * One list query per open run, and optimistic writes that put the screen back when the server
 * refuses. A write the run has not stored yet is asked again a few times, a second apart.
 * @see modules/experiment/specs/experiment-result-feedback.feature
 */
import { showErrorToast } from "@langwatch/browser-host/errors";
import { readSlice } from "@langwatch/browser-host/global-store";
import { useSession } from "@langwatch/browser-host/session";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import { nowEpochMs } from "@langwatch/time";
import { WORKFLOW_HOST_SLICE, type WorkflowHostSlice } from "@langwatch/workflow-contract";
import { keepPreviousData } from "@tanstack/react-query";
import { type RefObject, useCallback, useMemo, useRef } from "react";

import {
  EMPTY_FEEDBACK_INDEX,
  type FeedbackCellRef,
  type FeedbackEntry,
  type FeedbackIndex,
  indexFeedback,
  isPendingEntry,
  PENDING_ID_PREFIX,
  RESULT_FEEDBACK_PERMISSION,
} from "../model/result-feedback.ts";
import { LIVE_RUN_READ_META } from "./batch-evaluation-results/live-run-read.ts";
import { experimentApi } from "./experiment-api.ts";

const NOT_STORED_RETRIES = 3;
const NOT_STORED_RETRY_DELAY_MS = 1000;

const useHostReader = readSlice<WorkflowHostSlice | null>({
  name: WORKFLOW_HOST_SLICE,
  absent: null,
});

/** Whether the reader may rate outputs; with no host published every control shows. */
export function useMayRateResults(): boolean {
  const host = useHostReader();
  return host?.hasPermission(RESULT_FEEDBACK_PERMISSION) ?? true;
}

export type RateRequest = Readonly<{
  cell: FeedbackCellRef;
  verdict: "up" | "down";
  comment: string | undefined;
}>;

export type ResultFeedbackHandle = Readonly<{
  /** Verdicts by cell; empty until the list answers. */
  index: FeedbackIndex;
  mayRate: boolean;
  /** Why the list could not be read, or null; verdicts already held stay shown meanwhile. */
  readError: unknown;
  /** Reads the list again. */
  retryRead: () => void;
  /** Resolves to whether the server kept the verdict. */
  rate: (request: RateRequest) => Promise<boolean>;
  remove: (entry: FeedbackEntry) => Promise<void>;
}>;

type ListInput = { projectId: string; experimentId: string; runId: string };

const isNotStored = (error: unknown): boolean =>
  readHandledError(error)?.code === "experiment_result_not_stored";

const withoutId = (entries: readonly FeedbackEntry[], id: string): FeedbackEntry[] =>
  entries.filter((entry) => entry.id !== id);

type ListUtils = ReturnType<typeof experimentApi.useUtils>["experiments"]["listResultFeedback"];

/**
 * Rewrites the cached list. A list not loaded yet starts from what is on screen (the previous
 * run's verdicts), so rating during a load does not blank the other verdicts.
 */
const rewrite = ({
  list,
  input,
  onScreen,
  change,
}: {
  list: ListUtils;
  input: ListInput;
  onScreen: RefObject<readonly FeedbackEntry[]>;
  change: (entries: FeedbackEntry[]) => FeedbackEntry[];
}) =>
  list.setData(input, (old) => ({
    entries: change(old ? old.entries : [...onScreen.current]),
    isTruncated: old?.isTruncated ?? false,
  }));

/** Whether an entry is the one a cell holds: by trace when it has one, else by row. */
function matchesCell({
  entry,
  cell,
  storedOnly,
}: {
  entry: FeedbackEntry;
  cell: FeedbackCellRef;
  storedOnly: boolean;
}): boolean {
  if (!cell.traceId) return !entry.traceId && entry.rowIndex === cell.rowIndex;
  // On the results page the cell's row is the run's row, so rows sharing a trace stay apart.
  return entry.traceId === cell.traceId && (!storedOnly || entry.rowIndex === cell.rowIndex);
}

/** What the screen shows while the server still has to confirm a verdict. */
const optimisticEntryOf = ({
  request,
  input,
  user,
  own,
}: {
  request: RateRequest;
  input: ListInput;
  user: { id: string; name?: string | null };
  own: FeedbackEntry | undefined;
}): FeedbackEntry => {
  const { cell, verdict, comment } = request;
  const now = nowEpochMs();
  return {
    id: own?.id ?? `${PENDING_ID_PREFIX}${cell.targetId}:${cell.rowIndex}`,
    rowIndex: cell.rowIndex,
    targetId: cell.targetId,
    traceId: cell.traceId ? cell.traceId : null,
    runId: input.runId,
    verdict,
    comment: comment === undefined ? (own?.comment ?? null) : comment.trim() || null,
    author: { id: user.id, name: user.name ?? null },
    createdAt: own?.createdAt ?? now,
    updatedAt: now,
    isStoredInRun: true,
    isOwn: true,
  };
};

/**
 * A write shown at once and put back if the server refuses: `apply` changes the cached list,
 * `settle` runs the call and returns what replaces it, and the list is read again either way.
 */
const writeOptimistically = async ({
  list,
  input,
  apply,
  settle,
  rollback,
  failureTitle,
  inFlight,
  pending,
  pendingWrite,
}: {
  list: ListUtils;
  input: ListInput;
  inFlight: RefObject<number>;
  pending: PendingWrites;
  pendingWrite: PendingWrite;
  apply: () => void;
  settle: () => Promise<void>;
  rollback: () => void;
  failureTitle: string;
}): Promise<boolean> => {
  await list.cancel(input);
  apply();
  const token = Symbol("feedback-write");
  pending.current.set(token, pendingWrite);
  inFlight.current += 1;
  try {
    await settle();
    return true;
  } catch (error) {
    rollback();
    showErrorToast({ error, fallbackTitle: failureTitle });
    return false;
  } finally {
    inFlight.current -= 1;
    pending.current.delete(token);
    // Only the last write to settle reads again, or a refetch would drop the ones still pending.
    // A verdict sits in every run that carries its output, so all of the experiment's lists go.
    if (inFlight.current === 0) {
      void list.invalidate({ projectId: input.projectId, experimentId: input.experimentId });
    }
  }
};

type ListInputOrNull = ListInput | null;

/** A write still waiting on the server: what it shows, and the entry it takes off the screen. */
type PendingWrite = Readonly<{ input: ListInput; shown?: FeedbackEntry; hiddenId?: string }>;
type PendingWrites = RefObject<Map<symbol, PendingWrite>>;

/**
 * Lays the writes still saving over a list read from the server, so a refetch cannot undo them.
 * Over another run's list only traced verdicts of the same experiment go, as in carriedEntriesOf.
 */
function withPendingWrites({
  entries,
  pending,
  input,
}: {
  entries: readonly FeedbackEntry[];
  pending: ReadonlyMap<symbol, PendingWrite>;
  input: ListInputOrNull;
}): readonly FeedbackEntry[] {
  if (pending.size === 0 || !input) return entries;
  let result = [...entries];
  for (const { shown, hiddenId, input: writeInput } of pending.values()) {
    const isSameRun = writeInput.runId === input.runId;
    const isSameExperiment =
      writeInput.projectId === input.projectId && writeInput.experimentId === input.experimentId;
    if (!isSameRun && !isSameExperiment) continue;
    if (hiddenId) result = withoutId(result, hiddenId);
    if (shown && (isSameRun || shown.traceId)) result = [shown, ...withoutId(result, shown.id)];
  }
  return result;
}

/** What a handle's writes need from the hook: the run's list and the entries on screen. */
type WriteContext = Readonly<{
  input: ListInputOrNull;
  onScreen: RefObject<readonly FeedbackEntry[]>;
  /** The tail of each cell's writes, so a rating and a removal on one cell run in order. */
  queues: RefObject<Map<string, Promise<unknown>>>;
  /** Whether each row stands alone (the results page), so a shared trace is told apart by row. */
  storedOnly: boolean;
  /** How many optimistic writes have not settled yet. */
  inFlight: RefObject<number>;
  /** Writes not yet confirmed, laid over every list read until they settle. */
  pending: PendingWrites;
}>;

/** Runs `task` after the earlier writes to the same cell, and records it as the new tail. */
function enqueue<T>({
  queues,
  key,
  task,
}: {
  queues: WriteContext["queues"];
  key: string;
  task: () => Promise<T>;
}): Promise<T> {
  const result = (queues.current.get(key) ?? Promise.resolve()).then(task);
  queues.current.set(
    key,
    result.catch(() => false),
  );
  return result;
}

/**
 * What stays on screen while another run's list loads: traced verdicts of the same experiment,
 * which are matched by their trace. A row-matched verdict belongs to its run and goes.
 */
function carriedEntriesOf({
  entries,
  isPlaceholder,
  from,
  to,
}: {
  entries: readonly FeedbackEntry[] | undefined;
  isPlaceholder: boolean;
  from: ListInput | null;
  to: ListInputOrNull;
}): readonly FeedbackEntry[] | undefined {
  if (!entries || !isPlaceholder) return entries;
  const isSameExperiment =
    from !== null &&
    to !== null &&
    from.projectId === to.projectId &&
    from.experimentId === to.experimentId;
  return isSameExperiment ? entries.filter((entry) => entry.traceId) : [];
}

/** The run's list of verdicts, indexed by cell; `onScreen` follows what the table shows. */
function useFeedbackIndex({
  input,
  storedOnly,
  onScreen,
  pending,
}: {
  input: ListInputOrNull;
  storedOnly: boolean;
  onScreen: { current: readonly FeedbackEntry[] };
  pending: PendingWrites;
}): { index: FeedbackIndex; readError: unknown; retryRead: () => void } {
  const query = experimentApi.experiments.listResultFeedback.useQuery(
    input ?? { projectId: "", experimentId: "", runId: "" },
    {
      enabled: input !== null,
      placeholderData: keepPreviousData,
      // Colleagues write too, and a cached list may be minutes old: read it on every mount.
      staleTime: 0,
      meta: LIVE_RUN_READ_META,
    },
  );
  const shownFor = useRef<ListInput | null>(null);
  if (input && query.data && !query.isPlaceholderData) shownFor.current = input;
  const carried = carriedEntriesOf({
    entries: query.data?.entries,
    isPlaceholder: query.isPlaceholderData,
    from: shownFor.current,
    to: input,
  });
  const entries =
    carried && pending.current.size > 0
      ? withPendingWrites({ entries: carried, pending: pending.current, input })
      : carried;
  onScreen.current = entries ?? [];
  const index = useMemo(
    () => (entries ? indexFeedback({ entries, storedOnly }) : EMPTY_FEEDBACK_INDEX),
    [entries, storedOnly],
  );
  const { refetch } = query;
  const retryRead = useCallback(() => void refetch(), [refetch]);
  return { index, readError: query.isError ? query.error : null, retryRead };
}

/** A traced cell is named by its trace, whatever row each side calls it; an untraced one by row. */
const cellKeyOf = ({
  cell,
  storedOnly,
}: {
  cell: { targetId: string; rowIndex: number; traceId?: string | null };
  storedOnly: boolean;
}): string => {
  if (!cell.traceId) return `${cell.targetId}:r:${cell.rowIndex}`;
  const row = storedOnly ? `:${cell.rowIndex}` : "";
  return `${cell.targetId}:t:${cell.traceId}${row}`;
};

/** Puts an entry in the list, replacing the one it was shown as and any with the same id. */
const withEntry = ({
  all,
  entry,
  replacing,
}: {
  all: readonly FeedbackEntry[];
  entry: FeedbackEntry;
  replacing: string;
}): FeedbackEntry[] => [entry, ...withoutId(withoutId(all, replacing), entry.id)];

type SetMutation = ReturnType<typeof experimentApi.experiments.setResultFeedback.useMutation>;

/** One rating, shown at once and put back if the server refuses; true when it was kept. */
async function rateCell({
  list,
  input,
  onScreen,
  user,
  request,
  setFeedback,
  storedOnly,
  inFlight,
  pending,
}: Omit<WriteContext, "queues"> & {
  input: ListInput;
  list: ListUtils;
  user: { id: string; name?: string | null };
  request: RateRequest;
  setFeedback: SetMutation;
}): Promise<boolean> {
  const { cell, verdict, comment } = request;
  const shown = list.getData(input)?.entries ?? onScreen.current;
  const own = shown.find(
    (entry) =>
      entry.isOwn && entry.targetId === cell.targetId && matchesCell({ entry, cell, storedOnly }),
  );
  const optimistic = optimisticEntryOf({ request, input, user, own });
  const change = (apply: (all: FeedbackEntry[]) => FeedbackEntry[]) =>
    rewrite({ list, input, onScreen, change: apply });
  return writeOptimistically({
    list,
    input,
    inFlight,
    pending,
    pendingWrite: { input, shown: optimistic },
    apply: () => change((all) => withEntry({ all, entry: optimistic, replacing: optimistic.id })),
    settle: async () => {
      const saved = await setFeedback.mutateAsync({
        ...input,
        rowIndex: cell.rowIndex,
        targetId: cell.targetId,
        traceId: cell.traceId ? cell.traceId : null,
        verdict,
        ...(comment === undefined ? {} : { comment }),
      });
      change((all) => withEntry({ all, entry: saved, replacing: optimistic.id }));
    },
    rollback: () => change((all) => [...withoutId(all, optimistic.id), ...(own ? [own] : [])]),
    failureTitle: "Couldn't save your feedback",
  });
}

/**
 * Saving a verdict: shown at once, asked again while the run has not stored the cell. Writes to
 * one cell run in order, so a later one sees the id the earlier one was given.
 */
function useRate({
  input,
  onScreen,
  queues,
  storedOnly,
  inFlight,
  pending,
}: WriteContext): ResultFeedbackHandle["rate"] {
  const { user } = useSession();
  const list = experimentApi.useUtils().experiments.listResultFeedback;
  const setFeedback = experimentApi.experiments.setResultFeedback.useMutation({
    retry: (failureCount, error) => failureCount < NOT_STORED_RETRIES && isNotStored(error),
    retryDelay: NOT_STORED_RETRY_DELAY_MS,
  });
  return useCallback(
    (request: RateRequest) => {
      if (!input || !user) return Promise.resolve(false);
      return enqueue({
        queues,
        key: cellKeyOf({ cell: request.cell, storedOnly }),
        task: () =>
          rateCell({
            list,
            input,
            onScreen,
            user,
            request,
            setFeedback,
            storedOnly,
            inFlight,
            pending,
          }),
      });
    },
    [input, onScreen, queues, user, list, setFeedback, storedOnly, inFlight, pending],
  );
}

/** Taking back one's own verdict. */
function useRemove({
  input,
  onScreen,
  queues,
  storedOnly,
  inFlight,
  pending,
}: WriteContext): ResultFeedbackHandle["remove"] {
  const list = experimentApi.useUtils().experiments.listResultFeedback;
  const removeFeedback = experimentApi.experiments.removeResultFeedback.useMutation();
  return useCallback(
    async (entry: FeedbackEntry) => {
      if (!input || isPendingEntry(entry)) return;
      await enqueue({
        queues,
        key: cellKeyOf({ cell: entry, storedOnly }),
        task: () =>
          writeOptimistically({
            list,
            input,
            inFlight,
            pending,
            pendingWrite: { input, hiddenId: entry.id },
            apply: () =>
              rewrite({ list, input, onScreen, change: (all) => withoutId(all, entry.id) }),
            settle: async () => {
              await removeFeedback.mutateAsync({
                projectId: input.projectId,
                experimentId: input.experimentId,
                id: entry.id,
              });
            },
            rollback: () =>
              rewrite({
                list,
                input,
                onScreen,
                change: (all) => [entry, ...withoutId(all, entry.id)],
              }),
            failureTitle: "Couldn't remove your feedback",
          }),
      });
    },
    [input, onScreen, queues, list, removeFeedback, storedOnly, inFlight, pending],
  );
}

/**
 * The list of one run's verdicts, and the writes that change it. Without a project, experiment
 * and run there is nothing to read and every handle call is a no-op. While the next run's list
 * loads, the previous traced verdicts stay (see carriedEntriesOf).
 */
export function useResultFeedback({
  projectId,
  experimentId,
  runId,
  storedOnly,
}: {
  projectId: string | undefined;
  experimentId: string | undefined;
  runId: string | undefined;
  /** The results page shows a verdict only once the run has stored the cell. */
  storedOnly: boolean;
}): ResultFeedbackHandle {
  const input: ListInputOrNull = useMemo(
    () => (projectId && experimentId && runId ? { projectId, experimentId, runId } : null),
    [projectId, experimentId, runId],
  );
  const onScreen = useRef<readonly FeedbackEntry[]>([]);
  const queues = useRef(new Map<string, Promise<unknown>>());
  const inFlight = useRef(0);
  const pending = useRef(new Map<symbol, PendingWrite>());
  const context = useMemo(
    () => ({ input, onScreen, queues, storedOnly, inFlight, pending }),
    [input, storedOnly],
  );
  const { index, readError, retryRead } = useFeedbackIndex({
    input,
    storedOnly,
    onScreen,
    pending,
  });
  return {
    index,
    readError,
    retryRead,
    mayRate: useMayRateResults() && input !== null,
    rate: useRate(context),
    remove: useRemove(context),
  };
}
