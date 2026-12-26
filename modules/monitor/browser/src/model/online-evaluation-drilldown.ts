/**
 * The trace explorer behind an online evaluation's results: every trace it judged in a window,
 * only the failed ones, or one chart point's bucket.
 * Spec: modules/monitor/specs/online-evaluation-results-screens.feature.
 */

import { buildFragment, EVALUATOR_RUN_AT_FIELD, escapeValue } from "@langwatch/trace-contract";

/** A verdict the explorer can narrow the judged traces to. */
export type DrilldownVerdict = "fail" | "error" | "skipped";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
/** The quiet period a conversation evaluation waits for when it names none. */
const DEFAULT_QUIET_MINUTES = 30;

export type ResultTracesHrefOf = (args: {
  start: number;
  end: number;
  verdict?: DrilldownVerdict;
}) => string;

/**
 * `/<project>/traces#all-traces?q=(evaluator:<id> AND evaluatorVerdict:fail)&from&to`. `leadMs`
 * widens the trace time only: the group's run-time bounds keep the results in `[start, end)`.
 */
export function resultTracesHrefOf({
  projectSlug,
  monitorId,
  start,
  end,
  verdict,
  condition,
  leadMs = 0,
}: {
  projectSlug: string;
  monitorId: string;
  start: number;
  end: number;
  verdict?: DrilldownVerdict;
  /** One more condition on the evaluator's results, such as `evaluatorLabel:Billing`. */
  condition?: string;
  /** How far before the window the judged traces may sit. */
  leadMs?: number;
}): string {
  const evaluator = `evaluator:${escapeValue(monitorId)}`;
  const runBounds =
    leadMs > 0 ? [`${EVALUATOR_RUN_AT_FIELD}:>=${start}`, `${EVALUATOR_RUN_AT_FIELD}:<${end}`] : [];
  const narrowing = [
    verdict ? `evaluatorVerdict:${verdict}` : null,
    condition ?? null,
    ...runBounds,
  ].filter((part): part is string => part !== null);
  const query = narrowing.length ? `(${[evaluator, ...narrowing].join(" AND ")})` : evaluator;
  const fragment = buildFragment("all-traces", {
    query,
    timeFrom: start - leadMs,
    timeTo: end,
  });
  return `/${projectSlug}/traces#${fragment}`;
}

/**
 * How long before its result a judged trace may sit: none for a trace evaluation, the quiet
 * period plus an hour for a conversation, and a batch's whole source span.
 */
export function traceLeadMsOf({
  level,
  batchSpanMs,
  quietMinutes,
  threadIdleTimeoutSeconds,
}: {
  level: string;
  batchSpanMs: number;
  quietMinutes: number | null | undefined;
  threadIdleTimeoutSeconds: number | null | undefined;
}): number {
  if (level === "batch") return batchSpanMs;
  if (level !== "conversation" && level !== "thread") return 0;
  const idleMinutes = threadIdleTimeoutSeconds ? Math.ceil(threadIdleTimeoutSeconds / 60) : null;
  return (quietMinutes ?? idleMinutes ?? DEFAULT_QUIET_MINUTES) * MINUTE_MS + HOUR_MS;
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
