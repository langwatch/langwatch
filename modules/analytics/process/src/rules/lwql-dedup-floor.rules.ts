/**
 * LangWatchQL analytics SQL: sending a read bounded below on a view's floor column to the view's
 * floored twin, whose dedup reads only the versions from that bound (analytics ADR-005).
 * @see specs/lwql/dedup-floor.feature
 */
import type { LangWatchQLViewDefinition } from "../services/langwatch-ql-catalog-shapes.service.ts";
import { clickHouseSqlParser, type SqlAstNode } from "./langwatch-ql-parser.rules.ts";
import { qualifyTableName } from "./langwatch-ql-policy.rules.ts";
import {
  type LangWatchQLFloorSite,
  METADATA_FIELDS,
} from "./langwatch-ql-validation-shape.rules.ts";
import {
  conjuncts,
  type LangWatchQLBoundPair,
  lowerBoundPairsOf,
  nodesOf,
  upperBoundPairsOf,
} from "./lwql-lower-bound.rules.ts";
import {
  FLOORED_DEDUP_STRATEGIES,
  type LangWatchQLDedupStrategy,
  type LangWatchQLKeyedFloorFlag,
  type LangWatchQLKeyedFloorGate,
  LWQL_DEFAULT_DEDUP_STRATEGY,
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

/**
 * Whether a floor column of `type` holds a YYYYMM month rather than a time, as a rollup's
 * partition month does: its twin compares the month of its bound, and a bound is a month.
 */
export function isMonthFloorType(type: string): boolean {
  return /^U?Int32$/.test(type);
}

/** The view a floored twin is cut from (whose columns it carries), else `relation` itself. */
export function baseViewName(relation: string): string {
  return isFlooredViewName(relation) ? relation.slice(0, -FLOOR_SUFFIX.length) : relation;
}

/**
 * Whether a view read under `strategy` gets a floored twin: it declares a floor column, and its
 * dedup (FINAL only without a join), join's derived relation or rollup GROUP BY reads the bound
 * (ADR-005); a keyed one only under latest-in-order or in-tuple (ADR-006, 2026-12-11).
 */
export function hasFlooredTwin({
  view,
  strategy,
}: {
  view: LangWatchQLViewDefinition;
  strategy: LangWatchQLDedupStrategy | undefined;
}): boolean {
  if (view.dedup.floorColumn === undefined) return false;
  if (view.dedup.floorKind === "keyed") {
    return strategy === "latest-in-order" || strategy === "in-tuple";
  }
  const isFlooredDedup = strategy !== undefined && FLOORED_DEDUP_STRATEGIES.has(strategy);
  const isFlooredFinal =
    strategy === "final" && !view.join && !view.dedup.aggregating && !view.postgres;
  // A rollup's partitions hold each key's newest state last, so cutting older ones changes none.
  const isFlooredRollup =
    view.dedup.aggregating === true && strategy !== "settled" && !view.join && !view.postgres;
  return isFlooredDedup || isFlooredFinal || isFlooredRollup || view.join?.select !== undefined;
}

/**
 * Whether a bounded read of `view` is sent to its floored twin: it has one, by the strategy its
 * catalog entry pins or else the default, and a keyed twin behind a release flag only while
 * that flag is on.
 */
export function isFloorable({
  view,
  keyedFloor,
}: {
  view: LangWatchQLViewDefinition;
  keyedFloor: LangWatchQLKeyedFloorGate;
}): boolean {
  const { floorFlag } = view.dedup;
  if (view.dedup.floorKind === "keyed" && floorFlag !== undefined) {
    const isOpen = typeof keyedFloor === "boolean" ? keyedFloor : keyedFloor.has(floorFlag);
    if (!isOpen) return false;
  }
  // Provisioning renders an unpinned view with SHIPPED_LWQL_DEDUP, which is this default.
  return hasFlooredTwin({ view, strategy: view.dedup.strategy ?? LWQL_DEFAULT_DEDUP_STRATEGY });
}

function floorableViews({
  views,
  keyedFloor,
}: {
  views: readonly LangWatchQLViewDefinition[];
  keyedFloor: LangWatchQLKeyedFloorGate;
}): FloorableView[] {
  return views.flatMap((view) => {
    const { floorColumn } = view.dedup;
    if (floorColumn === undefined || !isFloorable({ view, keyedFloor })) return [];
    const type = view.columns.find(({ name }) => name === floorColumn)?.type ?? "";
    return [{ name: view.name, floorColumn, isMonth: isMonthFloorType(type) }];
  });
}

/** The release flags of the flagged keyed-floor views `sql` names: all a run needs to ask. */
export function keyedFloorFlagsNamed({
  sql,
  views,
}: {
  sql: string;
  views: readonly LangWatchQLViewDefinition[];
}): Set<LangWatchQLKeyedFloorFlag> {
  const lowered = sql.toLowerCase();
  return new Set(
    views.flatMap(({ name, dedup }) => {
      const isNamedKeyed = dedup.floorKind === "keyed" && lowered.includes(name.toLowerCase());
      return isNamedKeyed && dedup.floorFlag !== undefined ? [dedup.floorFlag] : [];
    }),
  );
}

/** The floored twins `views` provision, keyed ones included whatever a run's flags say. */
export function flooredViewNames(views: readonly LangWatchQLViewDefinition[]): string[] {
  return floorableViews({ views, keyedFloor: true }).map(({ name }) => flooredViewName(name));
}

/** The joins that keep every row of every side they join, so a WHERE bound filters it first. */
const INNER_JOINS = ["INNER", "COMMA", "CROSS"];
/** The leftmost table of these keeps its own rows; only its matches change. */
const LEFT_PRESERVING_JOINS = [...INNER_JOINS, "LEFT"];

type Span = { readonly start: number; readonly end: number };
type FloorableView = {
  readonly name: string;
  readonly floorColumn: string;
  /** Whether the floor column is a YYYYMM month, so the bound is one too. */
  readonly isMonth: boolean;
};
type Replacement = Span & { readonly text: string };
/** The column sets a `database.view` qualifier can own. */
const COLUMN_SETS = ["QualifiedAsterisk", "QualifiedColumnsRegexpMatcher"];

/** What every SELECT of one statement is checked against, whatever the catalog holds. */
export type FloorStatementFacts = {
  readonly sql: string;
  readonly database: string;
  /** Exactly as written: ClickHouse matches a `WITH` name in its exact letter case. */
  readonly withNames: ReadonlySet<string>;
  readonly aliases: ReadonlySet<string>;
  /** Lower-cased `database.table` of every `database.table.column` or `database.table.*`. */
  readonly qualifiedColumnOwners: ReadonlySet<string>;
  /** The qualifier of every `qualifier.column` or `qualifier.*`, as written. */
  readonly qualifiers: ReadonlySet<string>;
};

/**
 * One FROM table the rewrite may send to its floored twin, before the catalog is asked: the
 * twin is read when its view is floorable and `bounds` holds the view's floor column.
 */
export type FloorSite = {
  readonly table: SqlAstNode;
  /** `database.table`, lowercased, as the catalog's floorable views are keyed. */
  readonly qualified: string;
  /** Its alias, else its name as written: what qualifies its columns. */
  readonly qualifier: string;
  readonly alias: string | undefined;
  /** Each of its columns the SELECT's WHERE bounds below, as written, to every bound on it. */
  readonly bounds: ReadonlyMap<string, readonly SqlAstNode[]>;
  /** The same, bounded above. */
  readonly upperBounds: ReadonlyMap<string, readonly SqlAstNode[]>;
  /** Whether its twin takes its name as an alias: not where a SELECT alias holds the name. */
  readonly keepsName: boolean;
};

/** Where a node sits in the statement: none for a tree built without locations. */
function spansOf(node: SqlAstNode): Span[] {
  const { start, end } =
    (node.location as { start?: { offset?: unknown }; end?: { offset?: unknown } } | undefined) ??
    {};
  if (typeof start?.offset !== "number" || typeof end?.offset !== "number") return [];
  return [{ start: start.offset, end: end.offset }];
}

/** Where a node sits in the statement; every node the parser returns carries it. */
export function getSpan(node: SqlAstNode): Span {
  const [span] = spansOf(node);
  if (!span) throw new Error(`LangWatchQL dedup floor: a ${node.type} node carries no location`);
  return span;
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

/**
 * Whether a WHERE bound on the table at `index` holds before the FROM joins it to the rest. Not on
 * the right of an ASOF join: it picks the nearest row first, so a row cut early lets another match.
 */
function filtersBeforeJoin(elements: readonly SqlAstNode[], index: number): boolean {
  const [ownJoin] = nodesOf(elements[index]?.table_join);
  if (ownJoin?.strictness === "ASOF") return false;
  const kinds = elements
    .slice(1)
    .flatMap((element) => nodesOf(element.table_join))
    .map((join) => String(join.kind));
  if (kinds.every((kind) => INNER_JOINS.includes(kind))) return true;
  return index === 0 && kinds.every((kind) => LEFT_PRESERVING_JOINS.includes(kind));
}

/** The column `identifier` names on the table `qualifier` names; bare when nothing else can. */
function boundColumnOf({
  identifier,
  qualifier,
  isOnlyTable,
  aliases,
}: {
  identifier: SqlAstNode;
  qualifier: string;
  isOnlyTable: boolean;
  aliases: ReadonlySet<string>;
}): string[] {
  if (identifier.type !== "Identifier") return [];
  const parts = Array.isArray(identifier.name_parts)
    ? identifier.name_parts.map(String)
    : [String(identifier.name)];
  const [first, second] = parts;
  if (parts.length === 2 && first === qualifier && second !== undefined) return [second];
  const isBare = parts.length === 1 && first !== undefined;
  return isBare && isOnlyTable && !aliases.has(first) ? [first] : [];
}

/** Each column `pairs` bounds on the table `qualifier` names, to every bound on it. */
function boundsOn({
  pairs,
  qualifier,
  isOnlyTable,
  aliases,
}: {
  pairs: readonly LangWatchQLBoundPair[];
  qualifier: string;
  isOnlyTable: boolean;
  aliases: ReadonlySet<string>;
}): Map<string, SqlAstNode[]> {
  const bounds = new Map<string, SqlAstNode[]>();
  for (const { column, bound } of pairs) {
    for (const name of boundColumnOf({ identifier: column, qualifier, isOnlyTable, aliases })) {
      bounds.set(name, [...(bounds.get(name) ?? []), bound]);
    }
  }
  return bounds;
}

/** Whether the statement keeps the table's name from resolving to the floored call. */
function isNameKeptOffTwin({
  name,
  written,
  alias,
  facts,
}: {
  name: string;
  written: string | undefined;
  alias: string | undefined;
  facts: FloorStatementFacts;
}): boolean {
  if (written === undefined) return facts.withNames.has(name);
  // `db.view.column` would not resolve against the floored call, whose alias is the bare name.
  return alias === undefined && facts.qualifiedColumnOwners.has(`${written}.${name}`.toLowerCase());
}

/** The FROM table at `index` as a site, unless something keeps its bound off a twin. */
function floorSiteAt({
  elements,
  index,
  where,
  facts,
}: {
  elements: readonly SqlAstNode[];
  index: number;
  where: readonly SqlAstNode[];
  facts: FloorStatementFacts;
}): FloorSite[] {
  const [table] = nodesOf(nodesOf(elements[index]?.table_expression)[0]?.database_and_table_name);
  if (table?.type !== "TableIdentifier" || typeof table.name !== "string") return [];
  const written = typeof table.database === "string" ? table.database : undefined;
  const alias = typeof table.alias === "string" ? table.alias : undefined;
  if (isNameKeptOffTwin({ name: table.name, written, alias, facts })) return [];
  if (!filtersBeforeJoin(elements, index)) return [];
  const qualifier = alias ?? table.name;
  // A SELECT alias of the same name would own `qualifier.column` instead of this table, so only
  // a bare bound reaches it, and only on a table its statement never qualifies a column by.
  const isNameShadowed = facts.aliases.has(qualifier);
  if (isNameShadowed && (alias !== undefined || facts.qualifiers.has(qualifier))) return [];
  const [span] = spansOf(table);
  if (!span || !facts.sql.slice(span.start, span.end).endsWith(table.name)) return [];

  // An ARRAY JOIN is an element of the FROM too, but names no table a bare column could be of.
  const tables = elements.filter((element) => nodesOf(element.table_expression).length > 0);
  const isOnlyTable = tables.length === 1;
  const named = { qualifier, isOnlyTable, aliases: facts.aliases };
  const bounds = boundsOn({ ...named, pairs: where.flatMap(lowerBoundPairsOf) });
  if (bounds.size === 0) return [];
  const upperBounds = boundsOn({ ...named, pairs: where.flatMap(upperBoundPairsOf) });
  const qualified = qualifyTableName({
    table: table.name,
    database: written,
    defaultDatabase: facts.database,
  });
  const keepsName = !isNameShadowed;
  return [{ table, qualified, qualifier, alias, bounds, upperBounds, keepsName }];
}

/**
 * The tables of one SELECT's FROM whose WHERE lower bounds the floor rewrite may carry into a
 * twin. The one answer to "would this read be floored": the rewrite reads it, and so does the
 * window rule, through the walk's blocks (analytics ADR-005, ADR-010). PREWHERE is not read.
 */
export function floorSitesOf({
  select,
  facts,
}: {
  select: SqlAstNode;
  facts: FloorStatementFacts;
}): FloorSite[] {
  const children = nodesOf(select.from)[0]?.children;
  const elements = Array.isArray(children) ? children.flatMap(nodesOf) : [];
  const where = conjuncts(select.where);
  return elements.flatMap((_, index) => floorSiteAt({ elements, index, where, facts }));
}

/** One SELECT's floor sites, as the walk records them on its block. */
export function floorSiteRecordsOf({
  select,
  facts,
}: {
  select: SqlAstNode;
  facts: FloorStatementFacts;
}): LangWatchQLFloorSite[] {
  return floorSitesOf({ select, facts }).map(({ qualified, qualifier, bounds }) => ({
    table: qualified,
    qualifier: qualifier.toLowerCase(),
    boundColumns: [...bounds.keys()],
  }));
}

/** The facts every SELECT of `statements` is checked against. */
export function floorStatementFacts({
  sql,
  database,
  statements,
}: {
  sql: string;
  /** Where unqualified view names resolve. */
  database: string;
  statements: readonly SqlAstNode[];
}): FloorStatementFacts {
  // A FROM source's alias names a table, which a column reference cannot be shadowed by.
  const tableSources = new Set(
    collectNodes(statements, (node) => node.type === "TableExpression").flatMap((source) =>
      Object.values(source).flatMap(nodesOf),
    ),
  );
  const identifierParts = collectNodes(statements, (node) => node.type === "Identifier").flatMap(
    ({ name_parts }) => (Array.isArray(name_parts) ? [name_parts.map(String)] : []),
  );
  const columnOwners = identifierParts.flatMap((parts) =>
    parts.length > 2 ? [`${parts[0]}.${parts[1]}`.toLowerCase()] : [],
  );
  // `db.view.*` carries its owner as a two-part qualifier.
  const columnSetQualifiers = collectNodes(statements, (node) => COLUMN_SETS.includes(node.type))
    .flatMap(({ qualifier }) => nodesOf(qualifier))
    .flatMap(({ name_parts, name }) =>
      Array.isArray(name_parts) ? [name_parts.map(String)] : [[String(name)]],
    );
  const columnSetOwners = columnSetQualifiers.flatMap((parts) =>
    parts.length === 2 ? [parts.join(".").toLowerCase()] : [],
  );
  return {
    sql,
    database,
    qualifiedColumnOwners: new Set([...columnOwners, ...columnSetOwners]),
    qualifiers: new Set(
      [...identifierParts.filter((parts) => parts.length === 2), ...columnSetQualifiers].map(
        ([first]) => String(first),
      ),
    ),
    withNames: new Set(
      collectNodes(statements, (node) => node.type === "WithElement").flatMap(({ name }) =>
        typeof name === "string" ? [name] : [],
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
}

/** A twin's argument for one bound: the instant it names, in the zone its parameter is read in. */
export function instantArgumentOf({
  bound,
  sql,
  isMonth = false,
  zone = "timezone()",
}: {
  bound: SqlAstNode;
  sql: string;
  isMonth?: boolean;
  /** The parameter's zone, as SQL: the server's own, unless its type names one. */
  zone?: string;
}): string {
  const { start, end } = getSpan(bound);
  const written = sql.slice(start, end);
  // A month bound starts the parameter at its first day, whose month the twin compares.
  const instant = isMonth
    ? `makeDate(intDiv((${written}), 100), (${written}) % 100, 1)`
    : `(${written})`;
  // The argument travels as text without a zone: a bound in another zone is moved into it first.
  return `toTimeZone(toDateTime64(${instant}, 3), ${zone})`;
}

/** The floored reference a site gets, when its view is floorable and the site bounds its floor. */
function replacementFor({
  site,
  floorable,
  sql,
}: {
  site: FloorSite;
  floorable: ReadonlyMap<string, FloorableView>;
  sql: string;
}): Replacement[] {
  const view = floorable.get(site.qualified);
  const bounds = view ? (site.bounds.get(view.floorColumn) ?? []) : [];
  if (!view || bounds.length === 0) return [];
  const { table, alias } = site;
  const name = String(table.name);
  const span = getSpan(table);
  const text = sql.slice(span.start, span.end);
  const floors = bounds.map((bound) => instantArgumentOf({ bound, sql, isMonth: view.isMonth }));
  // The WHERE keeps only rows past every bound, so the latest one is the floor.
  const floor = floors.length === 1 ? floors.join("") : `greatest(${floors.join(", ")})`;
  const call =
    `${text.slice(0, text.length - name.length)}${flooredViewName(name)}` +
    `(${LWQL_FLOOR_PARAMETER} = ${floor})`;
  const isNamed = alias === undefined && site.keepsName;
  return [{ ...span, text: isNamed ? `${call} AS ${name}` : call }];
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
  /** The flagged keyed floors the run reads: the release flags on for every project it reads. */
  keyedFloor?: LangWatchQLKeyedFloorGate;
}): string {
  const candidates = floorableViews({ views, keyedFloor });
  const lowered = sql.toLowerCase();
  const isNamed = candidates.some(({ name }) => lowered.includes(name.toLowerCase()));
  if (!isNamed) return sql;
  const parsed = clickHouseSqlParser.parse(sql);
  if (!parsed.ok) return sql;

  const { statements } = parsed;
  const facts = floorStatementFacts({ sql, database, statements });
  const floorable = new Map(
    candidates.map((view) => [
      qualifyTableName({ table: view.name, defaultDatabase: database }),
      view,
    ]),
  );
  // By position, because the tree reaches a `WITH` body from more than one field.
  const byStart = new Map<number, Replacement>();
  for (const select of collectNodes(statements, (node) => node.type === "SelectQuery")) {
    const sites = floorSitesOf({ select, facts });
    for (const replacement of sites.flatMap((site) => replacementFor({ site, floorable, sql }))) {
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
