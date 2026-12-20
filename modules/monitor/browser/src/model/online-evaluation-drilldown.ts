/**
 * The trace explorer behind an online evaluation's results: every trace it judged in a window,
 * only the failed ones, or one chart point's bucket.
 * Spec: modules/monitor/specs/online-evaluation-results-screens.feature.
 */

import { escapeValue } from "@langwatch/trace-contract";

/** A verdict the explorer can narrow the judged traces to. */
export type DrilldownVerdict = "fail" | "error" | "skipped";

/** A result lands a little after its trace, so the trace time reaches back an hour by default. */
const TRACE_LEAD_MS = 60 * 60 * 1000;

export type ResultTracesHrefOf = (args: {
  start: number;
  end: number;
  verdict?: DrilldownVerdict;
}) => string;

/** `/<project>/traces#all-traces?q=(evaluator:<id> AND evaluatorVerdict:fail)&from&to`. */
export function resultTracesHrefOf({
  projectSlug,
  monitorId,
  start,
  end,
  verdict,
  leadMs = TRACE_LEAD_MS,
}: {
  projectSlug: string;
  monitorId: string;
  start: number;
  end: number;
  verdict?: DrilldownVerdict;
  /** How far before the window the traces may sit; a batch reads back over its whole span. */
  leadMs?: number;
}): string {
  const evaluator = `evaluator:${escapeValue(monitorId)}`;
  const params = new URLSearchParams({
    q: verdict ? `(${evaluator} AND evaluatorVerdict:${verdict})` : evaluator,
    from: String(start - leadMs),
    to: String(end),
  });
  return `/${projectSlug}/traces#all-traces?${params.toString()}`;
}

/** Where the bucket starting at `start` ends: the next bucket's start, or the window's end. */
export function bucketEndOf({
  starts,
  start,
  windowEnd,
}: {
  starts: readonly number[];
  start: number;
  windowEnd: number;
}): number {
  const next = starts.filter((candidate) => candidate > start).toSorted((a, b) => a - b)[0];
  return Math.min(next ?? windowEnd, windowEnd);
}
