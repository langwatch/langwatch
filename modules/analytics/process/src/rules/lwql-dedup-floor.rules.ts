/**
 * LangWatchQL analytics SQL: sending a read bounded below on a view's floor column to the view's
 * floored twin, whose dedup reads only the versions from that bound (analytics ADR-005).
 * @see specs/lwql/dedup-floor.feature
 */
import type { LangWatchQLViewDefinition } from "../services/langwatch-ql-catalog-shapes.service.ts";
import { clickHouseSqlParser, type SqlAstNode } from "./langwatch-ql-parser.rules.ts";
import { qualifyTableName } from "./langwatch-ql-policy.rules.ts";
import { METADATA_FIELDS } from "./langwatch-ql-validation-shape.rules.ts";
import { conjuncts, lowerBoundsOf, nodesOf } from "./lwql-lower-bound.rules.ts";
import {
  FLOORED_DEDUP_STRATEGIES,
  type LangWatchQLDedupStrategy,
} from "./lwql-view-dedup-shape.rules.ts";

/** The parameter a floored view takes its lower bound in. */
export const LWQL_FLOOR_PARAMETER = "lwql_floor";

const FLOOR_SUFFIX = "__floor";

/** The floored twin of a view: provisioned beside it, read only through this rewrite. */
export function flooredViewName(view: string): string {
  return `${view}${FLOOR_SUFFIX}`;
}

/** Whether `relation`, bare or database-qualified, names a floored twin. */
export function isFlooredViewName(relation: string): boolean {
  return relation.endsWith(FLOOR_SUFFIX);
}

/** The view a floored twin is cut from (whose columns it carries), else `relation` itself. */
export function baseViewName(relation: string): string {
  return isFlooredViewName(relation) ? relation.slice(0, -FLOOR_SUFFIX.length) : relation;
}

/**
 * Whether a view read under `strategy` gets a floored twin: it declares a floor column, and its
 * dedup or its join's derived relation reads the bound (analytics ADR-005, amendment 2026-12-11).
 * A keyed floor is rendered by latest-in-order alone (analytics ADR-006, amendment 2026-12-11).
 */
export function hasFlooredTwin({
  view,
  strategy,
}: {
  view: LangWatchQLViewDefinition;
  strategy: LangWatchQLDedupStrategy | undefined;
}): boolean {
  if (view.dedup.floorColumn === undefined) return false;
  if (view.dedup.floorKind === "keyed") return strategy === "latest-in-order";
  const isFlooredDedup = strategy !== undefined && FLOORED_DEDUP_STRATEGIES.has(strategy);
  return isFlooredDedup || view.join?.select !== undefined;
}

/**
 * Whether a bounded read of `view` is sent to its floored twin: it has one, by the strategy its
 * catalog entry pins, and a keyed twin only while `release_lwql_keyed_floor` is on for the run.
 */
export function isFloorable({
  view,
  keyedFloor,
}: {
  view: LangWatchQLViewDefinition;
  keyedFloor: boolean;
}): boolean {
  if (view.dedup.floorKind === "keyed" && !keyedFloor) return false;
  return hasFlooredTwin({ view, strategy: view.dedup.strategy });
}

function floorableViews({
  views,
  keyedFloor,
}: {
  views: readonly LangWatchQLViewDefinition[];
  keyedFloor: boolean;
}): { name: string; floorColumn: string }[] {
  return views.flatMap((view) =>
    view.dedup.floorColumn !== undefined && isFloorable({ view, keyedFloor })
      ? [{ name: view.name, floorColumn: view.dedup.floorColumn }]
      : [],
  );
}

/** Whether `sql` names a view with a keyed floor, so the run's keyed-floor flag can matter. */
export function namesKeyedFloorView({
  sql,
  views,
}: {
  sql: string;
  views: readonly LangWatchQLViewDefinition[];
}): boolean {
  const lowered = sql.toLowerCase();
  return views.some(
    (view) => view.dedup.floorKind === "keyed" && lowered.includes(view.name.toLowerCase()),
  );
}

/** The floored twins `views` provision, keyed ones included whatever a run's flag says. */
export function flooredViewNames(views: readonly LangWatchQLViewDefinition[]): string[] {
  return floorableViews({ views, keyedFloor: true }).map(({ name }) => flooredViewName(name));
}

/** The joins that keep every row of every side they join, so a WHERE bound filters it first. */
const INNER_JOINS = ["INNER", "COMMA", "CROSS"];
/** The leftmost table of these keeps its own rows; only its matches change. */
const LEFT_PRESERVING_JOINS = [...INNER_JOINS, "LEFT"];

