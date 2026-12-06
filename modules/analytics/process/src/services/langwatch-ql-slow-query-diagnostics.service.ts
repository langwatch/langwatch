/**
 * The slow-query rule: a run that took long, or read a large share of a ceiling, answers with
 * what it cost, which part of the statement is heavy, and the changes that make it cheaper.
 * Every caller (editor, Langy, REST, CLI) reads the same note. Reasoning: ADR-008.
 */
import type { LangWatchQLDiagnostic, LangWatchQLStatistics } from "@langwatch/analytics-contract";
import {
  DEFAULT_LWQL_RESOURCE_LIMITS,
  LWQL_HEAVY_READ_SHARE,
  LWQL_SLOW_QUERY_MS,
  type LangWatchQLResourceLimits,
} from "@langwatch/analytics-contract/langwatch-ql-limits";

import {
  type LangWatchQLDiagnosticsInput,
  resolveTableReferences,
} from "../rules/langwatch-ql-diagnostics-shape.rules.ts";
import type {
  LangWatchQLViewColumn,
  LangWatchQLViewDefinition,
} from "./langwatch-ql-catalog-shapes.service.ts";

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

/** A view with a narrower twin holding the same rows without the maps. */
const NARROWER_VIEW: Readonly<Record<string, string>> = {
  spans: "span_metrics",
  traces: "trace_metrics",
};

/** One heavy column a statement reads, as the note names it. */
interface HeavyColumn {
  readonly view: string;
  readonly column: string;
}

function isWideColumn(column: LangWatchQLViewColumn): boolean {
  return (
    column.type.includes("Map(") ||
    column.sourceColumns.some((source) => WIDE_SOURCE_COLUMNS.has(source))
  );
}

/** What the statement reads, in the terms the advice is written in. */
interface ReadShape {
  readonly views: readonly string[];
  readonly heavyColumns: readonly HeavyColumn[];
  /** Views read with no condition on their time column. */
  readonly unboundedTime: readonly { view: string; timeColumn: string }[];
  /** Views read wholly through a narrower twin's columns, and that twin. */
  readonly narrower: readonly { view: string; twin: string }[];
  readonly returnsRawRows: boolean;
}

/** What a statement's reads add up to while they are being walked. */
interface ReadTally {
  readonly read: Set<string>;
  readonly heavy: Map<string, HeavyColumn>;
  readonly unbounded: Map<string, { view: string; timeColumn: string }>;
  readonly narrower: Map<string, { view: string; twin: string }>;
}

/** Records one view a block reads: its heavy columns, an unbounded time range, a narrower twin. */
function tallyView({
  view,
  referenced,
  filtered,
  views,
  tally,
}: {
  view: LangWatchQLViewDefinition;
  referenced: ReadonlySet<string>;
  filtered: ReadonlySet<string>;
  views: readonly LangWatchQLViewDefinition[];
  tally: ReadTally;
}): void {
  tally.read.add(view.name);
  const wide = view.columns.filter(
    (column) => isWideColumn(column) && referenced.has(column.name.toLowerCase()),
  );
  for (const column of wide) {
    tally.heavy.set(`${view.name}.${column.name}`, { view: view.name, column: column.name });
  }
  const { timeColumn } = view;
  if (timeColumn && !filtered.has(timeColumn.toLowerCase())) {
    tally.unbounded.set(view.name, { view: view.name, timeColumn });
  }
  const twin = NARROWER_VIEW[view.name];
  const twinExists = twin !== undefined && views.some((candidate) => candidate.name === twin);
  if (twinExists && wide.length === 0) tally.narrower.set(view.name, { view: view.name, twin });
}

