/**
 * LangWatchQL analytics SQL: sending a pass's read of traces between two dates to the view's
 * windowed twin, whose dedup reads only the traces with a version between them (analytics
 * ADR-006, amendment 2026-12-23). @see specs/lwql/dedup-window.feature
 */
import type { LangWatchQLViewDefinition } from "../services/langwatch-ql-catalog-shapes.service.ts";
import { clickHouseSqlParser, type SqlAstNode } from "./langwatch-ql-parser.rules.ts";
import { qualifyTableName } from "./langwatch-ql-policy.rules.ts";
import {
  collectNodes,
  flooredViewName,
  type FloorSite,
  floorSitesOf,
  floorStatementFacts,
  getSpan,
  instantArgumentOf,
} from "./lwql-dedup-floor.rules.ts";
import { LWQL_TRACE_ID_COLUMN, traceIdsViewName } from "./lwql-dedup-trace-ids.rules.ts";

/** The parameters a windowed twin takes its two dates in, both inclusive. */
export const LWQL_WINDOW_FROM_PARAMETER = "lwql_window_from";
export const LWQL_WINDOW_TO_PARAMETER = "lwql_window_to";
/** Their type. In UTC, because local time names two instants in the hour a clock goes back. */
export const LWQL_WINDOW_PARAMETER_TYPE = "DateTime64(3, 'UTC')";

const WINDOW_SUFFIX = "__window";

/** The dates a windowed twin's dedup reads between, as rendered into its statement. */
export interface LangWatchQLTwinWindow {
  readonly from: string;
  readonly to: string;
}

/** The windowed twin of a view: provisioned beside it, read only through this rewrite. */
export function windowedViewName(view: string): string {
  return `${view}${WINDOW_SUFFIX}`;
}

/** Whether `relation`, bare or database-qualified, names a windowed twin. */
export function isWindowedViewName(relation: string): boolean {
  return relation.endsWith(WINDOW_SUFFIX);
}

/** The view a windowed twin is cut from, else `relation` itself. */
export function windowedBaseViewName(relation: string): string {
  return isWindowedViewName(relation) ? relation.slice(0, -WINDOW_SUFFIX.length) : relation;
}

/** The name a view statement creates: the view, or the one twin its cut renders. */
export function twinViewName({
  view,
  floor,
  traceIds,
  window,
}: {
  view: string;
  floor: string | undefined;
  traceIds: string | undefined;
  window: LangWatchQLTwinWindow | undefined;
}): string {
  if ([floor, traceIds, window].filter((cut) => cut !== undefined).length > 1) {
    throw new Error(`LangWatchQL view ${view}: a twin takes one of a floor, traces or a window`);
  }
  if (floor !== undefined) return flooredViewName(view);
  if (window !== undefined) return windowedViewName(view);
  return traceIds === undefined ? view : traceIdsViewName(view);
}

/**
 * Whether a view gets a windowed twin: a `latest-in-order` dedup keyed by the trace whose time a
 * newer version can move, so a caller's dates can reach the read only by the traces they name.
 */
export function hasWindowedTwin(view: LangWatchQLViewDefinition): boolean {
  const { strategy, floorKind, floorColumn, keyColumns } = view.dedup;
  return (
    strategy === "latest-in-order" &&
    floorKind === "keyed" &&
    floorColumn !== undefined &&
    keyColumns.includes(LWQL_TRACE_ID_COLUMN)
  );
}

/** The windowed twins `views` provision. */
export function windowedViewNames(views: readonly LangWatchQLViewDefinition[]): string[] {
  return views.filter(hasWindowedTwin).map(({ name }) => windowedViewName(name));
}

/** A statement as a pass sends it, and the windowed twins it reads. */
export interface LangWatchQLWindowCut {
  readonly sql: string;
  /** The twins it reads, each as `database.name`; empty, `sql` is as written. */
  readonly twins: readonly string[];
}

interface WindowEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly twin: string;
}

