import type { LangWatchQLColumn, LangWatchQLStatistics } from "@langwatch/analytics-contract";
/**
 * Advisory result diagnostics — what a note can say, and what the rules read.
 *
 * The rules themselves are the `langwatch-ql-*-diagnostics` services.
 */
import type { Instant } from "@langwatch/time";

import type {
  LangWatchQLViewColumn,
  LangWatchQLViewDefinition,
} from "../services/langwatch-ql-catalog-shapes.service.ts";
import type {
  AcceptedLangWatchQL,
  LangWatchQLQueryBlock,
} from "./langwatch-ql-validation-shape.rules.ts";
import { hasFlooredTwin, isFloorable } from "./lwql-dedup-floor.rules.ts";
import {
  type LangWatchQLKeyedFloorGate,
  LWQL_DEFAULT_DEDUP_STRATEGY,
} from "./lwql-view-dedup-shape.rules.ts";

/**
 * Every note this API can attach to a result. A code is here because a caller would *do
 * something different* on seeing it, which is the same bar the violation codes are held to.
 */
export const LWQL_DIAGNOSTIC_CODES = [
  /** A key reading several projects got rows from more than one of them. */
  "MULTI_PROJECT_RESULT",
  /** A join repeats one dataset's rows once per row of another. */
  "POSSIBLE_FANOUT",
  /** A dataset was read with no predicate on the column that prunes it. */
  "UNBOUNDED_TIME_RANGE",
  /** A time-bucketed answer skips buckets inside the range it covers. */
  "MISSING_TIME_BUCKETS",
  /** A time-bucketed answer compares periods of unequal or unfinished coverage. */
  "INCOMPLETE_COMPARISON_PERIOD",
  /** A run was slow or read a large share of a ceiling: where its time went, and how to cut it. */
  "SLOW_QUERY",
] as const;

export type { LangWatchQLDiagnostic } from "@langwatch/analytics-contract";

/**
 * What an empty diagnostics list means, in the words the API publishes.
 */
export const LWQL_CLEAN_DIAGNOSTICS_MEANING =
  "An empty diagnostics list means no known issue was detected. It is not proof that the answer is the one you meant.";

/** Everything the rules read. */
export interface LangWatchQLDiagnosticsInput {
  /** What the validator's walk established about the submitted query. */
  readonly validation: AcceptedLangWatchQL;
  /** The LangWatchQL database every dataset name is qualified with. */
  readonly database: string;
  /** The catalog the query's tables are resolved against. */
  readonly views: readonly LangWatchQLViewDefinition[];
  readonly columns: readonly LangWatchQLColumn[];
  readonly rows: readonly Record<string, unknown>[];
  /**
   * The instant "has this bucket finished yet" is asked against. Injected rather than read from
   * the clock so that the answer is a function of its inputs — the same result at the same
   * instant always produces the same diagnostics.
   */
  readonly now: Instant;
  /** What hydration did, when the statement called an app function; absent otherwise. */
  readonly appFunctions?: LangWatchQLAppFunctionDiagnosticsInput;
  /** What ClickHouse reported, without hydration or judging; absent if it did not run. */
  readonly statistics?: LangWatchQLStatistics;
  /** The keyed floored twins the run read, by the flags on for it; absent, the unflagged ones. */
  readonly keyedFloor?: LangWatchQLKeyedFloorGate;
}

/** The hydration stage's own report, as the app-function diagnostics read it. */
export interface LangWatchQLAppFunctionDiagnosticsInput {
  readonly isTruncatedByBytes: boolean;
  /** The ceiling that cut it, so the caller can size the next request against it. */
  readonly maxHydratedBytes: number;
  /** Rows handed back after the cut. */
  readonly rowsReturned: number;
  readonly valueTruncations: readonly { column: string; function: string; values: number }[];
  readonly unresolvedKeys: readonly { column: string; function: string; keys: number }[];
  /** Texts the judge skipped, by reason; absent when the statement judged nothing. */
  readonly skippedJudgements?: Readonly<Record<string, number>>;
}

/** One of a block's table references, resolved to the view it names. */
export interface ResolvedTableReference {
  /** How a join condition would qualify it: its alias, or its bare name. */
  readonly qualifier: string;
  /** The name a caller writes, qualified with the LangWatchQL database. */
  readonly viewName: string;
  readonly view: LangWatchQLViewDefinition;
}

