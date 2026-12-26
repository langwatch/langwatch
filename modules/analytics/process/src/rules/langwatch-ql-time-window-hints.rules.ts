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

import type { LangWatchQLViewDefinition } from "../services/langwatch-ql-catalog-shapes.service.ts";
import {
  hasHistoryFloor,
  hasTimeColumn,
  isUnboundedWindow,
  type LangWatchQLTimeWindowReach,
  type TimeWindowRead,
} from "./langwatch-ql-diagnostics-shape.rules.ts";
import { DEFAULT_VIOLATION_HINTS } from "./langwatch-ql-violations.rules.ts";
import { isMonthFloorType } from "./lwql-dedup-floor.rules.ts";

/**
 * One view read as a refusal reports it: catalog names only, never SQL or a twin's name, and the
 * time column only when the caller may see it.
 */
export interface LangWatchQLReadReport {
  readonly view: string;
  readonly timeColumn?: string;
  /** Present, and true, only when the time column shown holds a YYYYMM month. */
  readonly isMonth?: true;
  readonly window: LangWatchQLTimeWindowReach;
  readonly wideColumns: readonly string[];
}

/** The view as a statement names it, without the database this deployment keeps it in. */
export function bareViewName(viewName: string): string {
  return viewName.slice(viewName.lastIndexOf(".") + 1);
}

/** A view's time column as a bound is written on it: its name, and whether it holds a month. */
export interface LangWatchQLBoundColumn {
  readonly timeColumn: string;
  /** A YYYYMM month, as a rollup's partition month is: its bound is the month of an instant. */
  readonly isMonth?: boolean;
}

/** Whether `view`'s time column holds a YYYYMM month rather than a time. */
export function isMonthTimeColumn(view: LangWatchQLViewDefinition): boolean {
  const type = view.columns.find(({ name }) => name === view.timeColumn)?.type ?? "";
  return isMonthFloorType(type);
}

/**
 * A lower bound on the column from `instant`, as the column's YYYYMM month when it holds one.
 * Written with toYear and toMonth because a caller may call those, and not toYYYYMM.
 */
function boundFrom({
  timeColumn,
  isMonth = false,
  instant,
}: LangWatchQLBoundColumn & { instant: string }): string {
  const bound = isMonth ? `toYear(${instant}) * 100 + toMonth(${instant})` : instant;
  return `WHERE ${timeColumn} >= ${bound}`;
}

/** The lower bound that follows the board's period, with no number in it. */
export function periodLowerBound(column: LangWatchQLBoundColumn): string {
  return boundFrom({ ...column, instant: `{${LWQL_PERIOD_START_PARAMETER}:DateTime}` });
}

/** The two lower bounds a caller can paste: the board's period, or a fixed week. */
export function lowerBoundRewrite(column: LangWatchQLBoundColumn): string {
  const week = boundFrom({ ...column, instant: "now() - INTERVAL 7 DAY" });
  return `${periodLowerBound(column)} for a widget that follows the dashboard's period, or ${week}`;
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
  return reads.map(({ viewName, view, timeColumn, window, wideColumns }) => {
    const isVisible =
      timeColumn !== undefined && isVisibleColumn({ column: timeColumn, gatedColumns });
    return {
      view: bareViewName(viewName),
      ...(isVisible ? { timeColumn } : {}),
      ...(isVisible && isMonthTimeColumn(view) ? { isMonth: true as const } : {}),
      window,
      wideColumns: [...wideColumns],
    };
  });
}

/** What makes a read shorter when no condition does, with no full stop: a hint or a tip ends it. */
export function noEffectAdvice({
  view,
  wideColumns,
}: Pick<LangWatchQLReadReport, "view" | "wideColumns">): string {
  const step =
    wideColumns.length === 0
      ? "choose only the columns you need"
      : `read fewer columns, and leave out ${wideColumns.join(", ")} if you can`;
  return `A time range or a filter on ${view} does not make this read shorter: ${step}`;
}