function readShape({ validation, database, views }: LangWatchQLDiagnosticsInput): ReadShape {
  const tally: ReadTally = {
    read: new Set(),
    heavy: new Map(),
    unbounded: new Map(),
    narrower: new Map(),
  };
  let returnsRawRows = false;

  for (const block of validation.blocks) {
    const referenced = new Set(block.referencedColumns);
    const filtered = new Set(block.filteredColumns);
    const references = resolveTableReferences({ block, database, views });
    if (references.length > 0 && !block.isAggregated) returnsRawRows = true;
    for (const { view } of references) tallyView({ view, referenced, filtered, views, tally });
  }

  return {
    views: [...tally.read],
    heavyColumns: [...tally.heavy.values()],
    unboundedTime: [...tally.unbounded.values()],
    narrower: [...tally.narrower.values()],
    returnsRawRows,
  };
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

function bytes(value: number): string {
  if (value >= 1e9) return `${(value / 1e9).toFixed(1)} GB`;
  if (value >= 1e6) return `${(value / 1e6).toFixed(1)} MB`;
  return `${Math.round(value / 1e3)} KB`;
}

const count = (value: number) => value.toLocaleString("en-GB");

/** The steps that cut this statement's cost, most effective first. */
function tipsFor(shape: ReadShape): string[] {
  const tips: string[] = [];
  if (shape.heavyColumns.length > 0) {
    const names = shape.heavyColumns.map(({ view, column }) => `${view}.${column}`).join(", ");
    tips.push(
      `Leave ${names} out until other filters have narrowed the rows, for example in an outer query over the ids an inner one picked`,
    );
  }
  for (const { view, twin } of shape.narrower) {
    tips.push(`Read ${twin} instead of ${view}: the same rows without the attribute maps`);
  }
  for (const { view, timeColumn } of shape.unboundedTime) {
    tips.push(
      `Add a range on ${view}.${timeColumn}, so the read covers a window, not the whole history`,
    );
  }
  if (shape.unboundedTime.length === 0) tips.push("Pick a shorter time range");
  if (shape.returnsRawRows)
    tips.push("Aggregate in the query (GROUP BY) rather than returning raw rows");
  tips.push("Add filters that narrow the rows early, such as a model, a span type or a user");
  return tips;
}

function heavyPart(shape: ReadShape): string {
  if (shape.heavyColumns.length > 0) {
    const names = shape.heavyColumns.map(({ view, column }) => `${view}.${column}`).join(", ");
    return `it reads ${names}, which pulls a whole attribute map or captured text for every row it touches`;
  }
  if (shape.unboundedTime.length > 0) {
    const names = shape.unboundedTime.map(({ view }) => view).join(", ");
    return `it reads ${names} with no time range, so it covers the whole history`;
  }
  return shape.views.length > 0 ? `it reads ${shape.views.join(", ")}` : "the read itself";
}

/** Whether a finished run earns the note. */
function isSlow({
  statistics,
  limits,
}: {
  statistics: LangWatchQLStatistics;
  limits: LangWatchQLResourceLimits;
}): boolean {
  return (
    statistics.elapsedMs >= LWQL_SLOW_QUERY_MS ||
    statistics.bytesRead >= limits.maxBytesToRead * LWQL_HEAVY_READ_SHARE ||
    statistics.rowsRead >= limits.maxRowsToRead * LWQL_HEAVY_READ_SHARE
  );
}

/** The `SLOW_QUERY` note for a run that took long or read close to a ceiling. */
export class LangWatchQLSlowQueryDiagnosticsService {
  static create({
    limits = DEFAULT_LWQL_RESOURCE_LIMITS,
  }: { limits?: LangWatchQLResourceLimits } = {}): LangWatchQLSlowQueryDiagnosticsService {
    return new LangWatchQLSlowQueryDiagnosticsService(limits);
  }

  private constructor(private readonly limits: LangWatchQLResourceLimits) {}

  diagnose(input: LangWatchQLDiagnosticsInput): LangWatchQLDiagnostic[] {
    const { statistics } = input;
    if (!statistics || !isSlow({ statistics, limits: this.limits })) return [];
    const { maxExecutionTimeSeconds, maxBytesToRead, maxRowsToRead } = this.limits;
    const shape = readShape(input);
    const tips = tipsFor(shape);
    const message =
      `Slow query: it took ${seconds(statistics.elapsedMs)} and read ${bytes(statistics.bytesRead)} ` +
      `in ${count(statistics.rowsRead)} rows. LangWatch stops a query at ${maxExecutionTimeSeconds} s, ` +
      `${bytes(maxBytesToRead)} or ${count(maxRowsToRead)} rows read, so the same query over a busier ` +
      `period will be refused. The heavy part: ${heavyPart(shape)}. To make it faster: ` +
      `${tips.map((tip, index) => `${index + 1}) ${tip}`).join("; ")}.`;

    return [
      {
        code: "SLOW_QUERY",
        message,
        meta: {
          elapsedMs: statistics.elapsedMs,
          bytesRead: statistics.bytesRead,
          rowsRead: statistics.rowsRead,
          limits: {
            maxExecutionTimeSeconds,
            maxBytesToRead,
            maxRowsToRead,
            slowQueryMs: LWQL_SLOW_QUERY_MS,
          },
          views: shape.views,
          heavyColumns: shape.heavyColumns,
          tips,
        },
      },
    ];
  }
}
