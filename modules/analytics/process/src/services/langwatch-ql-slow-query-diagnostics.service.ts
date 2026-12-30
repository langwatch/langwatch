/**
 * The slow-query rule: a run that took long, or read a large share of a ceiling, answers with
 * what it cost, which part of the statement is likely heavy, and the changes that make it cheaper.
 * Every caller (editor, Langy, REST, CLI) reads the same note. Reasoning: ADR-008.
 */
import type { LangWatchQLDiagnostic, LangWatchQLStatistics } from "@langwatch/analytics-contract";
import {
  DEFAULT_LWQL_RESOURCE_LIMITS,
  DEFAULT_LWQL_SLOW_QUERY_THRESHOLDS,
  type LangWatchQLResourceLimits,
  type LangWatchQLSlowQueryThresholds,
} from "@langwatch/analytics-contract/langwatch-ql-limits";

import {
  type LangWatchQLDiagnosticsInput,
  isWideColumn,
  resolveTableReferences,
  timeWindowReads,
  unboundedReadsOnce,
} from "../rules/langwatch-ql-diagnostics-shape.rules.ts";
import { noEffectAdvice } from "../rules/langwatch-ql-time-window-hints.rules.ts";
import type { LangWatchQLViewDefinition } from "./langwatch-ql-catalog-shapes.service.ts";

/** A view with a narrower twin: its columns without the maps, over the period its replay covers. */
const NARROWER_VIEW: Readonly<Record<string, string>> = {
  spans: "span_metrics",
  traces: "trace_metrics",
};

/** One heavy column a statement reads, as the note names it. */
interface HeavyColumn {
  readonly view: string;
  readonly column: string;
}

/** What the statement reads, in the terms the advice is written in. */
interface ReadShape {
  readonly views: readonly string[];
  readonly heavyColumns: readonly HeavyColumn[];
  /** Views read with no lower bound their scan can use, as `UNBOUNDED_TIME_RANGE` judges. */
  readonly unboundedTime: readonly { view: string; timeColumn: string }[];
  /** Views whose every column read the narrower twin also has, and that twin. */
  readonly narrower: readonly { view: string; twin: string }[];
  /** Views no condition makes cheaper to read, each with the wide columns read of it. */
  readonly noEffect: readonly { view: string; wideColumns: readonly string[] }[];
  readonly returnsRawRows: boolean;
}

/** What a statement's reads add up to while they are being walked. */
interface ReadTally {
  readonly read: Set<string>;
  readonly heavy: Map<string, HeavyColumn>;
  readonly narrower: Map<string, { view: string; twin: string }>;
  /** Views a block read that its twin cannot answer for: they never get the twin tip. */
  readonly twinless: Set<string>;
  readonly noEffect: Map<string, Set<string>>;
}

/**
 * Records one view a block reads: its heavy columns, and a narrower twin that has its columns.
 * A view read through a star or a `COLUMNS('…')` matcher reads every column it has.
 */
function tallyView({
  view,
  referenced,
  readsEveryColumn,
  views,
  tally,
}: {
  view: LangWatchQLViewDefinition;
  referenced: ReadonlySet<string>;
  readsEveryColumn: boolean;
  views: readonly LangWatchQLViewDefinition[];
  tally: ReadTally;
}): void {
  tally.read.add(view.name);
  const read = readsEveryColumn
    ? view.columns
    : view.columns.filter((column) => referenced.has(column.name.toLowerCase()));
  const wide = read.filter(isWideColumn);
  if (view.postgres !== undefined) {
    const seen = tally.noEffect.get(view.name) ?? [];
    tally.noEffect.set(view.name, new Set([...seen, ...wide.map(({ name }) => name)]));
    return;
  }
  for (const column of wide) {
    tally.heavy.set(`${view.name}.${column.name}`, { view: view.name, column: column.name });
  }
  const twin = views.find((candidate) => candidate.name === NARROWER_VIEW[view.name]);
  const twinColumns = new Set(twin?.columns.map((column) => column.name.toLowerCase()));
  const covered = read.every((column) => twinColumns.has(column.name.toLowerCase()));
  if (!twin || wide.length > 0 || !covered) {
    tally.twinless.add(view.name);
    tally.narrower.delete(view.name);
  } else if (!tally.twinless.has(view.name)) {
    tally.narrower.set(view.name, { view: view.name, twin: twin.name });
  }
}

