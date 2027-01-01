/**
 * Backtest: the unsaved online evaluation run on the past traces its query matched, a few requests
 * at a time so verdicts show as they come, or on a dataset's first rows with each variable read
 * from a picked column. Nothing is reported; each priced call is an EVALUATION_TEST cost row.
 */
import { datasetClient } from "@langwatch/dataset-client";
import type {
  OnlineEvaluationBacktestResult,
  OnlineEvaluationTestWindow,
  OnlineEvaluationTraceBacktestResult,
} from "@langwatch/evaluation-contract";
import { useRef, useState } from "react";

import {
  BACKTEST_ROW_LIMIT,
  type BacktestColumns,
  traceBacktestProgressOf,
  type TraceBacktestProgress,
} from "../model/online-evaluation-backtest.ts";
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
  | Readonly<{ status: "running" }>
  | Readonly<{ status: "done"; result: OnlineEvaluationBacktestResult }>
  | Readonly<{ status: "failed"; error: unknown }>;

/** One backtest: the draft, the dataset, each variable's column and the expected column. */
export type BacktestRequest = Readonly<{
  draft: StartInput;
  datasetId: string;
  columns: BacktestColumns;
  /** "" compares nothing. */
  expectedColumn: string;
}>;

function requestKeyOf(request: BacktestRequest): string {
  return JSON.stringify({ ...request, draft: testDraftOf(request.draft) });
}

export function useOnlineEvaluationBacktest({ projectId }: { projectId: string }) {
  const [run, setRun] = useState<BacktestRun>({ status: "idle" });
  // The request the shown run answered; a run for an older draft or older picks is not shown.
  const [ranFor, setRanFor] = useState<string | undefined>(undefined);
  const latest = useRef(0);
  const backtest = monitorApi.evaluations.backtestOnlineEvaluation.useMutation();

  const start = async (request: BacktestRequest) => {
    const attempt = ++latest.current;
    setRanFor(requestKeyOf(request));
    setRun({ status: "running" });
    try {
      const result = await backtest.mutateAsync({
        projectId,
        draft: testDraftOf(request.draft),
        datasetId: request.datasetId,
        columns: { ...request.columns },
        expectedColumn: request.expectedColumn === "" ? null : request.expectedColumn,
        limit: BACKTEST_ROW_LIMIT,
      });
      if (attempt === latest.current) setRun({ status: "done", result });
    } catch (error) {
      if (attempt === latest.current) setRun({ status: "failed", error });
    }
  };

  /** The run, or idle when the draft or the picks changed since it started. */
  const runFor = (request: BacktestRequest): BacktestRun =>
    ranFor === requestKeyOf(request) ? run : { status: "idle" };

  return { start, runFor };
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
  const draft = testDraftOf(request.draft);
  const { level, query, schedule, evaluatorType, mappings, settings, preconditions } = draft;
  const saved = draft.evaluatorId ? { evaluatorId: draft.evaluatorId } : {};
  return {
    projectId,
    level,
    query,
    ...(schedule ? { schedule } : {}),
    ...(mappings === undefined ? {} : { mapped: { evaluatorType, mappings, settings, ...saved } }),
    ...(preconditions ? { preconditions } : {}),
    window,
    limit,
  };
}

/**
 * Judges the rows a few requests at a time. Traces a failed request left out are counted in the
 * pane, so only a run with no answer at all fails.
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
}): Promise<OnlineEvaluationTraceBacktestResult[]> {
  const answers: OnlineEvaluationTraceBacktestResult[] = [];
  const errors: unknown[] = [];
  await runInRequests({
    rows,
    isCurrent,
    run: async (chunk) => {
      try {
        answers.push(await judge(chunk));
        onAnswer(answers);
      } catch (error) {
        errors.push(error);
      }
    },
  });
  if (answers.length === 0 && errors.length > 0) throw errors[0];
  return answers;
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
      limit: request.limit,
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
      const show = (status: "running" | "done", answers: OnlineEvaluationTraceBacktestResult[]) => {
        if (isCurrent()) setRun({ status, result: traceBacktestProgressOf({ listing, answers }) });
      };
      show("running", []);
      const answers = await judgedRowsOf({
        rows: traces,
        isCurrent,
        judge: (rows) => judge(request, rows),
        onAnswer: (soFar) => show("running", soFar),
      });
      show("done", answers);
    } catch (error) {
      if (isCurrent()) setRun({ status: "failed", error });
    }
  };

  /** The run, or idle when the draft, the range or the count changed since it started. */
  const runFor = (request: TraceBacktestRequest): TraceBacktestRun =>
    ranFor === traceRequestKeyOf(request) ? run : { status: "idle" };

  return { start, runFor };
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