/** The tightest of several bounds on one side, as the twin's argument. */
function argumentOf({
  bounds,
  tightest,
  sql,
}: {
  bounds: readonly SqlAstNode[];
  tightest: "greatest" | "least";
  sql: string;
}): string {
  const instants = bounds.map((bound) => instantArgumentOf({ bound, sql, zone: "'UTC'" }));
  return instants.length === 1 ? instants.join("") : `${tightest}(${instants.join(", ")})`;
}

/** Whether a bound is nullable: a comparison accepts a NULL, but the twin's parameter does not. */
function mayBeNull({ bound, sql }: { bound: SqlAstNode; sql: string }): boolean {
  const { start, end } = getSpan(bound);
  return /\bnullable\b/i.test(sql.slice(start, end));
}

/** The edit reading a site through its windowed twin; none unless it is bounded on both sides. */
function windowEditOf({
  site,
  twinned,
  sql,
  database,
}: {
  site: FloorSite;
  /** Each windowed view's time column, by its qualified name. */
  twinned: ReadonlyMap<string, string>;
  sql: string;
  database: string;
}): WindowEdit[] {
  const column = twinned.get(site.qualified);
  if (column === undefined || (site.alias === undefined && !site.keepsName)) return [];
  const lower = site.bounds.get(column) ?? [];
  const upper = site.upperBounds.get(column) ?? [];
  if (lower.length === 0 || upper.length === 0) return [];
  if ([...lower, ...upper].some((bound) => mayBeNull({ bound, sql }))) return [];
  const { table, alias } = site;
  const name = String(table.name);
  const span = getSpan(table);
  const text = sql.slice(span.start, span.end);
  const twin = windowedViewName(name);
  const call =
    `${text.slice(0, text.length - name.length)}${twin}` +
    `(${LWQL_WINDOW_FROM_PARAMETER} = ${argumentOf({ bounds: lower, tightest: "greatest", sql })}, ` +
    `${LWQL_WINDOW_TO_PARAMETER} = ${argumentOf({ bounds: upper, tightest: "least", sql })})`;
  const written = typeof table.database === "string" ? table.database : database;
  return [
    {
      ...span,
      text: alias === undefined ? `${call} AS ${name}` : call,
      twin: `${written}.${twin}`,
    },
  ];
}

/**
 * `sql` with each read of a twin-able view that the same SELECT bounds on both sides of its time
 * column sent to its windowed twin. Exact: the twin holds every version of each trace with a
 * version between the dates, and the statement's own WHERE still decides on the newest one.
 */
export function restrictLangWatchQLToWindow({
  sql,
  database,
  views,
}: {
  sql: string;
  /** Where unqualified view names resolve. */
  database: string;
  views: readonly LangWatchQLViewDefinition[];
}): LangWatchQLWindowCut {
  const asWritten = { sql, twins: [] };
  const twinned = new Map(
    views
      .filter(hasWindowedTwin)
      .flatMap(({ name, dedup }) =>
        dedup.floorColumn === undefined
          ? []
          : [
              [
                qualifyTableName({ table: name, defaultDatabase: database }),
                dedup.floorColumn,
              ] as const,
            ],
      ),
  );
  const parsed = twinned.size === 0 ? undefined : clickHouseSqlParser.parse(sql);
  if (!parsed?.ok) return asWritten;
  const { statements } = parsed;
  const facts = floorStatementFacts({ sql, database, statements });
  // By position, because the tree reaches a `WITH` body from more than one field.
  const edits = new Map<number, WindowEdit>();
  for (const select of collectNodes(statements, (node) => node.type === "SelectQuery")) {
    for (const site of floorSitesOf({ select, facts })) {
      for (const edit of windowEditOf({ site, twinned, sql, database })) {
        edits.set(edit.start, edit);
      }
    }
  }
  return {
    sql: [...edits.values()]
      .toSorted((left, right) => right.start - left.start)
      .reduce(
        (text, { start, end, text: replacement }) =>
          `${text.slice(0, start)}${replacement}${text.slice(end)}`,
        sql,
      ),
    twins: [...new Set([...edits.values()].map(({ twin }) => twin))],
  };
}
