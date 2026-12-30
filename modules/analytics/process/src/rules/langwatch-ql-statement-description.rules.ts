/**
 * Describes a parsed LangWatchQL statement for a consumer that stores it: the one view it reads,
 * its WHERE's top-level AND chain, its projection, and the columns it names that the view lacks.
 * Runs only on a statement the validator already accepted. ADR-235.
 */
import {
  LANGWATCH_QL_DESCRIPTION_ISSUE,
  type LangWatchQLCondition,
  type LangWatchQLExpression,
  type LangWatchQLLiteral,
  type LangWatchQLSelection,
  type LangWatchQLStatementIssue,
} from "@langwatch/analytics-contract";

import type { SqlAstNode } from "./langwatch-ql-parser.rules.ts";

/** The parts of a described statement the rule decides; the service adds parameters. */
export type DescribedStatementParts =
  | Readonly<{
      ok: true;
      view: string;
      conditions: LangWatchQLCondition[];
      selections: LangWatchQLSelection[];
      hasLimit: boolean;
      groupBy: string[];
      afterWhere: string[];
    }>
  | Readonly<{ ok: false; issues: LangWatchQLStatementIssue[] }>;

type DescribeInput = Readonly<{
  sql: string;
  statement: SqlAstNode;
  /** The columns of a view a statement may read, or none for a name that is no view. */
  columnsOf: (view: string) => readonly string[] | undefined;
  /** The app function each projected alias calls, as the validator recorded it. */
  appFunctionByAlias: ReadonlyMap<string, string>;
}>;

function isNode(value: unknown): value is SqlAstNode {
  return (
    typeof value === "object" && value !== null && typeof (value as SqlAstNode).type === "string"
  );
}

function nodes(value: unknown): SqlAstNode[] {
  return Array.isArray(value) ? value.filter(isNode) : [];
}

function sourceText(sql: string, node: SqlAstNode): string {
  const location = node.location as { start?: { offset?: number }; end?: { offset?: number } };
  const start = location?.start?.offset;
  const end = location?.end?.offset;
  return typeof start === "number" && typeof end === "number" ? sql.slice(start, end) : "";
}

/** The SELECTs of a statement: one, or several for a UNION. */
function selectsOf(statement: SqlAstNode): SqlAstNode[] {
  if (statement.type !== "SelectWithUnionQuery") return [];
  return nodes(statement.selects).filter((select) => select.type === "SelectQuery");
}

/** What each FROM item of a SELECT reads: a bare table name, or null for a subquery. */
function sourcesOf(select: SqlAstNode): (string | null)[] {
  const from = select.from;
  if (!isNode(from)) return [];
  return nodes(from.children).map((child) => {
    const expression = child.table_expression;
    const table = isNode(expression) ? expression.database_and_table_name : undefined;
    return isNode(table) && typeof table.name === "string"
      ? (table.name.split(".").at(-1) ?? table.name)
      : null;
  });
}

/** The one table a SELECT reads, as a list of none (a join, a subquery) or one name. */
export function viewsOf(select: SqlAstNode): string[] {
  const sources = sourcesOf(select);
  const [view] = sources;
  return sources.length === 1 && typeof view === "string" ? [view] : [];
}

/** The statement as one SELECT over one table, or nothing when it is a UNION or a join. */
function oneViewOf(statement: SqlAstNode): Readonly<{ select: SqlAstNode; view: string }>[] {
  const selects = selectsOf(statement);
  const [select] = selects;
  if (selects.length !== 1 || !select) return [];
  return viewsOf(select).map((view) => ({ select, view }));
}

function literalOf(node: SqlAstNode): LangWatchQLLiteral {
  const { value, value_type: type } = node;
  if (Array.isArray(value)) {
    return value.map((member: unknown) =>
      typeof member === "object" && member !== null
        ? literalOf({ ...member, type: "Literal" })
        : null,
    );
  }
  if (typeof value === "string" && typeof type === "string" && /Int|Float|Decimal/.test(type)) {
    const number = Number(value);
    const exact = /Int/.test(type) ? Number.isSafeInteger(number) : Number.isFinite(number);
    return exact ? number : value;
  }
  if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  return null;
}

/** A SELECT's PREWHERE and WHERE, each split on its top-level ANDs. */
function filtersOf(sql: string, select: SqlAstNode): LangWatchQLCondition[] {
  return [...conditionsOf(sql, select.prewhere), ...conditionsOf(sql, select.where)];
}

