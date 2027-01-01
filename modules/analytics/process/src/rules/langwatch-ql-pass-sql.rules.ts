/**
 * The fixed wrappers a pass runs an accepted statement inside, and the values they bind. The
 * statement goes into a subquery character for character; the wrapper only decides which of its
 * rows come back. @see modules/instant-eval/specs/instant-eval-pipeline.feature
 */

import {
  LangWatchQLPassColumnMissingError,
  LWQL_HYDRATION_CONVERSATION_IDS_PARAMETER,
  LWQL_HYDRATION_TRACE_IDS_PARAMETER,
  LWQL_PASS_CONVERSATION_COLUMN,
  LWQL_PASS_AFTER_SPAN_PARAMETER,
  LWQL_PASS_AFTER_TRACE_PARAMETER,
  LWQL_PASS_NEWEST_SINCE_PARAMETER,
  LWQL_PASS_NEWEST_UNTIL_PARAMETER,
  LWQL_PASS_ROW_TIME_COLUMN,
  LWQL_PASS_SAMPLE_BUCKET_PARAMETER,
  type LangWatchQLPass,
  type LangWatchQLPassKeyColumn,
} from "@langwatch/analytics-contract";

import { clickHouseSqlParser, type SqlAstNode } from "./langwatch-ql-parser.rules.ts";
import { wrapperAlias } from "./langwatch-ql-wrapper-alias.rules.ts";
import { collectNodes } from "./lwql-dedup-floor.rules.ts";
import { nodesOf } from "./lwql-lower-bound.rules.ts";

/** The trace identity every pass orders, pages and restricts by. */
const LWQL_PASS_TRACE_COLUMN = "TraceId";

const SPAN_COLUMN: LangWatchQLPassKeyColumn = "SpanId";

/** The parameter a two-step pass's key read takes the page's trace ids in. */
export const LWQL_PASS_TRACE_IDS_PARAMETER = "lwql_pass_trace_ids";

/** That parameter as an argument: to the key read's own filter, and to a trace-ids twin. */
export const LWQL_PASS_TRACE_IDS_ARGUMENT = `{${LWQL_PASS_TRACE_IDS_PARAMETER}:Array(String)}`;

/** A page pass's trace ids as an argument to a trace-ids twin. */
export const LWQL_HYDRATION_TRACE_IDS_ARGUMENT = `{${LWQL_HYDRATION_TRACE_IDS_PARAMETER}:Array(String)}`;

/** One composed pass: the wrapper's text and the values its own parameters take. */
export interface LangWatchQLComposedPass {
  readonly sql: string;
  readonly parameters: Readonly<Record<string, unknown>>;
}

/**
 * Whether rows are addressed by the trace and span pair. A trace is not unique over spans, so
 * ordering by it alone would cut one trace's span rows across a page boundary.
 */
function pagesBySpan(keyColumns: readonly LangWatchQLPassKeyColumn[]): boolean {
  return keyColumns.includes(SPAN_COLUMN);
}

/** The trace id, and the span id when rows are spans: what identifies one row of a pass. */
function rowIdColumns(keyColumns: readonly LangWatchQLPassKeyColumn[]): readonly string[] {
  return pagesBySpan(keyColumns) ? [LWQL_PASS_TRACE_COLUMN, SPAN_COLUMN] : [LWQL_PASS_TRACE_COLUMN];
}

/** The row ids as one expression over `alias`: a bare column, or a tuple for spans. */
function rowId({
  keyColumns,
  alias,
}: {
  keyColumns: readonly LangWatchQLPassKeyColumn[];
  alias: string;
}): string {
  const columns = rowIdColumns(keyColumns)
    .map((column) => `${alias}.${column}`)
    .join(", ");
  return pagesBySpan(keyColumns) ? `(${columns})` : columns;
}

/** A key or sample pass: the passes that pick one page of row keys. */
type KeyedPass = Extract<LangWatchQLPass, { kind: "keys" | "sample" }>;

/** Whether a pass pages in hash order, so any prefix of its pages spreads over the window. */
function spreads(pass: KeyedPass): boolean {
  return pass.kind === "keys" && pass.order === "spread";
}