function readShape({ validation, database, views }: LangWatchQLDiagnosticsInput): ReadShape {
  const tally: ReadTally = {
    read: new Set(),
    heavy: new Map(),
    narrower: new Map(),
    twinless: new Set(),
    noEffect: new Map(),
  };
  let returnsRawRows = false;

  for (const block of validation.blocks) {
    const referenced = new Set(block.referencedColumns);
    const references = resolveTableReferences({ block, database, views });
    if (references.length > 0 && !block.isAggregated) returnsRawRows = true;
    const columnSets = new Set(block.columnSetQualifiers);
    for (const { view, qualifier } of references) {
      const readsEveryColumn = columnSets.has("*") || columnSets.has(qualifier.toLowerCase());
      tallyView({ view, referenced, readsEveryColumn, views, tally });
    }
  }

  return {
    views: [...tally.read],
    heavyColumns: [...tally.heavy.values()],
    unboundedTime: unboundedReadsOnce({
      reads: timeWindowReads({ validation, database, views }),
    }).map(({ view, timeColumn }) => ({ view: view.name, timeColumn })),
    narrower: [...tally.narrower.values()],
    noEffect: [...tally.noEffect].map(([view, wide]) => ({ view, wideColumns: [...wide] })),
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

/**
 * The steps that cut this statement's cost, most effective first. A PostgreSQL read's step leads
 * only when every read is one: beside a ClickHouse read, which can be narrowed, it comes last.
 */
function tipsFor(shape: ReadShape): string[] {
  const tips: string[] = [];
  const postgresTips = shape.noEffect.map(noEffectAdvice);
  const isNarrowable = shape.noEffect.length === 0 || shape.noEffect.length < shape.views.length;
  if (shape.heavyColumns.length > 0) {
    const names = shape.heavyColumns.map(({ view, column }) => `${view}.${column}`).join(", ");
    tips.push(
      `Leave ${names} out until other filters have narrowed the rows, for example in an outer query over the ids an inner one picked`,
    );
  }
  for (const { view, twin } of shape.narrower) {
    tips.push(
      `Read ${twin} instead of ${view} once you have checked it covers the period you ask for: it has the columns this query reads, without the attribute maps`,
    );
  }
  for (const { view, timeColumn } of shape.unboundedTime) {
    tips.push(
      `Add a range on ${view}.${timeColumn}, so the read covers a window, not the whole history`,
    );
  }
  if (isNarrowable && shape.unboundedTime.length === 0) tips.push("Pick a shorter time range");
  if (shape.returnsRawRows)
    tips.push("Aggregate in the query (GROUP BY) rather than returning raw rows");
  if (isNarrowable)
    tips.push("Add filters that narrow the rows early, such as a model, a span type or a user");
  return isNarrowable ? [...tips, ...postgresTips] : [...postgresTips, ...tips];
}

function heavyPart(shape: ReadShape): string {
  if (shape.heavyColumns.length > 0) {
    const names = shape.heavyColumns.map(({ view, column }) => `${view}.${column}`).join(", ");
    return `it reads ${names}, which pulls a whole attribute map or captured text for every row it touches`;
  }
  if (shape.unboundedTime.length > 0) {
    const names = shape.unboundedTime.map(({ view }) => view).join(", ");
    return `it reads ${names} with no time range its scan can use, so it covers the whole history`;
  }
  return shape.views.length > 0 ? `it reads ${shape.views.join(", ")}` : "the read itself";
}

/** Whether a finished run earns the note. */
function isSlow({
  statistics,
  limits,
  thresholds,
}: {
  statistics: LangWatchQLStatistics;
  limits: LangWatchQLResourceLimits;
  thresholds: LangWatchQLSlowQueryThresholds;
}): boolean {
  return (
    statistics.elapsedMs >= thresholds.slowQueryMs ||
    statistics.bytesRead >= limits.maxBytesToRead * thresholds.heavyReadShare ||
    statistics.rowsRead >= limits.maxRowsToRead * thresholds.heavyReadShare
  );
}

/** The `SLOW_QUERY` note for a run that took long or read close to a ceiling. */
export class LangWatchQLSlowQueryDiagnosticsService {
  static create({
    limits = DEFAULT_LWQL_RESOURCE_LIMITS,
    thresholds = DEFAULT_LWQL_SLOW_QUERY_THRESHOLDS,
  }: {
    limits?: LangWatchQLResourceLimits;
    thresholds?: LangWatchQLSlowQueryThresholds;
  } = {}): LangWatchQLSlowQueryDiagnosticsService {
    return new LangWatchQLSlowQueryDiagnosticsService(limits, thresholds);
  }

  private constructor(
    private readonly limits: LangWatchQLResourceLimits,
    private readonly thresholds: LangWatchQLSlowQueryThresholds,
  ) {}

  diagnose(input: LangWatchQLDiagnosticsInput): LangWatchQLDiagnostic[] {
    const { statistics } = input;
    if (!statistics) return [];
    if (!isSlow({ statistics, limits: this.limits, thresholds: this.thresholds })) return [];
    const { maxExecutionTimeSeconds, maxBytesToRead, maxRowsToRead } = this.limits;
    const shape = readShape(input);
    const tips = tipsFor(shape);
    const message =
      `Slow query: the database spent ${seconds(statistics.elapsedMs)} on it and read ${bytes(statistics.bytesRead)} ` +
      `in ${count(statistics.rowsRead)} rows. LangWatch stops a query at ${maxExecutionTimeSeconds} s, ` +
      `${bytes(maxBytesToRead)} or ${count(maxRowsToRead)} rows read, so the same query over a busier ` +
      `period will be refused. The likely heavy part: ${heavyPart(shape)}. To make it faster: ` +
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
            slowQueryMs: this.thresholds.slowQueryMs,
          },
          views: shape.views,
          heavyColumns: shape.heavyColumns,
          tips,
        },
      },
    ];
  }
}
