/**
 * LangWatchQL analytics SQL: sending a pass's read of a latest-in-order view to the view's
 * trace-ids twin, whose dedup reads only the traces the pass already holds (analytics ADR-006,
 * amendment 2026-11-24). @see specs/lwql/dedup-trace-ids.feature
 */
import { isLangWatchQLAggregateFunction } from "../features/app-functions/rules/langwatch-ql-functions.rules.ts";
import type { LangWatchQLViewDefinition } from "../services/langwatch-ql-catalog-shapes.service.ts";
import { clickHouseSqlParser, type SqlAstNode } from "./langwatch-ql-parser.rules.ts";
import { qualifyTableName } from "./langwatch-ql-policy.rules.ts";
import { collectNodes, getSpan } from "./lwql-dedup-floor.rules.ts";
import { nodesOf } from "./lwql-lower-bound.rules.ts";

/** The parameter a trace-ids twin takes the traces it reads in. */
export const LWQL_TRACE_IDS_PARAMETER = "lwql_trace_ids";

/** The view column a twin is cut by, and the one every pass restricts its rows by. */
export const LWQL_TRACE_ID_COLUMN = "TraceId";

const TRACE_IDS_SUFFIX = "__ids";

/** The trace-ids twin of a view: provisioned beside it, read only through this rewrite. */
export function traceIdsViewName(view: string): string {
  return `${view}${TRACE_IDS_SUFFIX}`;
}

/** Whether `relation`, bare or database-qualified, names a trace-ids twin. */
export function isTraceIdsViewName(relation: string): boolean {
  return relation.endsWith(TRACE_IDS_SUFFIX);
}

/** The view a trace-ids twin is cut from, else `relation` itself. */
export function traceIdsBaseViewName(relation: string): string {
  return isTraceIdsViewName(relation) ? relation.slice(0, -TRACE_IDS_SUFFIX.length) : relation;
}

/**
 * Whether a view gets a trace-ids twin: a `latest-in-order` dedup (whose subquery a caller's
 * filter cannot reach) keyed by the trace, or cut by the keys on the trace (`traceIdsCut`), so
 * the cut keeps or drops a key's versions together.
 */
export function hasTraceIdsTwin(view: LangWatchQLViewDefinition): boolean {
  return (
    view.dedup.strategy === "latest-in-order" &&
    (view.dedup.keyColumns.includes(LWQL_TRACE_ID_COLUMN) || view.dedup.traceIdsCut === "keyed")
  );
}

/** The trace-ids twins `views` provision. */
export function traceIdsViewNames(views: readonly LangWatchQLViewDefinition[]): string[] {
  return views.filter(hasTraceIdsTwin).map(({ name }) => traceIdsViewName(name));
}

/** SELECT clauses after which a row of the result is no longer one row of the FROM relation. */
const ROW_CHANGING_CLAUSES = [
  "group_by",
  "group_by_all",
  "having",
  "window",
  "qualify",
  "limit_by",
  "limit",
  "offset",
  "limit_with_ties",
  "distinct",
  "interpolate",
] as const;

/** Whether a SELECT field holds something: a node, a non-empty list, or a set flag. */
function isSet(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  return value !== undefined && value !== null && value !== false;
}

function isWindowCall(node: SqlAstNode): boolean {
  return (
    node.kind === "WINDOW_FUNCTION" ||
    node.is_window_function === true ||
    node.window_definition !== undefined ||
    node.window_name !== undefined
  );
}

/** Whether the SELECT's own clauses, not its subqueries, collapse rows into one. */
function aggregatesRows(select: SqlAstNode): boolean {
  const ownClauses = [select.select, select.where, select.prewhere, select.order_by];
  const calls = collectNodes(
    ownClauses,
    (node) => node.type === "Function",
    (node) => node.type !== "Subquery" && node.type !== "SelectWithUnionQuery",
  );
  return calls.some(
    (call) => typeof call.name === "string" && isLangWatchQLAggregateFunction(call.name),
  );
}

/** Whether a node names the trace column, bare or through the read it qualifies. */
function isTraceColumn({ node, qualifiers }: { node: SqlAstNode; qualifiers: readonly string[] }) {
  if (node.type !== "Identifier") return false;
  const parts = nameParts(node);
  if (parts.at(-1) !== LWQL_TRACE_ID_COLUMN) return false;
  return parts.length === 1 || qualifiers.includes(parts.slice(0, -1).join("."));
}

