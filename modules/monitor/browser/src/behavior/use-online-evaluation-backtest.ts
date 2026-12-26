/**
 * Backtest: the unsaved online evaluation run on the past traces its query matched, a few requests
 * at a time, or on a dataset's first rows, a page at a time, each variable read from a column.
 * Nothing is reported; each priced call is an EVALUATION_TEST cost row.
 */
import { datasetClient } from "@langwatch/dataset-client";
import type {
  OnlineEvaluationBacktestResult,
  OnlineEvaluationTestWindow,
  OnlineEvaluationTraceBacktestResult,
} from "@langwatch/evaluation-contract";
import { useRef, useState } from "react";

import {
  BACKTEST_PAGE_ROWS,
  type BacktestColumns,
  datasetBacktestProgressOf,
  type DatasetBacktestProgress,
  traceBacktestProgressOf,
  type TraceBacktestProgress,
} from "../model/online-evaluation-backtest.ts";
import { budgetSpentWordsOf } from "../model/online-evaluation-test-budget.ts";
import { monitorApi } from "./monitor-api.ts";
import {
  type ListedRowInput,
  runInRequests,
  selectionOf,
  type StartInput,
  testDraftOf,
} from "./use-online-evaluation-test.ts";

export type BacktestRun =
  | Readonly<{ status: "idle" }>
  /** `result` holds the verdicts so far; absent until the first page answers. */
  | Readonly<{ status: "running"; result?: DatasetBacktestProgress }>
  | Readonly<{ status: "done"; result: DatasetBacktestProgress }>
  | Readonly<{ status: "failed"; error: unknown }>;

/** One backtest: the draft, the dataset's rows, each variable's column and the expected column. */
export type BacktestRequest = Readonly<{
  draft: StartInput;
  datasetId: string;
  columns: BacktestColumns;
  /** "" compares nothing. */
  expectedColumn: string;
  /** The picked count: a run stays shown for it when the dataset's own count is read again. */
  limit: number;
}>;

function requestKeyOf(request: BacktestRequest): string {
  return JSON.stringify({ ...request, draft: testDraftOf(request.draft) });
}

/**
 * Judges the dataset's rows a page at a time, in order. The first page says how many rows there
 * are, so without it the run fails; a later page that fails is left out and counted in the pane.
 * A spent budget ends the run.
 */
async function judgedPagesOf({
  limit,
  isCurrent,
  judge,
  onAnswer,
}: {
  limit: number;
  isCurrent: () => boolean;
  judge: (
    page: Readonly<{ page: number; limit: number }>,
  ) => Promise<OnlineEvaluationBacktestResult>;
  onAnswer: (soFar: OnlineEvaluationBacktestResult[]) => void;
}): Promise<{ answers: OnlineEvaluationBacktestResult[]; stoppedBy?: unknown }> {
  const size = Math.min(limit, BACKTEST_PAGE_ROWS);
  const first = await judge({ page: 1, limit: size });
  const answers = [first];
  const pages = Math.ceil(Math.min(limit, first.rowCount) / size);
  for (let page = 2; page <= pages && isCurrent(); page++) {
    onAnswer(answers);
    try {
      answers.push(await judge({ page, limit: size }));
    } catch (error) {
      if (budgetSpentWordsOf(error) !== undefined) return { answers, stoppedBy: error };
    }
  }
  return { answers };
}

