/**
 * LangWatchQL analytics SQL: what the window rule's readers say. The required-window refusal,
 * the `UNBOUNDED_TIME_RANGE` and `SLOW_QUERY` notes and a limit refusal's reads all read
 * `timeWindowReads` through `isUnboundedWindow`, so they agree (analytics ADR-010).
 * @see specs/lwql/query-errors.feature
 */
import {
  type LangWatchQLViolation,
  LWQL_PERIOD_START_PARAMETER,
} from "@langwatch/analytics-contract";

import {
  hasHistoryFloor,
  isUnboundedWindow,
  type LangWatchQLTimeWindowReach,
  type TimeWindowRead,
} from "./langwatch-ql-diagnostics-shape.rules.ts";
import { DEFAULT_VIOLATION_HINTS } from "./langwatch-ql-violations.rules.ts";

/**
 * One view read as a refusal reports it: catalog names only, never SQL or a twin's name, and the
 * time column only when the caller may see it.
 */
export interface LangWatchQLReadReport {
  readonly view: string;
  readonly timeColumn?: string;
  readonly window: LangWatchQLTimeWindowReach;
  readonly wideColumns: readonly string[];
}

/** The view as a statement names it, without the database this deployment keeps it in. */
export function bareViewName(viewName: string): string {
  return viewName.slice(viewName.lastIndexOf(".") + 1);
}

/** The lower bound that follows the board's period, with no number in it. */
export function periodLowerBound(timeColumn: string): string {
  return `WHERE ${timeColumn} >= {${LWQL_PERIOD_START_PARAMETER}:DateTime}`;
}

/** The two lower bounds a caller can paste: the board's period, or a fixed week. */
export function lowerBoundRewrite(timeColumn: string): string {
  return (
    `${periodLowerBound(timeColumn)} for a widget that ` +
    `follows the dashboard's period, or WHERE ${timeColumn} >= now() - INTERVAL 7 DAY`
  );
}

/** Whether the caller may see `column`: not one of the columns withheld from them. */
function isVisibleColumn({
  column,
  gatedColumns,
}: {
  column: string;
  gatedColumns: readonly string[];
}): boolean {
  const name = column.toLowerCase();
  return !gatedColumns.some((gated) => gated.toLowerCase() === name);
}

/** Each read, as `meta.reads` on a limit refusal carries it. */
export function readReports({
  reads,
  gatedColumns,
}: {
  reads: readonly TimeWindowRead[];
  gatedColumns: readonly string[];
}): LangWatchQLReadReport[] {
  return reads.map(({ viewName, timeColumn, window, wideColumns }) => ({
    view: bareViewName(viewName),
    ...(isVisibleColumn({ column: timeColumn, gatedColumns }) ? { timeColumn } : {}),
    window,
    wideColumns: [...wideColumns],
  }));
}

/** The hints for one read, by how far its window reached: one, or none when no cause is known. */
export function readHints(read: LangWatchQLReadReport): string[] {
  const { view, timeColumn, window, wideColumns } = read;
  const column = timeColumn ?? "its time column";
  if (window === "none") {
    return [
      `${view} was read with no lower bound on ${column}, so it read the project's whole ` +
        `history. ` +
        (timeColumn
          ? `Add one in the SELECT that reads it: ${lowerBoundRewrite(timeColumn)}.`
          : DEFAULT_VIOLATION_HINTS.TIME_RANGE_REQUIRED),
    ];
  }
  if (window === "not-usable") {
    return [
      `${view}'s condition on ${column} is one the scan cannot use, so it read the ` +
        `project's whole history. ` +
        (timeColumn
          ? `Write a bare lower bound: ${lowerBoundRewrite(timeColumn)}.`
          : DEFAULT_VIOLATION_HINTS.TIME_RANGE_REQUIRED),
    ];
  }
  if (wideColumns.length === 0) return [];
  const lighter =
    view === "traces"
      ? " For trace totals over a long period, query trace_metrics instead of traces."
      : "";
  return [
    `Reading ${wideColumns.join(", ")} of ${view} is what needed the memory: read fewer of ` +
      `them, or a shorter period.${lighter}`,
  ];
}

/** Every read's hints, likeliest first: unbounded reads, then a bounded read's wide columns. */
export function hintsByLikelihood(reports: readonly LangWatchQLReadReport[]): string[] {
  return [
    ...reports.filter(({ window }) => window === "none"),
    ...reports.filter(({ window }) => window === "not-usable"),
    ...reports.filter((report) => !isUnboundedWindow(report)),
  ].flatMap(readHints);
}

/** What a refusal says of one read: that it has no usable bound, or one written past its floor. */
function refusalText({
  view,
  timeColumn,
  window,
  isVisible,
}: {
  view: string;
  timeColumn: string;
  window: LangWatchQLTimeWindowReach;
  isVisible: boolean;
}): { message: string; hint: string } {
  const column = isVisible ? timeColumn : "its time column";
  if (window !== "after-dedup") {
    return {
      message:
        `${view} reads its whole history unless the SELECT that reads it bounds ` +
        `${column} below.`,
      hint: isVisible
        ? `Add a lower bound on ${view}.${timeColumn}: ${lowerBoundRewrite(timeColumn)}.`
        : DEFAULT_VIOLATION_HINTS.TIME_RANGE_REQUIRED,
    };
  }
  return {
    message: `${view} applies the bound on ${column} only after reading its whole history.`,
    hint: isVisible
      ? `Move it into WHERE of the SELECT that reads ${view}, not PREWHERE or the right side of ` +
        `a LEFT JOIN, qualified by the view's alias only: ${lowerBoundRewrite(timeColumn)}.`
      : DEFAULT_VIOLATION_HINTS.TIME_RANGE_REQUIRED,
  };
}

/**
 * One `TIME_RANGE_REQUIRED` violation per read of a view with a history floor that has no bound
 * its scan can use, or a bound only its whole-history read sees. The column is named only when
 * the caller may see it; never the caller's SQL.
 */
export function timeRangeRequiredViolations({
  reads,
  gatedColumns,
}: {
  reads: readonly TimeWindowRead[];
  gatedColumns: readonly string[];
}): LangWatchQLViolation[] {
  return reads
    .filter(
      (read) =>
        hasHistoryFloor(read.view) && (isUnboundedWindow(read) || read.window === "after-dedup"),
    )
    .map(({ viewName, timeColumn, window }) => {
      const view = bareViewName(viewName);
      const isVisible = isVisibleColumn({ column: timeColumn, gatedColumns });
      return {
        code: "TIME_RANGE_REQUIRED",
        clause: "filter",
        ...refusalText({ view, timeColumn, window, isVisible }),
        view,
        ...(isVisible ? { timeColumn } : {}),
      };
    });
}