/** What a keyed pass orders and pages by: the row ids, led by their hash for a spread pass. */
function sortKey({ pass, alias }: { pass: KeyedPass; alias: string }): string {
  if (!spreads(pass)) return rowId({ keyColumns: pass.keyColumns, alias });
  const columns = rowIdColumns(pass.keyColumns).map((column) => `${alias}.${column}`);
  return `(cityHash64(${columns.join(", ")}), ${columns.join(", ")})`;
}

/** The previous page's last row as `sortKey` reads it, from the cursor's parameters. */
function afterKey(pass: KeyedPass): string {
  const values = pagesBySpan(pass.keyColumns)
    ? [`{${LWQL_PASS_AFTER_TRACE_PARAMETER}:String}`, `{${LWQL_PASS_AFTER_SPAN_PARAMETER}:String}`]
    : [`{${LWQL_PASS_AFTER_TRACE_PARAMETER}:String}`];
  if (spreads(pass)) return `(cityHash64(${values.join(", ")}), ${values.join(", ")})`;
  return values.length > 1 ? `(${values.join(", ")})` : values[0]!;
}

/** What picks a keyed pass's page: a condition over the alias it is given, and its values. */
interface PageSelection {
  /** Absent, every row. */
  readonly where?: (alias: string) => string;
  readonly parameters: Readonly<Record<string, unknown>>;
}

/** The page condition of a key pass (after the previous page's key) or a sample (a bucket). */
function pageSelection(pass: KeyedPass): PageSelection {
  if (pass.kind === "sample") {
    return {
      where: (alias) =>
        `cityHash64(${rowIdColumns(pass.keyColumns)
          .map((column) => `${alias}.${column}`)
          .join(", ")}) % {${LWQL_PASS_SAMPLE_BUCKET_PARAMETER}:UInt64} = 0`,
      parameters: { [LWQL_PASS_SAMPLE_BUCKET_PARAMETER]: pass.buckets },
    };
  }
  if (pass.after === undefined) return { parameters: {} };
  const bySpan = pagesBySpan(pass.keyColumns);
  return {
    where: (alias) => `${sortKey({ pass, alias })} > ${afterKey(pass)}`,
    parameters: {
      [LWQL_PASS_AFTER_TRACE_PARAMETER]: pass.after.traceId,
      ...(bySpan ? { [LWQL_PASS_AFTER_SPAN_PARAMETER]: pass.after.spanId ?? "" } : {}),
    },
  };
}

/** One page of `sql`'s rows under `alias`: the page's condition, in row-id order, to its limit. */
function pagedRead({
  sql,
  pass,
  projection,
  alias,
  where,
}: {
  sql: string;
  pass: KeyedPass;
  projection: string;
  alias: string;
  where: ((alias: string) => string) | undefined;
}): string {
  return (
    `SELECT ${projection}\nFROM (\n${sql}\n) AS ${alias}` +
    (where === undefined ? "" : `\nWHERE ${where(alias)}`) +
    `\nORDER BY ${sortKey({ pass, alias })}\nLIMIT ${pass.limit}`
  );
}

/** The page's row ids alone. */
function rowIdsRead({ sql, pass }: { sql: string; pass: KeyedPass }): string {
  const alias = wrapperAlias({ sql, base: "k" });
  return pagedRead({
    sql,
    pass,
    projection: rowIdColumns(pass.keyColumns)
      .map((column) => `${alias}.${column}`)
      .join(", "),
    alias,
    where: pageSelection(pass).where,
  });
}

/**
 * One page of row keys, picked on the row ids alone; the other key columns are read only for
 * the page's rows. A map lookup projected over the whole window ran out of memory at the 1 GB cap.
 * @see specs/analytics/clickhouse-memory-safety.feature
 */
function boundedKeys({ sql, pass }: { sql: string; pass: KeyedPass }): LangWatchQLComposedPass {
  const { where, parameters } = pageSelection(pass);
  const alias = wrapperAlias({ sql, base: "q" });
  const projection = keyProjection({ keyColumns: pass.keyColumns, alias });
  if (pass.keyColumns.every((column) => column === SPAN_COLUMN)) {
    return {
      sql: pagedRead({ sql, pass, projection, alias, where }),
      parameters,
    };
  }
  const id = rowId({ keyColumns: pass.keyColumns, alias });
  return {
    sql:
      `SELECT ${projection}\nFROM (\n${sql}\n) AS ${alias}` +
      `\nWHERE ${id} IN (\n${rowIdsRead({ sql, pass })}\n)` +
      `\nORDER BY ${sortKey({ pass, alias })}\nLIMIT ${pass.limit}`,
    parameters,
  };
}