export function useOnlineEvaluationBacktest({ projectId }: { projectId: string }) {
  const [run, setRun] = useState<BacktestRun>({ status: "idle" });
  // The request the shown run answered; a run for an older draft or older picks is not shown.
  const [ranFor, setRanFor] = useState<string | undefined>(undefined);
  const latest = useRef(0);
  const backtest = monitorApi.evaluations.backtestOnlineEvaluation.useMutation();

  /** `limit` is how many rows the pane sized the run for: the picked count, or all there are. */
  const start = async (request: BacktestRequest, { limit }: { limit: number }) => {
    const attempt = ++latest.current;
    const isCurrent = () => attempt === latest.current;
    setRanFor(requestKeyOf(request));
    setRun({ status: "running" });
    try {
      const judged = await judgedPagesOf({
        limit,
        isCurrent,
        judge: (page) =>
          backtest.mutateAsync({
            projectId,
            draft: testDraftOf(request.draft),
            datasetId: request.datasetId,
            columns: { ...request.columns },
            expectedColumn: request.expectedColumn === "" ? null : request.expectedColumn,
            ...page,
          }),
        onAnswer: (answers) => {
          if (!isCurrent()) return;
          setRun({ status: "running", result: datasetBacktestProgressOf({ answers, limit }) });
        },
      });
      if (isCurrent()) {
        setRun({ status: "done", result: datasetBacktestProgressOf({ ...judged, limit }) });
      }
    } catch (error) {
      if (isCurrent()) setRun({ status: "failed", error });
    }
  };

  /** The run, or idle when the draft or the picks changed since it started. */
  const runFor = (request: BacktestRequest): BacktestRun =>
    ranFor === requestKeyOf(request) ? run : { status: "idle" };

  /** Forgets the run shown: a later background run takes its place. */
  const clear = () => {
    latest.current++;
    setRun({ status: "idle" });
  };

  return { start, runFor, clear };
}

export type TraceBacktestRun =
  | Readonly<{ status: "idle" }>
  /** `result` holds the verdicts so far; absent while the traces are being listed. */
  | Readonly<{ status: "running"; result?: TraceBacktestProgress }>
  | Readonly<{ status: "done"; result: TraceBacktestProgress }>
  | Readonly<{ status: "failed"; error: unknown }>;

/** One backtest on past traces: the draft, what it reads, and the saved evaluation if any. */
export type TraceBacktestRequest = Readonly<{
  draft: StartInput;
  window: OnlineEvaluationTestWindow;
  limit: number;
  /** The evaluation being edited, whose stored verdicts each one is compared with. */
  monitorId: string | undefined;
}>;

function traceRequestKeyOf(request: TraceBacktestRequest): string {
  return JSON.stringify({ ...request, draft: testDraftOf(request.draft) });
}

/** The read that lists the traces a run judges, the latest of the range first. */
function listInputOf({ projectId, request }: { projectId: string; request: TraceBacktestRequest }) {
  const { window, limit } = request;
  const { level, query, schedule, evaluatorType, mappings, settings, preconditions } = testDraftOf(
    request.draft,
  );
  return {
    projectId,
    level,
    query,
    ...(schedule ? { schedule } : {}),
    ...(mappings ? { mapped: { evaluatorType, mappings, settings } } : {}),
    ...(preconditions ? { preconditions } : {}),
    window,
    limit,
  };
}

/**
 * Judges the rows a few requests at a time. Traces a failed request left out are counted in the
 * pane, so only a run with no answer at all fails. A spent budget ends the run.
 */
async function judgedRowsOf({
  rows,
  isCurrent,
  judge,
  onAnswer,
}: {
  rows: readonly ListedRowInput[];
  isCurrent: () => boolean;
  judge: (rows: readonly ListedRowInput[]) => Promise<OnlineEvaluationTraceBacktestResult>;
  onAnswer: (soFar: OnlineEvaluationTraceBacktestResult[]) => void;
}): Promise<{ answers: OnlineEvaluationTraceBacktestResult[]; stoppedBy?: unknown }> {
  const answers: OnlineEvaluationTraceBacktestResult[] = [];
  const errors: unknown[] = [];
  let stoppedBy: unknown;
  await runInRequests({
    rows,
    isCurrent: () => stoppedBy === undefined && isCurrent(),
    run: async (chunk) => {
      try {
        answers.push(await judge(chunk));
        onAnswer(answers);
      } catch (error) {
        errors.push(error);
        if (budgetSpentWordsOf(error) !== undefined) stoppedBy = error;
      }
    },
  });
  if (answers.length === 0 && errors.length > 0) throw stoppedBy ?? errors[0];
  return stoppedBy === undefined ? { answers } : { answers, stoppedBy };
}

