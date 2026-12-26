/**
 * LangWatchQL analytics SQL: sending a statement that reads no joined column of a view to the
 * view's unjoined twin, which holds the same rows without the join (analytics ADR-012).
 * @see modules/analytics/specs/lwql-unused-join.feature
 */
import type { LangWatchQLViewDefinition } from "../services/langwatch-ql-catalog-shapes.service.ts";
import { clickHouseSqlParser, type SqlAstNode } from "./langwatch-ql-parser.rules.ts";
import { qualifyTableName } from "./langwatch-ql-policy.rules.ts";
import type { LangWatchQLQueryBlock } from "./langwatch-ql-validation-shape.rules.ts";
import {
  collectNodes,
  type FloorStatementFacts,
  floorStatementFacts,
  getSpan,
} from "./lwql-dedup-floor.rules.ts";
import { nodesOf } from "./lwql-lower-bound.rules.ts";

const UNJOINED_SUFFIX = "__unjoined";

/** The part of a statement's walk that says which columns it reads. */
type ColumnReads = Pick<LangWatchQLQueryBlock, "tables" | "writtenNames" | "columnSetQualifiers">;

/** The unjoined twin of a view: provisioned beside it, read only through this rewrite. */
export function unjoinedViewName(view: string): string {
  return `${view}${UNJOINED_SUFFIX}`;
}

/**
 * The definition a view's unjoined twin renders from: the view without its join and without the
 * columns read through it. None unless the join is `LEFT` and proven to match at most one row.
 */
export function deriveUnjoinedView(
  view: LangWatchQLViewDefinition,
): LangWatchQLViewDefinition | undefined {
  const { join, ...unjoined } = view;
  if (join?.kind !== "LEFT" || join.matchesAtMostOneRow !== true) return undefined;
  return {
    ...unjoined,
    name: unjoinedViewName(view.name),
    columns: view.columns.filter((column) => !column.joinedSourceColumns?.length),
  };
}

/** The unjoined twins `views` provision. */
export function unjoinedViewNames(views: readonly LangWatchQLViewDefinition[]): string[] {
  return views.flatMap((view) => deriveUnjoinedView(view)?.name ?? []);
}

/**
 * Whether any block may read a column of `view` that comes from its join. Asked of the whole
 * statement, not of one read: a column set, a joined column's name in any part of any name, or
 * the view's row named as a value (`untuple(e)`) keeps the join on every read of the view.
 */
function mayReadJoinedColumn({
  view,
  qualified,
  blocks,
}: {
  view: LangWatchQLViewDefinition;
  /** `database.view`, lowercased, as the walk records a table. */
  qualified: string;
  blocks: readonly ColumnReads[];
}): boolean {
  const joined = new Set(
    view.columns
      .filter((column) => column.joinedSourceColumns?.length)
      .map((column) => column.name.toLowerCase()),
  );
  const aliases = blocks
    .flatMap((block) => block.tables)
    .flatMap(({ table, alias }) => (table === qualified && alias !== undefined ? [alias] : []));
  const rowNames = new Set([qualified, view.name.toLowerCase(), ...aliases]);
  return blocks.some(
    ({ writtenNames, columnSetQualifiers }) =>
      columnSetQualifiers.length > 0 ||
      writtenNames.some(
        (name) => rowNames.has(name) || name.split(".").some((part) => joined.has(part)),
      ),
  );
}