/** A WHERE split on its top-level ANDs, each conjunct described. */
function conditionsOf(sql: string, where: unknown): LangWatchQLCondition[] {
  if (!isNode(where)) return [];
  const conjuncts =
    where.type === "Function" && where.name === "and" ? nodes(where.arguments) : [where];
  return conjuncts.map((node) => ({
    text: sourceText(sql, node),
    expression: expressionOf(sql, node),
  }));
}

function subqueryOf(sql: string, node: SqlAstNode): LangWatchQLExpression {
  const query = node.query;
  const selects = isNode(query) ? selectsOf(query) : [];
  const [select] = selects;
  if (!select || selects.length !== 1) return { kind: "other", text: sourceText(sql, node) };
  return {
    kind: "subquery",
    view: viewsOf(select)[0] ?? null,
    columns: nodes(select.select).map((item) =>
      item.type === "Identifier" && typeof item.name === "string"
        ? item.name
        : sourceText(sql, item),
    ),
    conditions: filtersOf(sql, select),
    ...(cutsRows(select) || afterWhereOf(sql, select).length > 0 ? { narrowed: true } : {}),
  };
}

/** Whether a SELECT bounds its own row count: LIMIT, OFFSET or LIMIT BY. */
function cutsRows(select: SqlAstNode): boolean {
  const hasLimitBy = typeof select.limit_by === "object" && select.limit_by !== null;
  return isNode(select.limit) || isNode(select.offset) || hasLimitBy;
}

/** The HAVING and QUALIFY of a SELECT as written: they filter rows after WHERE. */
function afterWhereOf(sql: string, select: SqlAstNode): string[] {
  return [select.having, select.qualify].flatMap((node) =>
    isNode(node) ? [sourceText(sql, node)] : [],
  );
}

/** One expression, broken down as far as a vocabulary needs. */
export function expressionOf(sql: string, node: SqlAstNode): LangWatchQLExpression {
  switch (node.type) {
    case "Identifier":
      return { kind: "column", name: String(node.name).split(".").at(-1) ?? "" };
    case "Literal":
      return { kind: "literal", value: literalOf(node) };
    case "QueryParameter":
      return {
        kind: "parameter",
        name: String(node.name),
        type: typeof node.param_type === "string" ? node.param_type : "",
      };
    case "Subquery":
      return subqueryOf(sql, node);
    case "Function":
      if (node.name === "lambda" || typeof node.name !== "string") {
        return { kind: "other", text: sourceText(sql, node) };
      }
      return {
        kind: "call",
        name: node.name,
        arguments: nodes(node.arguments).map((argument) => expressionOf(sql, argument)),
      };
    default:
      return { kind: "other", text: sourceText(sql, node) };
  }
}

/** Names a lambda binds, which are no columns of any view. */
function lambdaParameters(node: SqlAstNode): string[] {
  const [parameters] = nodes(node.arguments);
  if (!parameters) return [];
  const bound = parameters.type === "Identifier" ? [parameters] : nodes(parameters.arguments);
  return bound.flatMap((item) => (typeof item.name === "string" ? [item.name] : []));
}

/** The names bound inside a node: a lambda adds its parameters to those around it. */
function boundInside(node: SqlAstNode, bound: ReadonlySet<string>): ReadonlySet<string> {
  return node.type === "Function" && node.name === "lambda"
    ? new Set([...bound, ...lambdaParameters(node)])
    : bound;
}

/** The column an identifier names, unless a lambda or an alias binds that name. */
function freeNames(identifier: SqlAstNode, bound: ReadonlySet<string>): string[] {
  const name = typeof identifier.name === "string" ? identifier.name.split(".").at(-1) : undefined;
  return name && !bound.has(name) ? [name] : [];
}

/** Every identifier a SELECT names outside its subqueries, which are checked on their own view. */
function namedIdentifiers(value: unknown, bound: ReadonlySet<string>, found: string[]): void {
  if (Array.isArray(value)) {
    for (const item of value) namedIdentifiers(item, bound, found);
    return;
  }
  if (!isNode(value) || value.type === "Subquery" || value.type === "SelectWithUnionQuery") return;
  if (value.type === "Identifier") {
    found.push(...freeNames(value, bound));
    return;
  }
  const inner = boundInside(value, bound);
  for (const [field, child] of Object.entries(value)) {
    if (field !== "location") namedIdentifiers(child, inner, found);
  }
}