/** Whether every result row's `TraceId` is the view row's own: projected as is, renamed by none. */
function keepsTraceColumn({
  select,
  statements,
  qualifiers,
}: {
  select: SqlAstNode;
  statements: readonly SqlAstNode[];
  qualifiers: readonly string[];
}): boolean {
  const projection = Array.isArray(select.select) ? select.select.flatMap(nodesOf) : [];
  const traceColumn = projection.find(
    (node) =>
      (isTraceColumn({ node, qualifiers }) &&
        (node.alias === undefined || node.alias === LWQL_TRACE_ID_COLUMN)) ||
      (node.type === "Asterisk" && node.transformers === undefined),
  );
  if (!traceColumn) return false;
  const renamed = collectNodes(statements, (node) => node.alias === LWQL_TRACE_ID_COLUMN);
  return renamed.every((node) => node === traceColumn);
}

/** Whether a statement reads the result's rows straight from its FROM view, one row each. */
function readsRowsOneToOne({
  select,
  statements,
}: {
  select: SqlAstNode;
  statements: readonly SqlAstNode[];
}): boolean {
  if (ROW_CHANGING_CLAUSES.some((field) => isSet(select[field]))) return false;
  const orderBy = Array.isArray(select.order_by) ? select.order_by.flatMap(nodesOf) : [];
  if (orderBy.some((element) => isSet(element.with_fill))) return false;
  if (collectNodes(statements, (node) => node.type === "Function" && isWindowCall(node)).length) {
    return false;
  }
  return !aggregatesRows(select);
}

/** Fields of a FROM table that change which rows it gives. */
const TABLE_MODIFIERS = ["final", "sample_size", "sample_offset", "column_aliases"] as const;

/** The statement's top-level SELECTs: one for a plain statement, one per branch of a UNION. */
function topSelects(statements: readonly SqlAstNode[]): SqlAstNode[] {
  return statements.flatMap((statement) => {
    if (statement.type === "SelectQuery") return [statement];
    if (statement.type !== "SelectWithUnionQuery" || !Array.isArray(statement.selects)) return [];
    return statement.selects.flatMap(nodesOf).filter((select) => select.type === "SelectQuery");
  });
}

/** What a FROM reads plainly; none when anything joins, expands, samples or renames one. */
function plainExpressions(select: SqlAstNode): SqlAstNode[] {
  const children = nodesOf(select.from)[0]?.children;
  const elements = Array.isArray(children) ? children.flatMap(nodesOf) : [];
  const expressions = elements.flatMap((element) => nodesOf(element.table_expression));
  const isPlain =
    elements.every((element) => !isSet(element.table_join) && !isSet(element.array_join)) &&
    expressions.every((expression) => !TABLE_MODIFIERS.some((field) => isSet(expression[field])));
  return isPlain ? expressions : [];
}

/** The catalogued or other tables among `expressions`. */
function tablesOf(expressions: readonly SqlAstNode[]): SqlAstNode[] {
  return expressions
    .flatMap((expression) => nodesOf(expression.database_and_table_name))
    .filter((table) => table.type === "TableIdentifier" && typeof table.name === "string");
}

/** A table a SELECT reads, and the node that gives it its alias: itself, or its window. */
interface TableRead {
  readonly table: SqlAstNode;
  readonly holder: SqlAstNode;
}

/** Clauses a window's own SELECT never carries, beside those that change rows. */
const NON_WINDOW_CLAUSES = [...ROW_CHANGING_CLAUSES, "order_by", "with", "prewhere"] as const;

/** Whether a star's transformers only give columns other than `TraceId` another value. */
function keepsRowsAndTrace({ transformers }: SqlAstNode): boolean {
  const written = collectNodes(transformers, ({ type }) => type.includes("Transformer"));
  return written.every(
    ({ type, name }) =>
      type.startsWith("ColumnsReplaceTransformer") && name !== LWQL_TRACE_ID_COLUMN,
  );
}

/**
 * The table inside `(SELECT * FROM view WHERE ...) AS name`, which a pass's time window or a
 * restricted attribute puts around each view: a filter alone, whose star may replace a map, so its
 * rows are the view's own. Nothing for any other subquery.
 */