/** `AS t (a, b)`, which names columns by position; the parser drops the list without a trace. */
const POSITIONAL_COLUMN_ALIASES = /^\s+(?:AS\s+)?(?:`[^`]+`|"[^"]+"|\w+)\s*\(/i;

/** `NATURAL JOIN` matches on every shared column; the parser reads the word as an alias. */
const NATURAL_JOIN = /\bnatural\b/i;

/** The names two sources of one FROM go by. As an alias, ClickHouse refuses such a name. */
function findRepeatedSourceNames(statements: readonly SqlAstNode[]): ReadonlySet<string> {
  const repeated = collectNodes(statements, (node) => nodesOf(node.from).length > 0)
    .flatMap(({ from }) => nodesOf(from))
    .flatMap(({ children }) => {
      const names = (Array.isArray(children) ? children : [])
        .flatMap(nodesOf)
        .flatMap((element) => nodesOf(element.table_expression))
        .flatMap((source) => Object.values(source).flatMap(nodesOf))
        .map(({ alias, name }) => alias ?? name)
        .filter((name) => typeof name === "string");
      return names.filter((name, index) => names.indexOf(name) !== index);
    });
  return new Set(repeated);
}

/** The edit that reads `table` through its unjoined twin, unless a name would stop resolving. */
function unjoinedEdit({
  table,
  facts,
  repeatedNames,
  unread,
}: {
  table: SqlAstNode;
  facts: FloorStatementFacts;
  repeatedNames: ReadonlySet<string>;
  /** The views whose join the statement does not read, as `database.view`, lowercased. */
  unread: ReadonlySet<string>;
}): { start: number; end: number; text: string }[] {
  const { name, database, alias } = table;
  if (table.type !== "TableIdentifier" || typeof name !== "string") return [];
  const written = typeof database === "string" ? database : undefined;
  const qualified = qualifyTableName({
    table: name,
    ...(written === undefined ? {} : { database: written }),
    defaultDatabase: facts.database,
  });
  if (!unread.has(qualified)) return [];
  if (written === undefined && facts.withNames.has(name.toLowerCase())) return [];
  const { start, end } = getSpan(table);
  const text = facts.sql.slice(start, end);
  // A quoted name ends in its quote, so it is left as written.
  if (!text.endsWith(name)) return [];
  const twin = `${text.slice(0, text.length - name.length)}${unjoinedViewName(name)}`;
  if (typeof alias === "string") {
    return POSITIONAL_COLUMN_ALIASES.test(facts.sql.slice(end)) ? [] : [{ start, end, text: twin }];
  }
  // The twin takes the view's name as an alias, which `db.view.column` would not resolve against.
  const isNameTaken =
    facts.aliases.has(name) ||
    facts.qualifiedColumnOwners.has(qualified) ||
    repeatedNames.has(name);
  return isNameTaken ? [] : [{ start, end, text: `${twin} AS ${name}` }];
}

/**
 * `sql` with each view whose joined columns `blocks` never read sent to its unjoined twin. Anything
 * in doubt is left as written. Run after the member-window scope, whose own `SELECT *` is not the
 * caller's: `blocks` is the walk of the statement before it, and none of them means unknown.
 */
export function skipUnusedLangWatchQLJoins({
  sql,
  database,
  views,
  blocks,
}: {
  sql: string;
  /** Where unqualified view names resolve. */
  database: string;
  views: readonly LangWatchQLViewDefinition[];
  blocks: readonly ColumnReads[];
}): string {
  if (blocks.length === 0 || NATURAL_JOIN.test(sql)) return sql;
  const lowered = sql.toLowerCase();
  const unread = new Set(
    views
      .filter((view) => lowered.includes(view.name.toLowerCase()) && deriveUnjoinedView(view))
      .map((view) => ({
        view,
        qualified: qualifyTableName({ table: view.name, defaultDatabase: database }),
      }))
      .filter(({ view, qualified }) => !mayReadJoinedColumn({ view, qualified, blocks }))
      .map(({ qualified }) => qualified),
  );
  const parsed = unread.size === 0 ? undefined : clickHouseSqlParser.parse(sql);
  if (!parsed?.ok) return sql;
  const { statements } = parsed;
  const facts = floorStatementFacts({ sql, database, statements });
  const repeatedNames = findRepeatedSourceNames(statements);
  // By position, because the tree reaches a `WITH` body from more than one field.
  const edits = new Map(
    collectNodes(statements, (node) => node.type === "TableExpression")
      .flatMap((source) => nodesOf(source.database_and_table_name))
      .flatMap((table) => unjoinedEdit({ table, facts, repeatedNames, unread }))
      .map((edit) => [edit.start, edit]),
  );
  return [...edits.values()]
    .toSorted((left, right) => right.start - left.start)
    .reduce((text, edit) => `${text.slice(0, edit.start)}${edit.text}${text.slice(edit.end)}`, sql);
}