function keyProjection({
  keyColumns,
  alias,
}: {
  keyColumns: readonly LangWatchQLPassKeyColumn[];
  alias: string;
}): string {
  return [LWQL_PASS_TRACE_COLUMN, ...keyColumns]
    .map((column) => `${alias}.${column} AS ${column}`)
    .join(", ");
}

/** The view a newest-first pass reads each trace's own time from: one narrow row per trace. */
const TRACE_TIMES_VIEW = "trace_metrics";

/**
 * The newest traces the statement answers, one row each. The statement need not output a time, so
 * the time is the trace's own. Both reads are cut at `newestSinceMs`, which bounds the id set,
 * and at `newestUntilMs` when the window ends before now.
 * @see modules/evaluation/specs/online-evaluation-backtest.feature
 */
function newestKeys({
  sql,
  pass,
  newestSinceMs,
  newestUntilMs,
}: {
  sql: string;
  pass: KeyedPass;
  newestSinceMs: number;
  newestUntilMs: number | undefined;
}): LangWatchQLComposedPass {
  const inWindow =
    `OccurredAt >= fromUnixTimestamp64Milli({${LWQL_PASS_NEWEST_SINCE_PARAMETER}:Int64})` +
    (newestUntilMs === undefined
      ? ""
      : ` AND OccurredAt < fromUnixTimestamp64Milli({${LWQL_PASS_NEWEST_UNTIL_PARAMETER}:Int64})`);
  const q = wrapperAlias({ sql, base: "q" });
  const k = wrapperAlias({ sql, base: "k" });
  const n = wrapperAlias({ sql, base: "n" });
  const newest =
    `SELECT t.TraceId AS TraceId, t.OccurredAt AS OccurredAt` +
    `\nFROM (SELECT TraceId, OccurredAt FROM ${TRACE_TIMES_VIEW} WHERE ${inWindow}) AS t` +
    `\nWHERE t.TraceId IN (\nSELECT ${k}.TraceId FROM (\n${sql}\n) AS ${k}` +
    `\nWHERE ${k}.TraceId IN (SELECT TraceId FROM ${TRACE_TIMES_VIEW} WHERE ${inWindow})\n)` +
    `\nORDER BY t.OccurredAt DESC, t.TraceId DESC\nLIMIT 1 BY t.TraceId\nLIMIT ${pass.limit}`;
  const parameters = {
    [LWQL_PASS_NEWEST_SINCE_PARAMETER]: newestSinceMs,
    ...(newestUntilMs === undefined ? {} : { [LWQL_PASS_NEWEST_UNTIL_PARAMETER]: newestUntilMs }),
  };
  const order = `ORDER BY ${n}.OccurredAt DESC, ${n}.TraceId DESC`;
  if (pass.keyColumns.length === 0) {
    return {
      sql: `SELECT ${n}.TraceId AS TraceId\nFROM (\n${newest}\n) AS ${n}\n${order}`,
      parameters,
    };
  }
  return {
    sql:
      `SELECT ${keyProjection({ keyColumns: pass.keyColumns, alias: q })}\nFROM (\n${sql}\n) AS ${q}` +
      `\nINNER JOIN (\n${newest}\n) AS ${n} ON ${q}.TraceId = ${n}.TraceId` +
      `\n${order}\nLIMIT 1 BY ${q}.TraceId`,
    parameters,
  };
}

/** The columns that identify one row of a keyed pass: the trace, and the span for spans. */
export function langWatchQLPassRowIdColumns(pass: KeyedPass): readonly string[] {
  return rowIdColumns(pass.keyColumns);
}

/**
 * Whether the statement declares the parameter the key step binds the page's traces in, which
 * the key step would overwrite: a parameter node of that name anywhere in its tree. A statement
 * that does not parse counts as declaring it, so it keeps the single read.
 */