function subqueries(value: unknown, found: SqlAstNode[]): void {
  if (Array.isArray(value)) {
    for (const item of value) subqueries(item, found);
    return;
  }
  if (!isNode(value)) return;
  if (value.type === "Subquery") {
    found.push(value);
    return;
  }
  for (const [field, child] of Object.entries(value)) {
    if (field !== "location") subqueries(child, found);
  }
}

/** A SELECT's clauses past FROM (and WITH, when asked), where the columns it names stand. */
function clausesOf(select: SqlAstNode, without: readonly string[]): unknown[] {
  return Object.entries(select)
    .filter(([field]) => !without.includes(field))
    .map(([, clause]) => clause);
}

/**
 * Every name a SELECT reads outside its subqueries and FROM. An alias binds its name everywhere
 * except in the item that defines it, so `x AS x` still reads the column `x`.
 */
function namesIn(select: SqlAstNode): string[] {
  const items = [...nodes(select.select), ...nodes(select.with)];
  const aliases = items.flatMap((item) => (typeof item.alias === "string" ? [item.alias] : []));
  const named: string[] = [];
  for (const item of items) {
    const others = new Set(aliases.filter((alias) => alias !== item.alias));
    namedIdentifiers(item, others, named);
  }
  const rest = clausesOf(select, ["from", "with", "select", "location"]);
  namedIdentifiers(rest, new Set(aliases), named);
  return named;
}

/** The columns a SELECT (and each subquery reading a view) names that its view does not have. */
function unknownColumns(input: {
  select: SqlAstNode;
  columnsOf: DescribeInput["columnsOf"];
}): string[] {
  const { select, columnsOf } = input;
  const [view] = viewsOf(select);
  const columns = view === undefined ? undefined : columnsOf(view);
  const unknown: string[] = [];
  if (columns !== undefined) {
    const known = new Set(columns);
    unknown.push(...namesIn(select).filter((name) => !known.has(name)));
  }
  const inner: SqlAstNode[] = [];
  subqueries(clausesOf(select, ["from", "location"]), inner);
  for (const subquery of inner) {
    const query = subquery.query;
    for (const innerSelect of isNode(query) ? selectsOf(query) : []) {
      unknown.push(...unknownColumns({ select: innerSelect, columnsOf }));
    }
  }
  return [...new Set(unknown)];
}

function selectionsOf(input: {
  sql: string;
  select: SqlAstNode;
  appFunctionByAlias: ReadonlyMap<string, string>;
}): LangWatchQLSelection[] {
  return nodes(input.select.select).map((item) => {
    const alias = typeof item.alias === "string" ? item.alias : null;
    return {
      text: sourceText(input.sql, item),
      alias,
      appFunction: alias === null ? null : (input.appFunctionByAlias.get(alias) ?? null),
    };
  });
}

/** The GROUP BY expressions as written; `ALL` for GROUP BY ALL, none without a GROUP BY. */
function groupByOf(sql: string, select: SqlAstNode): string[] {
  if (select.group_by_all === true) return ["ALL"];
  return nodes(select.group_by).map((node) => sourceText(sql, node));
}

/** The description of an accepted statement, or the issues that keep it from having one. */
export function describeAcceptedStatement(input: DescribeInput): DescribedStatementParts {
  const { sql, statement, columnsOf, appFunctionByAlias } = input;
  const [read] = oneViewOf(statement);
  if (!read || columnsOf(read.view) === undefined) {
    return {
      ok: false,
      issues: [
        {
          code: LANGWATCH_QL_DESCRIPTION_ISSUE.notOneView,
          message:
            "Write one SELECT that reads one view, such as FROM traces, with no UNION or JOIN.",
        },
      ],
    };
  }
  const { select, view } = read;
  const unknown = unknownColumns({ select, columnsOf });
  if (unknown.length > 0) {
    return {
      ok: false,
      issues: unknown.map((column) => ({
        code: LANGWATCH_QL_DESCRIPTION_ISSUE.unknownColumn,
        message: `There is no column named ${column} here. Check the spelling against the view's columns.`,
      })),
    };
  }
  return {
    ok: true,
    view,
    conditions: filtersOf(sql, select),
    selections: selectionsOf({ sql, select, appFunctionByAlias }),
    hasLimit: cutsRows(select),
    groupBy: groupByOf(sql, select),
    afterWhere: afterWhereOf(sql, select),
  };
}