export function useOnlineEvaluationTraceBacktest({ projectId }: { projectId: string }) {
  const [run, setRun] = useState<TraceBacktestRun>({ status: "idle" });
  // The request the shown run answered; a run for an older draft or range is not shown.
  const [ranFor, setRanFor] = useState<string | undefined>(undefined);
  const latest = useRef(0);
  const backtest = monitorApi.evaluations.backtestOnlineEvaluationOnTraces.useMutation();
  const utils = monitorApi.useUtils();

  const list = (request: TraceBacktestRequest) =>
    utils.evaluations.previewOnlineEvaluationTest.fetch(listInputOf({ projectId, request }));
  const judge = (request: TraceBacktestRequest, rows: readonly ListedRowInput[]) =>
    backtest.mutateAsync({
      projectId,
      draft: testDraftOf(request.draft),
      window: request.window,
      limit: rows.length,
      ...selectionOf(rows),
      monitorId: request.monitorId ?? null,
    });

  const start = async (request: TraceBacktestRequest) => {
    const attempt = ++latest.current;
    const isCurrent = () => attempt === latest.current;
    setRanFor(traceRequestKeyOf(request));
    setRun({ status: "running" });
    try {
      const { traces, hasMore, cutToDays, checkedMatches } = await list(request);
      const listing = { traces, hasMore, cutToDays, checkedMatches };
      const show = (
        status: "running" | "done",
        judged: { answers: OnlineEvaluationTraceBacktestResult[]; stoppedBy?: unknown },
      ) => {
        if (isCurrent())
          setRun({ status, result: traceBacktestProgressOf({ listing, ...judged }) });
      };
      show("running", { answers: [] });
      const judged = await judgedRowsOf({
        rows: traces,
        isCurrent,
        judge: (rows) => judge(request, rows),
        onAnswer: (answers) => show("running", { answers }),
      });
      show("done", judged);
    } catch (error) {
      if (isCurrent()) setRun({ status: "failed", error });
    }
  };

  /** The run, or idle when the draft, the range or the count changed since it started. */
  const runFor = (request: TraceBacktestRequest): TraceBacktestRun =>
    ranFor === traceRequestKeyOf(request) ? run : { status: "idle" };

  /** Forgets the run shown: a later background run takes its place. */
  const clear = () => {
    latest.current++;
    setRun({ status: "idle" });
  };

  return { start, runFor, clear };
}

/** How many rows the picked dataset holds; undefined until it is known, or when it cannot be. */
export function useBacktestRowCount({
  projectId,
  datasetId,
}: {
  projectId: string;
  datasetId: string;
}): Readonly<{ rowCount: number | undefined; isLoading: boolean }> {
  const counts = datasetClient.dataset.recordCounts.useQuery(
    { projectId, datasetIds: [datasetId] },
    { enabled: datasetId !== "" },
  );
  return {
    rowCount: counts.data?.find((one) => one.datasetId === datasetId)?.recordCount,
    isLoading: counts.isLoading,
  };
}

/** One dataset a backtest may read, with its column names in order. */
export type BacktestDataset = Readonly<{ id: string; name: string; columns: readonly string[] }>;

/** The project's datasets, read through the dataset module's own client. */
export function useBacktestDatasets({ projectId }: { projectId: string }) {
  const query = datasetClient.dataset.getAll.useQuery({ projectId });
  const datasets: BacktestDataset[] = (query.data ?? []).map((dataset) => ({
    id: dataset.id,
    name: dataset.name,
    columns: dataset.columnTypes.map((column) => column.name),
  }));
  return {
    datasets,
    isLoading: query.isLoading,
    isError: query.isError,
    retry: () => void query.refetch(),
  };
}