type Span = { readonly start: number; readonly end: number };
type FloorableView = { readonly name: string; readonly floorColumn: string };
type Replacement = Span & { readonly text: string };
/** What every SELECT of one statement is checked against. */
type StatementFacts = {
  readonly sql: string;
  readonly database: string;
  readonly floorable: ReadonlyMap<string, FloorableView>;
  readonly withNames: ReadonlySet<string>;
  readonly aliases: ReadonlySet<string>;
  /** Lower-cased `database.table` of every column written as `database.table.column`. */
  readonly qualifiedColumnOwners: ReadonlySet<string>;
};

/** Where a node sits in the statement; every node the parser returns carries it. */
export function getSpan(node: SqlAstNode): Span {
  const { start, end } =
    (node.location as { start?: { offset?: unknown }; end?: { offset?: unknown } } | undefined) ??
    {};
  if (typeof start?.offset !== "number" || typeof end?.offset !== "number") {
    throw new Error(`LangWatchQL dedup floor: a ${node.type} node carries no location`);
  }
  return { start: start.offset, end: end.offset };
}

/**
 * Every node under `value` that `keep` accepts, skipping the fields that say nothing. A node
 * `enter` refuses is neither kept nor descended into.
 */
export function collectNodes(
  value: unknown,
  keep: (node: SqlAstNode) => boolean,
  enter: (node: SqlAstNode) => boolean = () => true,
): SqlAstNode[] {
  if (Array.isArray(value)) return value.flatMap((item) => collectNodes(item, keep, enter));
  return nodesOf(value)
    .filter(enter)
    .flatMap((node) => [
      ...(keep(node) ? [node] : []),
      ...Object.entries(node)
        .filter(([field]) => !METADATA_FIELDS.includes(field))
        .flatMap(([, child]) => collectNodes(child, keep, enter)),
    ]);
}

/** Whether a WHERE bound on the table at `index` holds before the FROM joins it to the rest. */
function filtersBeforeJoin(elements: readonly SqlAstNode[], index: number): boolean {
  const kinds = elements
    .slice(1)
    .flatMap((element) => nodesOf(element.table_join))
    .map((join) => String(join.kind));
  if (kinds.every((kind) => INNER_JOINS.includes(kind))) return true;
  return index === 0 && kinds.every((kind) => LEFT_PRESERVING_JOINS.includes(kind));
}

/** Matches the floor column as `qualifier.column`, or bare when nothing else could own it. */
function floorColumnMatcher({
  view,
  qualifier,
  isOnlyTable,
  aliases,
}: {
  view: FloorableView;
  qualifier: string;
  isOnlyTable: boolean;
  aliases: ReadonlySet<string>;
}): (identifier: SqlAstNode) => boolean {
  const isBareAllowed = isOnlyTable && !aliases.has(view.floorColumn);
  return (identifier) => {
    const parts = Array.isArray(identifier.name_parts)
      ? (identifier.name_parts as string[])
      : [String(identifier.name)];
    if (parts.length === 2) return parts[0] === qualifier && parts[1] === view.floorColumn;
    return isBareAllowed && parts.length === 1 && parts[0] === view.floorColumn;
  };
}

/** The floored reference for the table at `index`, when the SELECT bounds its floor column. */
function replacementsFor({
  elements,
  index,
  bounds,
  facts,
}: {
  elements: readonly SqlAstNode[];
  index: number;
  bounds: readonly SqlAstNode[];
  facts: StatementFacts;
}): Replacement[] {
  const [table] = nodesOf(nodesOf(elements[index]?.table_expression)[0]?.database_and_table_name);
  if (table?.type !== "TableIdentifier" || typeof table.name !== "string") return [];
  const written = typeof table.database === "string" ? table.database : undefined;
  const alias = typeof table.alias === "string" ? table.alias : undefined;
  const qualified = qualifyTableName({
    table: table.name,
    database: written,
    defaultDatabase: facts.database,
  });
  const view = facts.floorable.get(qualified);
  if (!view || (written === undefined && facts.withNames.has(table.name.toLowerCase()))) return [];
  // `db.view.column` would not resolve against the floored call, whose alias is the bare name.
  if (
    written !== undefined &&
    alias === undefined &&
    facts.qualifiedColumnOwners.has(`${written}.${table.name}`.toLowerCase())
  ) {
    return [];
  }
  if (!filtersBeforeJoin(elements, index)) return [];
  const qualifier = alias ?? table.name;
  // A SELECT alias of the same name would own `qualifier.column` instead of this table.
  if (facts.aliases.has(qualifier)) return [];

  const isColumn = floorColumnMatcher({
    view,
    qualifier,
    isOnlyTable: elements.length === 1,
    aliases: facts.aliases,
  });
  const [bound] = bounds.flatMap((conjunct) => lowerBoundsOf({ conjunct, isColumn }));
  const span = getSpan(table);
  const text = facts.sql.slice(span.start, span.end);
  if (!bound || !text.endsWith(table.name)) return [];

  const boundSpan = getSpan(bound);
  // The parameter is read as server-local time: a bound in another zone is moved into it first.
  const floor = `toTimeZone(toDateTime64((${facts.sql.slice(boundSpan.start, boundSpan.end)}), 3), timezone())`;
  const call =
    `${text.slice(0, text.length - table.name.length)}${flooredViewName(table.name)}` +
    `(${LWQL_FLOOR_PARAMETER} = ${floor})`;
  return [{ ...span, text: alias === undefined ? `${call} AS ${table.name}` : call }];
}