/**
 * The block's table references, resolved against the catalog. A reference the catalog does not
 * know is dropped: it can only be a dataset this service was not given, and a rule that guessed
 * at its grain would be inventing the fact it reports.
 */
export function resolveTableReferences({
  block,
  database,
  views,
}: {
  block: LangWatchQLQueryBlock;
  database: string;
  views: readonly LangWatchQLViewDefinition[];
}): ResolvedTableReference[] {
  const resolved: ResolvedTableReference[] = [];
  for (const reference of block.tables) {
    const view = views.find(
      (candidate) =>
        `${database}.${candidate.name}`.toLowerCase() === reference.table.toLowerCase(),
    );
    if (!view) {
      continue;
    }

    resolved.push({
      qualifier: reference.alias ?? view.name.toLowerCase(),
      viewName: `${database}.${view.name}`,
      view,
    });
  }

  return resolved;
}
/**
 * Source columns that hold a whole map or captured text. Reading any key of a map reads the
 * map for every row the read touches, so a view column built on one of these is the heavy part.
 */
const WIDE_SOURCE_COLUMNS: ReadonlySet<string> = new Set([
  "SpanAttributes",
  "ResourceAttributes",
  "Attributes",
  "ComputedInput",
  "ComputedOutput",
]);

/** Whether a view column carries a map, JSON or captured text: what a read's cost grows with. */
export function isWideColumn(column: LangWatchQLViewColumn): boolean {
  return (
    column.isWide === true ||
    column.type.includes("Map(") ||
    column.sourceColumns.some((source) => WIDE_SOURCE_COLUMNS.has(source))
  );
}

/**
 * How far a read's window on the view's time column reaches: no condition on it, a condition
 * the scan cannot use, a bound the scan reads, a bound applied only after a whole-history dedup
 * or join, or a view no condition makes cheaper to read (analytics ADR-005, ADR-006, ADR-010).
 */
export type LangWatchQLTimeWindowReach =
  | "none"
  | "not-usable"
  | "reaches-scan"
  | "after-dedup"
  | "no-effect";

/** One view read of a statement, and how far its window reaches. */
export interface TimeWindowRead {
  readonly viewName: string;
  readonly view: LangWatchQLViewDefinition;
  /** Absent only on a PostgreSQL-resident view that has none. */
  readonly timeColumn?: string;
  readonly window: LangWatchQLTimeWindowReach;
  /** The view's wide columns this read's block references, never the view's whole list. */
  readonly wideColumns: readonly string[];
}

/** A read of a view with a time column, so a bound on it can be named. */
export interface TimedViewRead extends TimeWindowRead {
  readonly timeColumn: string;
}

/** Whether the view read has a time column a bound could be written on. */
export function hasTimeColumn(read: TimeWindowRead): read is TimedViewRead {
  return read.timeColumn !== undefined;
}

/**
 * Whether a read has no lower bound its scan can use: no condition on its time column, or one the
 * scan cannot use. Every reader of the window rule judges "unbounded" here (ADR-010).
 */
export function isUnboundedWindow({ window }: { window: LangWatchQLTimeWindowReach }): boolean {
  return window === "none" || window === "not-usable";
}

/**
 * The unbounded reads, one per view, in first-read order: a read with no condition is kept over
 * one whose condition the scan cannot use.
 */
export function unboundedReadsOnce({
  reads,
}: {
  reads: readonly TimeWindowRead[];
}): TimedViewRead[] {
  const byView = new Map<string, TimedViewRead>();
  for (const read of reads.filter(hasTimeColumn)) {
    if (!isUnboundedWindow(read)) continue;
    const seen = byView.get(read.viewName);
    if (seen === undefined || (seen.window !== "none" && read.window === "none")) {
      byView.set(read.viewName, read);
    }
  }
  return [...byView.values()];
}

/**
 * Whether `view` reads the project's whole history unless a bound reaches its floor: a ClickHouse
 * view with a time column and a floored twin or a derived join. Its reads must carry that bound
 * when `release_lwql_require_time_bound` is on (analytics ADR-005, ADR-010).
 */
export function hasHistoryFloor(view: LangWatchQLViewDefinition): boolean {
  const strategy = view.dedup.strategy ?? LWQL_DEFAULT_DEDUP_STRATEGY;
  return (
    view.postgres === undefined &&
    view.timeColumn !== undefined &&
    (hasFlooredTwin({ view, strategy }) || view.join?.select !== undefined)
  );
}