function windowedTables(wrapper: SqlAstNode): TableRead[] {
  const selects = topSelects(nodesOf(wrapper.query));
  const [select] = selects;
  if (typeof wrapper.alias !== "string" || selects.length !== 1 || !select) return [];
  const projection = Array.isArray(select.select) ? select.select.flatMap(nodesOf) : [];
  const [star] = projection;
  const isFilterAlone =
    projection.length === 1 &&
    star?.type === "Asterisk" &&
    keepsRowsAndTrace(star) &&
    (isSet(select.where) || isSet(star.transformers)) &&
    NON_WINDOW_CLAUSES.every((field) => !isSet(select[field]));
  if (!isFilterAlone) return [];
  return tablesOf(plainExpressions(select))
    .filter((table) => table.alias === undefined)
    .map((table) => ({ table, holder: wrapper }));
}

/** The tables a SELECT reads one row for one row: plainly, or inside a time window. */
function tableReads(select: SqlAstNode): TableRead[] {
  const expressions = plainExpressions(select);
  const tables = tablesOf(expressions).map((table) => ({ table, holder: table }));
  if (tables.length > 0 || expressions.length !== 1) return tables;
  return nodesOf(expressions[0]?.subquery).flatMap(windowedTables);
}

/** The name a SELECT's columns are qualified by: the alias it gave its read, else the table's. */
function qualifierOf({ table, holder }: TableRead): string {
  return typeof holder.alias === "string" ? holder.alias : String(table.name);
}

/** An identifier's name parts: `db`, `view` and `column` for `db.view.column`. */
function nameParts(node: SqlAstNode): string[] {
  return Array.isArray(node.name_parts) ? node.name_parts.map(String) : [String(node.name)];
}

/**
 * Whether anything could resolve past the twin's call: a column set or transformer (`*` with
 * `REPLACE`, `COLUMNS(...)`, a qualified star), the view's own name beside an alias, or, with
 * no alias, `db.view.column`: the call answers only to its alias. The window's own star may.
 */
function reachesPastTwin({
  statements,
  holder,
  name,
  alias,
}: {
  statements: readonly SqlAstNode[];
  holder: SqlAstNode;
  name: string;
  alias: string | undefined;
}): boolean {
  const isReplacing = (node: SqlAstNode) =>
    isSet(node.transformers) || node.type.startsWith("ColumnsReplaceTransformer");
  const ofWindow = new Set(collectNodes(nodesOf(holder.query), isReplacing));
  const reaching = collectNodes(statements, (node) => {
    if (ofWindow.has(node)) return false;
    if (/Columns|Transformer|^Qualified/.test(node.type) || isSet(node.transformers)) return true;
    if (node.type !== "Identifier") return false;
    const parts = nameParts(node);
    if (alias === undefined) return parts.length > 2;
    // `view.column`, `db.view.column`, and any subcolumn path under either.
    return parts.length > 1 && (parts[0] === name || (parts.length > 2 && parts[1] === name));
  });
  return reaching.length > 0;
}

/** The view read a twin may stand in for, under the name the statement gave it. */
interface TwinnableRead extends TableRead {
  readonly name: string;
  /** The database the view resolves in: as written, else the default. */
  readonly database: string;
}

/**
 * The statement's one plain table, when it is a twin-able view nothing else can name: not a
 * `WITH` of its name, and nothing that resolves past the twin's call ({@link reachesPastTwin}).
 */
function twinnableReads({
  statements,
  select,
  database,
  twinned,
}: {
  statements: readonly SqlAstNode[];
  select: SqlAstNode;
  database: string;
  twinned: ReadonlySet<string>;
}): TwinnableRead[] {
  const reads = tableReads(select);
  const [read] = reads;
  if (reads.length !== 1 || typeof read?.table.name !== "string") return [];
  const { table } = read;
  const name = read.table.name;
  const written = typeof table.database === "string" ? table.database : undefined;
  // A window is named after its view when the statement gave no alias.
  const qualifier = qualifierOf(read);
  const alias = qualifier === name ? undefined : qualifier;
  const qualified = qualifyTableName({
    table: name,
    database: written,
    defaultDatabase: database,
  });
  if (!twinned.has(qualified)) return [];
  const withNames = collectNodes(statements, (node) => node.type === "WithElement").map(
    ({ name }) => String(name).trim().toLowerCase(),
  );
  if (written === undefined && withNames.includes(name.toLowerCase())) return [];
  if (reachesPastTwin({ statements, holder: read.holder, name, alias })) return [];
  return [{ ...read, name, database: written ?? database }];
}

