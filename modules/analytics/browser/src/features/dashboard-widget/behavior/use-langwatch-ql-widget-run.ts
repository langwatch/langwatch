/**
 * The dashboard widget's request orchestration: when to run a saved chart, and which settled
 * response the card may draw. Nothing orders responses, so each request takes the next
 * sequence number; only a resolution carrying the latest one is kept, so a straggler is dropped.
 */

import type { LangWatchQLGranularityStep } from "@langwatch/analytics-contract";
import { readHandledError } from "@langwatch/handled-error/read-handled-error";
import { useEffect, useRef, useState } from "react";

import { analyticsApi } from "../../../behavior/analytics-api.ts";
import {
  nextMemoryRefusals,
  widgetRefreshPaused,
} from "../../../model/dashboard-widget/widget-refresh-pause.ts";

export interface UseLangWatchQLWidgetRunInput {
  readonly chartId: string;
  readonly projectId: string;
  /** The saved chart definition has loaded; nothing runs before it has. */
  readonly isChartLoaded: boolean;
  /** Period start, epoch milliseconds. */
  readonly start: number;
  /** Period end, epoch milliseconds. */
  readonly end: number;
  /** The datapoint step to request — one of the offered steps. */
  readonly granularitySeconds: LangWatchQLGranularityStep;
  /**
   * The dashboard's last scheduled refresh (epoch ms). A new value re-runs
   * the chart even though nothing about the request itself changed.
   */
  readonly refreshedAt?: number;
  /** The dashboard refreshes on a schedule, so a chart refused for memory can pause. */
  readonly refreshing?: boolean;
}

export function useLangWatchQLWidgetRun({
  chartId,
  projectId,
  isChartLoaded,
  start,
  end,
  granularitySeconds,
  refreshedAt,
  refreshing = false,
}: UseLangWatchQLWidgetRunInput) {
  const run = analyticsApi.analytics.savedWorkbenchCharts.run.useMutation();
  const { mutate } = run;

  // Derived from the mutation rather than re-declared, so the widget cannot
  // drift from the shape the procedure actually returns.
  type RunResult = NonNullable<typeof run.data>;
  type Settled =
    | { readonly sequence: number; readonly result: RunResult }
    | { readonly sequence: number; readonly error: unknown };

  const lastRequest = useRef<string | null>(null);
  const issuedRequests = useRef(0);
  const [settled, setSettled] = useState<Settled | null>(null);

  const [retries, setRetries] = useState(0);
  const runKey = `${chartId}:${projectId}:${start}:${end}:${granularitySeconds}:${retries}`;
  const { paused, note } = useRunRefusalPause({ runKey, refreshing });
  const requestKey = `${runKey}:${refreshedAt ?? ""}`;

  useEffect(() => {
    if (!isChartLoaded || paused) return;
    if (lastRequest.current === requestKey) return;
    lastRequest.current = requestKey;

    issuedRequests.current += 1;
    const sequence = issuedRequests.current;

    const settle = (outcome: Settled) => {
      setSettled((current) => newerOutcome({ current, outcome }));
      if (sequence === issuedRequests.current) note({ runKey, outcome });
    };

    mutate(
      {
        id: chartId,
        projectId,
        timeWindow: { start, end },
        granularitySeconds,
        // The whole reason this surface differs from the workbench: the
        // widget does not own the period, so it asks the run to coarsen
        // rather than refuse. See the widget's module docblock.
        onBudgetOverflow: "coarsen",
      },
      {
        onSuccess: (data) => settle({ sequence, result: data }),
        onError: (error) => settle({ sequence, error }),
      },
    );
  }, [
    isChartLoaded,
    paused,
    note,
    requestKey,
    runKey,
    mutate,
    chartId,
    projectId,
    start,
    end,
    granularitySeconds,
  ]);

  return {
    result: settled !== null && "result" in settled ? settled.result : undefined,
    error: settled !== null && "error" in settled ? settled.error : undefined,
    /** Refused for memory on three refreshes in a row: the refresh clock no longer runs it. */
    refreshPaused: paused,
    /** Runs the chart now and starts its streak over. */
    retryNow: () => setRetries((count) => count + 1),
  };
}

/**
 * Strictly-newer rather than equal, so an outcome already on screen is never replaced by an older
 * one that resolved late.
 */
function newerOutcome<T extends { readonly sequence: number }>({
  current,
  outcome,
}: {
  current: T | null;
  outcome: T;
}): T {
  return current !== null && current.sequence > outcome.sequence ? current : outcome;
}

/** The failure's code, or null for an answer; an error no registry names counts as "unknown". */
function outcomeCode(outcome: { readonly error: unknown } | object): string | null {
  return "error" in outcome ? (readHandledError(outcome.error)?.code ?? "unknown") : null;
}

/**
 * The memory-refusal streak of one chart's runs. A new chart, period or step, or a Retry now (each
 * a new `runKey`), starts it over; refused three times in a row, the clock no longer runs it.
 */
function useRunRefusalPause({ runKey, refreshing }: { runKey: string; refreshing: boolean }) {
  const [streak, setStreak] = useState({ runKey, refusals: 0 });
  if (streak.runKey !== runKey) setStreak({ runKey, refusals: 0 });
  const refusals = streak.runKey === runKey ? streak.refusals : 0;

  /** Counts the latest run's outcome against the streak it belongs to. */
  const note = ({ runKey: ranWith, outcome }: { runKey: string; outcome: object }) => {
    const code = outcomeCode(outcome);
    setStreak((current) =>
      current.runKey === ranWith
        ? { runKey: ranWith, refusals: nextMemoryRefusals({ refusals: current.refusals, code }) }
        : current,
    );
  };

  return { paused: widgetRefreshPaused({ streaks: [refusals], refreshing }), note };
}