/**
 * The keys whose equality with a constant bounds a read of `view` as a time bound would: the
 * first join key after the tenant on a derived-join view, which the predicate reaches through
 * the join key. None on a latest-in-order view: `LIMIT 1 BY` keeps it off the scan (ADR-010).
 */
export function boundingKeyColumns(view: LangWatchQLViewDefinition): readonly string[] {
  if (view.dedup.strategy === "latest-in-order" || view.join?.select === undefined) return [];
  const tenant = view.tenantColumn ?? "TenantId";
  return view.joinKeys.filter((key) => key !== tenant).slice(0, 1);
}

/** How far a ClickHouse read's window reaches, given what its block filters and bounds. */
function windowOf({
  view,
  isFiltered,
  isUsable,
  isFloored,
}: {
  view: LangWatchQLViewDefinition;
  isFiltered: boolean;
  isUsable: boolean;
  /** Whether the floor rewrite sends this very read to its twin. */
  isFloored: boolean;
}): LangWatchQLTimeWindowReach {
  if (!isFiltered) return "none";
  if (!isUsable) return "not-usable";
  if (hasHistoryFloor(view) && !isFloored) return "after-dedup";
  return "reaches-scan";
}

/**
 * A read of a view PostgreSQL holds, with a time column or without one: ClickHouse sends it only
 * the tenant condition inside the view, never the caller's, so no condition shortens the read.
 */
function postgresRead({
  viewName,
  view,
  wideColumns,
}: Pick<TimeWindowRead, "viewName" | "view" | "wideColumns">): TimeWindowRead {
  const { timeColumn } = view;
  return {
    viewName,
    view,
    ...(timeColumn ? { timeColumn } : {}),
    window: "no-effect",
    wideColumns,
  };
}

/**
 * Whether the floor rewrite sends the read `qualifier` names to its twin: the view is floorable
 * for the run, and the rewrite's own site for this read bounds the view's floor column.
 */
function isFlooredRead({
  block,
  read,
  keyedFloor,
}: {
  block: LangWatchQLQueryBlock;
  read: ResolvedTableReference;
  keyedFloor: LangWatchQLKeyedFloorGate;
}): boolean {
  const { view, viewName, qualifier } = read;
  const { floorColumn } = view.dedup;
  if (floorColumn === undefined || !isFloorable({ view, keyedFloor })) return false;
  return block.floorSites.some(
    (site) =>
      site.table === viewName.toLowerCase() &&
      site.qualifier === qualifier.toLowerCase() &&
      site.boundColumns.includes(floorColumn),
  );
}

/**
 * The one window rule: each read of a view with a time column or held by PostgreSQL, per block,
 * and how far its window reaches. A bound counts only on the read's own column, or an equality on
 * its bounding key; on a whole-history view it reaches the scan only where the rewrite floors.
 */
export function timeWindowReads({
  validation,
  database,
  views,
  keyedFloor = false,
}: Pick<
  LangWatchQLDiagnosticsInput,
  "validation" | "database" | "views" | "keyedFloor"
>): TimeWindowRead[] {
  return validation.blocks.flatMap((block) => {
    const filtered = new Set(block.filteredColumns);
    const bounded = new Set(block.lowerBoundedColumns);
    const equated = new Set(block.keyEqualities);
    const referenced = new Set(block.referencedColumns);
    return resolveTableReferences({ block, database, views }).flatMap((read): TimeWindowRead[] => {
      const { qualifier, viewName, view } = read;
      const { timeColumn } = view;
      const wideColumns = view.columns
        .filter((candidate) => isWideColumn(candidate))
        .filter((candidate) => referenced.has(candidate.name.toLowerCase()))
        .map(({ name }) => name);
      if (view.postgres !== undefined) return [postgresRead({ viewName, view, wideColumns })];
      if (!timeColumn) return [];
      const isOwn = (written: ReadonlySet<string>, name: string) =>
        written.has(`${qualifier.toLowerCase()}.${name.toLowerCase()}`) ||
        (block.tables.length === 1 && written.has(name.toLowerCase()));
      const isKeyBound = boundingKeyColumns(view).some((key) => isOwn(equated, key));
      const column = timeColumn.toLowerCase();
      const window = isKeyBound
        ? "reaches-scan"
        : windowOf({
            view,
            isFiltered: filtered.has(column),
            isUsable: isOwn(bounded, timeColumn),
            isFloored: isFlooredRead({ block, read, keyedFloor }),
          });
      return [{ viewName, view, timeColumn, window, wideColumns }];
    });
  });
}