/** Whether cutting `read` by trace leaves every result row of the kept traces as it was. */
function cutKeepsRows({
  statements,
  select,
  read,
}: {
  statements: readonly SqlAstNode[];
  select: SqlAstNode;
  read: TwinnableRead;
}): boolean {
  const qualifier = qualifierOf(read);
  // A trace subquery's own FROM names nothing outside it, so its alias shadows nothing.
  const subqueryReads = traceSubqueries({ select, qualifiers: [qualifier] })
    .flatMap((query) => topSelects([query]))
    .flatMap(tableReads);
  const reads = new Set([read, ...subqueryReads].flatMap(({ table, holder }) => [table, holder]));
  const shadowed = collectNodes(statements, (node) => !reads.has(node) && node.alias === qualifier);
  return (
    shadowed.length === 0 &&
    readsRowsOneToOne({ select, statements }) &&
    keepsTraceColumn({ select, statements, qualifiers: [qualifier] })
  );
}

/** A statement as a pass sends it, and the trace-ids twins it reads. */
export interface LangWatchQLTraceIdsCut {
  readonly sql: string;
  /** The twins it reads, each as `database.name`; empty, `sql` is as written. */
  readonly twins: readonly string[];
}

/** One replacement in the statement's text, and the twin it makes the statement read, if any. */
interface TextEdit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly twin: string | undefined;
}

/** The edit reading `read` through its twin, aliased to its view's name; none if it cannot. */
function findTwinEdits({
  sql,
  read,
  traceIds,
}: {
  sql: string;
  read: TwinnableRead;
  traceIds: string;
}): TextEdit[] {
  const span = getSpan(read.table);
  const text = sql.slice(span.start, span.end);
  if (!text.endsWith(read.name)) return [];
  const twinName = traceIdsViewName(read.name);
  const call =
    `${text.slice(0, text.length - read.name.length)}${twinName}` +
    `(${LWQL_TRACE_IDS_PARAMETER} = ${traceIds})`;
  const replacement = read.table.alias === undefined ? `${call} AS ${read.name}` : call;
  return [{ ...span, text: replacement, twin: `${read.database}.${twinName}` }];
}

/** A function call's arguments, in order. */
function argumentsOf(call: SqlAstNode): SqlAstNode[] {
  return Array.isArray(call.arguments) ? call.arguments.flatMap(nodesOf) : [];
}

/** The statement's `TraceId [NOT] IN (subquery)` conditions on the outer read's own trace. */
function traceSubqueries({
  select,
  qualifiers,
}: {
  select: SqlAstNode;
  qualifiers: readonly string[];
}): SqlAstNode[] {
  return collectNodes(
    [select.where, select.prewhere],
    (node) => {
      if (node.type !== "Function" || (node.name !== "in" && node.name !== "notIn")) return false;
      const [left, right] = argumentsOf(node);
      return (
        left !== undefined &&
        isTraceColumn({ node: left, qualifiers }) &&
        right?.type === "Subquery"
      );
    },
    // A lambda's parameter can shadow `TraceId`, so nothing inside a lambda is the outer trace.
    (node) => node.type !== "Subquery" && !(node.type === "Function" && node.name === "lambda"),
  ).flatMap((condition) => nodesOf(argumentsOf(condition)[1]?.query));
}

/**
 * The edits that cut one `TraceId IN (SELECT TraceId FROM view WHERE ...)` subquery to the
 * traces: its WHERE gains the trace condition, and its view is read through its twin when it
 * has one. Exact: the outer pass keeps only those traces, and the subquery decides only them.
 */