/** The floored references one SELECT's FROM gets. */
function replacementsIn({
  select,
  facts,
}: {
  select: SqlAstNode;
  facts: StatementFacts;
}): Replacement[] {
  const children = nodesOf(select.from)[0]?.children;
  const elements = Array.isArray(children) ? children.flatMap(nodesOf) : [];
  const bounds = conjuncts(select.where);
  return elements.flatMap((_, index) => replacementsFor({ elements, index, bounds, facts }));
}

/**
 * `sql` with each read of a floorable view that the same SELECT bounds below on the view's floor
 * column sent to its floored twin, from that bound. Any other read, and a statement that does not
 * parse, is sent as written. Run after the member-window scope, which reads the views by name.
 */
export function floorLangWatchQLDedup({
  sql,
  database,
  views,
  keyedFloor = false,
}: {
  sql: string;
  /** Where unqualified view names resolve. */
  database: string;
  views: readonly LangWatchQLViewDefinition[];
  /** Whether `release_lwql_keyed_floor` is on for every project the run reads. */
  keyedFloor?: boolean;
}): string {
  const candidates = floorableViews({ views, keyedFloor });
  const lowered = sql.toLowerCase();
  const isNamed = candidates.some(({ name }) => lowered.includes(name.toLowerCase()));
  if (!isNamed) return sql;
  const parsed = clickHouseSqlParser.parse(sql);
  if (!parsed.ok) return sql;

  const { statements } = parsed;
  // A FROM source's alias names a table, which a column reference cannot be shadowed by.
  const tableSources = new Set(
    collectNodes(statements, (node) => node.type === "TableExpression").flatMap((source) =>
      Object.values(source).flatMap(nodesOf),
    ),
  );
  const facts: StatementFacts = {
    sql,
    database,
    floorable: new Map(
      candidates.map((view) => [
        qualifyTableName({ table: view.name, defaultDatabase: database }),
        view,
      ]),
    ),
    qualifiedColumnOwners: new Set(
      collectNodes(statements, (node) => node.type === "Identifier").flatMap(({ name_parts }) =>
        Array.isArray(name_parts) && name_parts.length > 2
          ? [`${name_parts[0]}.${name_parts[1]}`.toLowerCase()]
          : [],
      ),
    ),
    withNames: new Set(
      collectNodes(statements, (node) => node.type === "WithElement").flatMap(({ name }) =>
        typeof name === "string" ? [name.trim().toLowerCase()] : [],
      ),
    ),
    aliases: new Set(
      collectNodes(
        statements,
        (node) =>
          typeof node.alias === "string" &&
          node.type !== "TableIdentifier" &&
          !tableSources.has(node),
      ).map(({ alias }) => String(alias)),
    ),
  };
  // By position, because the tree reaches a `WITH` body from more than one field.
  const byStart = new Map<number, Replacement>();
  for (const select of collectNodes(statements, (node) => node.type === "SelectQuery")) {
    for (const replacement of replacementsIn({ select, facts })) {
      byStart.set(replacement.start, replacement);
    }
  }
  return [...byStart.values()]
    .toSorted((left, right) => right.start - left.start)
    .reduce(
      (text, { start, end, text: replacement }) =>
        `${text.slice(0, start)}${replacement}${text.slice(end)}`,
      sql,
    );
}