export function declaresPassTraceIdsParameter(sql: string): boolean {
  const parsed = clickHouseSqlParser.parse(sql);
  if (!parsed.ok) return true;
  const declared = collectNodes(
    parsed.statements,
    (node) => node.type === "QueryParameter" && node.name === LWQL_PASS_TRACE_IDS_PARAMETER,
  );
  return declared.length > 0;
}

/**
 * Whether a pass reads its keys in two steps, the page's row ids and then its key columns for
 * those traces alone: a key or sample pass that projects a key column beyond the ids. A
 * newest-first pass is one read.
 */
export function readsKeysByTraceIds(pass: LangWatchQLPass): pass is KeyedPass {
  if (pass.kind === "keys" && pass.newestSinceMs !== undefined) return false;
  return (
    (pass.kind === "keys" || pass.kind === "sample") &&
    pass.keyColumns.some((column) => column !== SPAN_COLUMN)
  );
}

/** Step one of a two-step pass: the page's row ids, `TraceId` (and `SpanId` for spans). */
export function langWatchQLPassRowIdsSql({
  sql,
  pass,
}: {
  sql: string;
  pass: KeyedPass;
}): LangWatchQLComposedPass {
  return { sql: rowIdsRead({ sql, pass }), parameters: pageSelection(pass).parameters };
}

/**
 * Step two: the page's keys, read only over the traces step one returned. Exact: a further row
 * of those traces that meets the page's condition sorts after the page's last row.
 * `sql` may read a trace-ids twin cut by {@link LWQL_PASS_TRACE_IDS_PARAMETER}.
 */
export function langWatchQLPassKeysOfTracesSql({
  sql,
  pass,
  traceIds,
}: {
  sql: string;
  pass: KeyedPass;
  traceIds: readonly string[];
}): LangWatchQLComposedPass {
  const selection = pageSelection(pass);
  const page = wrapperAlias({ sql, base: "q" });
  const projection = keyProjection({ keyColumns: pass.keyColumns, alias: page });
  const inTraces = (alias: string) =>
    `${alias}.${LWQL_PASS_TRACE_COLUMN} IN (${LWQL_PASS_TRACE_IDS_ARGUMENT})`;
  const where = (alias: string) =>
    selection.where === undefined
      ? inTraces(alias)
      : `${selection.where(alias)} AND ${inTraces(alias)}`;
  return {
    sql: pagedRead({ sql, pass, projection, alias: page, where }),
    parameters: { ...selection.parameters, [LWQL_PASS_TRACE_IDS_PARAMETER]: [...traceIds] },
  };
}

/** A page's conversations as an argument, ANDed beside its trace ids. */
export const LWQL_HYDRATION_CONVERSATION_IDS_ARGUMENT = `{${LWQL_HYDRATION_CONVERSATION_IDS_PARAMETER}:Array(String)}`;

/** The statement's top-level SELECTs: one for a plain statement, one per branch of a UNION. */
function outputSelects(statements: readonly SqlAstNode[]): SqlAstNode[] {
  return statements.flatMap((statement) => {
    if (statement.type === "SelectQuery") return [statement];
    if (statement.type !== "SelectWithUnionQuery" || !Array.isArray(statement.selects)) return [];
    return statement.selects.flatMap(nodesOf).filter((select) => select.type === "SelectQuery");
  });
}

/** Whether one projected expression comes out under `column`: as named, aliased to it, or `*`. */
function projectsColumn({ node, column }: { node: SqlAstNode; column: string }): boolean {
  if (node.alias !== undefined) return node.alias === column;
  if (node.type === "Asterisk") return node.transformers === undefined;
  if (node.type !== "Identifier") return false;
  const parts = Array.isArray(node.name_parts) ? node.name_parts.map(String) : [String(node.name)];
  return parts.at(-1) === column;
}

/** Whether every result row of `sql` carries `column`. A statement that does not parse does not. */
export function outputsLangWatchQLColumn({
  sql,
  column,
}: {
  sql: string;
  column: string;
}): boolean {
  const parsed = clickHouseSqlParser.parse(sql);
  if (!parsed.ok) return false;
  const selects = outputSelects(parsed.statements);
  return (
    selects.length > 0 &&
    selects.every((select) => {
      const projection = Array.isArray(select.select) ? select.select.flatMap(nodesOf) : [];
      return projection.some((node) => projectsColumn({ node, column }));
    })
  );
}