function subqueryEdits({
  sql,
  statements,
  query,
  database,
  twinned,
  traceIds,
}: {
  sql: string;
  /** The whole statement: a `WITH` anywhere in it can name what the subquery reads. */
  statements: readonly SqlAstNode[];
  query: SqlAstNode;
  database: string;
  twinned: ReadonlySet<string>;
  traceIds: string;
}): TextEdit[] {
  const selects = topSelects([query]);
  const [select] = selects;
  const reads = select ? tableReads(select) : [];
  const [table] = reads;
  if (selects.length !== 1 || !select || !table || reads.length !== 1) return [];
  const [where] = nodesOf(select.where);
  const qualifiers = [qualifierOf(table)];
  if (
    !where ||
    !readsRowsOneToOne({ select, statements: [query] }) ||
    !keepsTraceColumn({ select, statements: [query], qualifiers })
  ) {
    return [];
  }
  const span = getSpan(where);
  const condition = sql.slice(span.start, span.end);
  const whereEdit: TextEdit = {
    ...span,
    text: `${LWQL_TRACE_ID_COLUMN} IN (${traceIds}) AND (${condition})`,
    twin: undefined,
  };
  const [read] = twinnableReads({ statements, select, database, twinned });
  const readEdits = read ? findTwinEdits({ sql, read, traceIds }) : [];
  return [...readEdits, whereEdit];
}

/** `sql` with `edits` applied; they never overlap. */
function applyEdits({ sql, edits }: { sql: string; edits: readonly TextEdit[] }): string {
  return [...edits]
    .toSorted((left, right) => right.start - left.start)
    .reduce((text, edit) => `${text.slice(0, edit.start)}${edit.text}${text.slice(edit.end)}`, sql);
}

/**
 * `sql` with its FROM view read through its trace-ids twin, cut by `traceIds`, when the cut
 * cannot change a row of those traces ({@link cutKeepsRows}), and its trace subqueries cut to
 * the same traces ({@link subqueryEdits}). Anything else is sent as written.
 */
export function restrictLangWatchQLToTraceIds({
  sql,
  database,
  views,
  traceIds,
}: {
  sql: string;
  /** Where unqualified view names resolve. */
  database: string;
  views: readonly LangWatchQLViewDefinition[];
  traceIds: string;
}): LangWatchQLTraceIdsCut {
  const asWritten = { sql, twins: [] };
  const twinned = new Set(
    views
      .filter(hasTraceIdsTwin)
      .map((view) => qualifyTableName({ table: view.name, defaultDatabase: database })),
  );
  const parsed = twinned.size === 0 ? undefined : clickHouseSqlParser.parse(sql);
  if (!parsed?.ok) return asWritten;
  const { statements } = parsed;
  const selects = topSelects(statements);
  const [select] = selects;
  if (statements.length !== 1 || selects.length !== 1 || !select) return asWritten;
  const [read] = twinnableReads({ statements, select, database, twinned });
  if (!read || !cutKeepsRows({ statements, select, read })) return asWritten;
  const [outer] = findTwinEdits({ sql, read, traceIds });
  if (!outer) return asWritten;
  const inner = traceSubqueries({ select, qualifiers: [qualifierOf(read)] }).flatMap((query) =>
    subqueryEdits({ sql, statements, query, database, twinned, traceIds }),
  );
  const edits = [outer, ...inner];
  return {
    sql: applyEdits({ sql, edits }),
    twins: [...new Set(edits.flatMap(({ twin }) => (twin === undefined ? [] : [twin])))],
  };
}

/** The sentences ClickHouse names a missing or ungranted relation in, each capturing it. */
const REFUSED_RELATION_PATTERNS: readonly RegExp[] = [
  /Unknown table function [`'"]?([\w.`]+)/,
  /Unknown table expression identifier [`'"]?([\w.`]+)/,
  /Table [`'"]?([\w.`]+?)[`'"]? does(?:n't| not) exist/,
  /grant .*? ON [`'"]?([\w.`]+)/s,
];

/**
 * Whether a ClickHouse refusal names `twin` (`database.name`) as the relation it lacks or may not
 * read: compared whole, qualified or bare, and read before any echo of the query (`in scope`).
 */
export function refusalNamesTwin({ message, twin }: { message: string; twin: string }): boolean {
  const [head = ""] = message.split(/\bin scope\b/i);
  const expected = twin.toLowerCase();
  const bare = expected.slice(expected.indexOf(".") + 1);
  return REFUSED_RELATION_PATTERNS.some((pattern) => {
    const named = pattern.exec(head)?.[1]?.replace(/[`'"]/g, "").replace(/\.+$/, "").toLowerCase();
    if (named === undefined) return false;
    return named.includes(".") ? named === expected : named === bare;
  });
}
