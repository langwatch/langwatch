/**
 * The page period as template queries bind it: only through the reserved
 * parameters (ADR-130), so a stored widget follows the board's period and grain.
 */

import { LWQL_BUCKET_ALIGNMENT_SECONDS } from "@langwatch/analytics-contract";

export const START = "{dashboard_context_period_start:DateTime}";
export const END = "{dashboard_context_period_end:DateTime}";
const GRAIN = "{dashboard_context_granularity_seconds:UInt32}";
/** The start of the equally long window right before the page period. */
export const PREVIOUS_START = `subtractSeconds(${START}, dateDiff('second', ${START}, ${END}))`;
/** The middle of the page period, for "first half against second half". */
export const MIDPOINT = `subtractSeconds(${END}, intDiv(dateDiff('second', ${START}, ${END}), 2))`;

export const inPeriod = (column: string) => `${column} >= ${START} AND ${column} < ${END}`;

/** `column` inside the page period or the equally long window before it. */
export const inPeriodAndPrevious = (column: string) =>
  `${column} >= ${PREVIOUS_START} AND ${column} < ${END}`;

/**
 * Keeps each trace's first `trace_metrics` row: a row whose anchor moved (ADR-082) is a second
 * row, which would put the trace in two buckets or halves. The lookup reaches one window back,
 * so a trace that began before the period stays out of it, as on `traces`. `view` is the alias.
 */
export const firstTraceMetricsRow = ({ view }: { view?: string } = {}) => {
  const of = view ? `${view}.` : "";
  return `(${of}TraceId, ${of}OccurredAt) IN (SELECT TraceId, min(OccurredAt)
    FROM trace_metrics
    WHERE ${inPeriodAndPrevious("OccurredAt")}
    GROUP BY TraceId)`;
};

/**
 * Each trace once, as `at` (its first `trace_metrics` row's time in `where`) and each of
 * `columns` read from that row: an anchor that moved (ADR-082) leaves a second row. Grouped by a
 * 128-bit key, never an `IN` over every trace of the window (analytics ADR-004, decision 9).
 */
export const firstRowOfEachTrace = ({
  columns,
  where,
}: {
  /** Alias to expression; an alias must not be a name the outer query gives its own results. */
  columns: Readonly<Record<string, string>>;
  where: string;
}) => {
  const picked = Object.entries(columns).map(
    ([alias, expression]) => `argMin(${expression}, OccurredAt) AS ${alias}`,
  );
  return `SELECT min(OccurredAt) AS at,
    ${picked.join(",\n    ")}
  FROM trace_metrics
  WHERE ${where}
  GROUP BY sipHash128(TraceId)`;
};

export const bucketOf = (column: string) => {
  const shifted = `subtractSeconds(${column}, ${LWQL_BUCKET_ALIGNMENT_SECONDS})`;
  const bucket = `toStartOfInterval(${shifted}, INTERVAL ${GRAIN} SECOND)`;
  return `addSeconds(${bucket}, ${LWQL_BUCKET_ALIGNMENT_SECONDS})`;
};
