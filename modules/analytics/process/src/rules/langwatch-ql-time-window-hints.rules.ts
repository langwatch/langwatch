/**
 * LangWatchQL analytics SQL: what the window rule's readers say. The required-window refusal,
 * the `UNBOUNDED_TIME_RANGE` note and the reads and hint a limit refusal carries all read
 * `timeWindowReads`, so they name the same reads the same way (analytics ADR-010).
 * @see specs/lwql/query-errors.feature
 */
import type { LangWatchQLViolation } from "@langwatch/analytics-contract";

import {
  type LangWatchQLTimeWindowReach,
  requiresTimeWindow,
  type TimeWindowRead,
} from "./langwatch-ql-diagnostics-shape.rules.ts";
import { DEFAULT_VIOLATION_HINTS } from "./langwatch-ql-violations.rules.ts";

/** One view read as a refusal reports it: catalog names only, never SQL or a twin's name. */
export interface LangWatchQLReadReport {
  readonly view: string;
  readonly timeColumn: string;
  readonly window: LangWatchQLTimeWindowReach;
  readonly wideColumns: readonly string[];
}

/** The view as a statement names it, without the database this deployment keeps it in. */
export function bareViewName(viewName: string): string {
  return viewName.slice(viewName.lastIndexOf(".") + 1);
}

/** The two lower bounds a caller can paste: the board's period, or a fixed week. */
export function lowerBoundRewrite(timeColumn: string): string {
  return (
    `WHERE ${timeColumn} >= {dashboard_context_period_start:DateTime} for a widget that ` +
    `follows the dashboard's period, or WHERE ${timeColumn} >= now() - INTERVAL 7 DAY`
  );
}

/** Each read, as `meta.reads` on a limit refusal carries it. */
export function readReports(reads: readonly TimeWindowRead[]): LangWatchQLReadReport[] {
  return reads.map(({ viewName, timeColumn, window, wideColumns }) => ({
    view: bareViewName(viewName),
    timeColumn,
    window,
    wideColumns: [...wideColumns],
  }));
}

/** Whether a read has no lower bound its scan can use. */
function isUnbounded({ window }: Pick<LangWatchQLReadReport, "window">): boolean {
  return window === "none" || window === "not-usable";
}

/** The hints for one read, by how far its window reached: one, or none when no cause is known. */
export function readHints(read: LangWatchQLReadReport): string[] {
  const { view, timeColumn, window, wideColumns } = read;
  if (window === "none") {
    return [
      `${view} was read with no lower bound on ${timeColumn}, so it read the project's whole ` +
        `history. Add one in the SELECT that reads it: ${lowerBoundRewrite(timeColumn)}.`,
    ];
  }
  if (window === "not-usable") {
    return [
      `${view}'s condition on ${timeColumn} is one the scan cannot use, so it read the ` +
        `project's whole history. Write a bare lower bound: ${lowerBoundRewrite(timeColumn)}.`,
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
    ...reports.filter((report) => !isUnbounded(report)),
  ].flatMap(readHints);
}

/**
 * One `TIME_RANGE_REQUIRED` violation per read of a view that needs a bound and has none its
 * scan can use. The column is named only when the caller may see it; never the caller's SQL.
 */
export function timeRangeRequiredViolations({
  reads,
  gatedColumns,
}: {
  reads: readonly TimeWindowRead[];
  gatedColumns: readonly string[];
}): LangWatchQLViolation[] {
  const gated = new Set(gatedColumns.map((column) => column.toLowerCase()));
  return reads
    .filter((read) => requiresTimeWindow(read.view) && isUnbounded(read))
    .map(({ viewName, timeColumn }) => {
      const view = bareViewName(viewName);
      const isVisible = !gated.has(timeColumn.toLowerCase());
      return {
        code: "TIME_RANGE_REQUIRED",
        clause: "filter",
        message: isVisible
          ? `${view} reads its whole history unless the SELECT that reads it bounds ${timeColumn} below.`
          : `${view} reads its whole history unless the SELECT that reads it bounds its time column below.`,
        hint: isVisible
          ? `Add a lower bound on ${view}.${timeColumn}: ${lowerBoundRewrite(timeColumn)}.`
          : DEFAULT_VIOLATION_HINTS.TIME_RANGE_REQUIRED,
        view,
        ...(isVisible ? { timeColumn } : {}),
      };
    });
}
