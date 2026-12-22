/**
 * Backtest: the unsaved online evaluation run on the past traces its query matched, or on a
 * dataset's first rows with each variable read from a picked column. Nothing is reported; each
 * priced call is an EVALUATION_TEST cost row, as a test's are.
 */
import { datasetClient } from "@langwatch/dataset-client";
import type {
  OnlineEvaluationBacktestResult,
  OnlineEvaluationTraceBacktestResult,
} from "@langwatch/evaluation-contract";
import { useRef, useState } from "react";

import {
  BACKTEST_ROW_LIMIT,
  type BacktestColumns,
  type BacktestWindowDays,
} from "../model/online-evaluation-backtest.ts";
import { monitorApi } from "./monitor-api.ts";
import { type StartInput, testDraftOf } from "./use-online-evaluation-test.ts";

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
  | Readonly<{ status: "running" }>
  | Readonly<{ status: "done"; result: OnlineEvaluationTraceBacktestResult }>
  | Readonly<{ status: "failed"; error: unknown }>;

/** One backtest on past traces: the draft, the window, and the saved evaluation if any. */
export type TraceBacktestRequest = Readonly<{
  draft: StartInput;
  windowDays: BacktestWindowDays;
  /** The evaluation being edited, whose stored verdicts each one is compared with. */
  monitorId: string | undefined;
}>;

function traceRequestKeyOf(request: TraceBacktestRequest): string {
  return JSON.stringify({ ...request, draft: testDraftOf(request.draft) });
}

export function useOnlineEvaluationTraceBacktest({ projectId }: { projectId: string }) {
  const [run, setRun] = useState<TraceBacktestRun>({ status: "idle" });
  // The request the shown run answered; a run for an older draft or window is not shown.
  const [ranFor, setRanFor] = useState<string | undefined>(undefined);
  const latest = useRef(0);
  const backtest = monitorApi.evaluations.backtestOnlineEvaluationOnTraces.useMutation();

  const start = async (request: TraceBacktestRequest) => {
    const attempt = ++latest.current;
    setRanFor(traceRequestKeyOf(request));
    setRun({ status: "running" });
    try {
      const result = await backtest.mutateAsync({
        projectId,
        draft: testDraftOf(request.draft),
        windowDays: request.windowDays,
        limit: BACKTEST_ROW_LIMIT,
        monitorId: request.monitorId ?? null,
      });
      if (attempt === latest.current) setRun({ status: "done", result });
    } catch (error) {
      if (attempt === latest.current) setRun({ status: "failed", error });
    }
  };

  /** The run, or idle when the draft or the window changed since it started. */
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