/** The hints for one read, by how far its window reached: one, or none when no cause is known. */
export function readHints(read: LangWatchQLReadReport): string[] {
  const { view, timeColumn, isMonth, window, wideColumns } = read;
  const column = timeColumn ?? "its time column";
  if (window === "no-effect") return [`${noEffectAdvice({ view, wideColumns })}.`];
  if (window === "none") {
    return [
      `${view} was read with no lower bound on ${column}, so it read the project's whole ` +
        `history. ` +
        (timeColumn
          ? `Add one in the SELECT that reads it: ${lowerBoundRewrite({ timeColumn, isMonth })}.`
          : DEFAULT_VIOLATION_HINTS.TIME_RANGE_REQUIRED),
    ];
  }
  if (window === "not-usable") {
    return [
      `${view}'s condition on ${column} is one the scan cannot use, so it read the ` +
        `project's whole history. ` +
        (timeColumn
          ? `Write a bare lower bound: ${lowerBoundRewrite({ timeColumn, isMonth })}.`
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

/** Every read's hints, likeliest first: unbounded reads, then the others in statement order. */
function hintsByLikelihood(reports: readonly LangWatchQLReadReport[]): string[] {
  return [
    ...reports.filter(({ window }) => window === "none"),
    ...reports.filter(({ window }) => window === "not-usable"),
    ...reports.filter((report) => !isUnboundedWindow(report)),
  ].flatMap(readHints);
}

/**
 * What a limit refusal advises. A time range cannot help when PostgreSQL stopped the run or holds
 * every read, so the hint is for a PostgreSQL read; else it is for a ClickHouse one, never both.
 */
export function limitAdvice({
  reads,
  isPostgresStop,
}: {
  reads: readonly LangWatchQLReadReport[];
  isPostgresStop: boolean;
}): { readonly ignoresTimeRange: boolean; readonly hint?: string } {
  const isUnhelped = ({ window }: LangWatchQLReadReport) => window === "no-effect";
  const ignoresTimeRange = isPostgresStop || (reads.length > 0 && reads.every(isUnhelped));
  const [hint] = hintsByLikelihood(reads.filter((read) => isUnhelped(read) === ignoresTimeRange));
  return { ignoresTimeRange, ...(hint ? { hint } : {}) };
}

/** What a refusal says of one read: that it has no usable bound, or one written past its floor. */
function refusalText({
  view,
  timeColumn,
  isMonth,
  window,
  isVisible,
}: LangWatchQLBoundColumn & {
  view: string;
  window: LangWatchQLTimeWindowReach;
  isVisible: boolean;
}): { message: string; hint: string } {
  const column = isVisible ? timeColumn : "its time column";
  const rewrite = lowerBoundRewrite({ timeColumn, isMonth });
  if (window !== "after-dedup") {
    return {
      message:
        `${view} reads its whole history unless the SELECT that reads it bounds ` +
        `${column} below.`,
      hint: isVisible
        ? `Add a lower bound on ${view}.${timeColumn}: ${rewrite}.`
        : DEFAULT_VIOLATION_HINTS.TIME_RANGE_REQUIRED,
    };
  }
  return {
    message: `${view} applies the bound on ${column} only after reading its whole history.`,
    hint: isVisible
      ? `Move it into WHERE of the SELECT that reads ${view}, not PREWHERE or the right side of ` +
        `a LEFT JOIN, qualified by the view's alias only: ${rewrite}.`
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
    .filter(hasTimeColumn)
    .filter(
      (read) =>
        hasHistoryFloor(read.view) && (isUnboundedWindow(read) || read.window === "after-dedup"),
    )
    .map(({ viewName, view: definition, timeColumn, window }) => {
      const view = bareViewName(viewName);
      const isVisible = isVisibleColumn({ column: timeColumn, gatedColumns });
      const isMonth = isMonthTimeColumn(definition);
      return {
        code: "TIME_RANGE_REQUIRED",
        clause: "filter",
        ...refusalText({ view, timeColumn, isMonth, window, isVisible }),
        view,
        ...(isVisible ? { timeColumn } : {}),
      };
    });
}