/**
 * A page: the statement's rows of its traces, and of its conversations when given them, whose
 * ConversationId reaches below a grouped view's GROUP BY where a trace id cannot.
 * @throws {LangWatchQLPassColumnMissingError} given conversations the statement does not output.
 */
function pageSql({
  sql,
  pass,
}: {
  sql: string;
  pass: Extract<LangWatchQLPass, { kind: "page" }>;
}): LangWatchQLComposedPass {
  const alias = wrapperAlias({ sql, base: "q" });
  const inTraces = `${alias}.${LWQL_PASS_TRACE_COLUMN} IN (${LWQL_HYDRATION_TRACE_IDS_ARGUMENT})`;
  const traceIds = { [LWQL_HYDRATION_TRACE_IDS_PARAMETER]: [...pass.traceIds] };
  const wrap = (where: string) =>
    `SELECT * FROM (\n${sql}\n) AS ${alias}\nWHERE ${where}\nORDER BY ${alias}.${LWQL_PASS_TRACE_COLUMN}`;
  const { conversationIds } = pass;
  if (conversationIds === undefined) return { sql: wrap(inTraces), parameters: traceIds };
  const column = LWQL_PASS_CONVERSATION_COLUMN;
  if (!outputsLangWatchQLColumn({ sql, column })) {
    throw new LangWatchQLPassColumnMissingError({ column });
  }
  return {
    sql: wrap(
      `${inTraces} AND ${alias}.${column} IN (${LWQL_HYDRATION_CONVERSATION_IDS_ARGUMENT})`,
    ),
    parameters: {
      ...traceIds,
      [LWQL_HYDRATION_CONVERSATION_IDS_PARAMETER]: [...conversationIds],
    },
  };
}

/**
 * The newest traces once each: two small columns are sorted, never a trace's text. A result with
 * no trace has nothing to list. @see modules/automation/specs/trigger-match-preview.feature
 */
function newestSql({ sql, limit }: { sql: string; limit: number }): string {
  const alias = wrapperAlias({ sql, base: "q" });
  const trace = `${alias}.${LWQL_PASS_TRACE_COLUMN}`;
  return (
    `SELECT ${trace} AS ${LWQL_PASS_TRACE_COLUMN}\nFROM (\n${sql}\n) AS ${alias}\nWHERE ${trace} != ''` +
    `\nORDER BY ${alias}.${LWQL_PASS_ROW_TIME_COLUMN} DESC, ${trace}\nLIMIT 1 BY ${trace}\nLIMIT ${limit}`
  );
}

/**
 * The wrapper a pass names, around the statement. A page restricts by the trace alone even for
 * a selection keyed by the pair, since a tuple parameter does not serialise.
 */
export function langWatchQLPassSql({
  sql,
  pass,
}: {
  sql: string;
  pass: LangWatchQLPass;
}): LangWatchQLComposedPass {
  const alias = wrapperAlias({ sql, base: "q" });
  switch (pass.kind) {
    case "probe":
      return { sql: `SELECT * FROM (\n${sql}\n) AS ${alias} LIMIT 0`, parameters: {} };
    case "count":
      return {
        sql:
          `SELECT count() AS total FROM (\n` +
          `SELECT ${alias}.${LWQL_PASS_TRACE_COLUMN} FROM (\n${sql}\n) AS ${alias} LIMIT ${pass.limit}\n) AS c`,
        parameters: {},
      };
    case "keys":
      return pass.newestSinceMs === undefined
        ? boundedKeys({ sql, pass })
        : newestKeys({
            sql,
            pass,
            newestSinceMs: pass.newestSinceMs,
            newestUntilMs: pass.newestUntilMs,
          });
    case "sample":
      return boundedKeys({ sql, pass });
    case "newest":
      return { sql: newestSql({ sql, limit: pass.limit }), parameters: {} };
    case "page":
      return pageSql({ sql, pass });
  }
}
