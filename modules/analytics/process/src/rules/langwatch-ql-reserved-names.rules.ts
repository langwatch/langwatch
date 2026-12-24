import {
  isLangWatchQLSurfaceParameter,
  LangWatchQLReservedParameterSuppliedError,
  LWQL_LIST_PARAMETERS,
} from "@langwatch/analytics-contract";

import { clickHouseSqlParser, type SqlAstNode } from "./langwatch-ql-parser.rules.ts";
import { METADATA_FIELDS } from "./langwatch-ql-validation-shape.rules.ts";
import { LWQL_FLOOR_PARAMETER } from "./lwql-dedup-floor.rules.ts";
import { LWQL_TRACE_IDS_PARAMETER } from "./lwql-dedup-trace-ids.rules.ts";
import { LWQL_WINDOW_FROM_PARAMETER, LWQL_WINDOW_TO_PARAMETER } from "./lwql-dedup-window.rules.ts";

const MENTIONS_RESERVED_NAME = /dashboard_context_(?:sources|projects)/i;
const MENTIONS_TWIN_PARAMETER = /lwql_(?:floor|trace_ids|window_from|window_to)/i;

/** Whether `sql` may name what `mention` spells: as written, or behind an escape it decodes. */
function mayName({ sql, mention }: { sql: string; mention: RegExp }): boolean {
  return mention.test(sql) || sql.includes("\\");
}
/** The parameters a view's twins take their arguments in (analytics ADR-005, ADR-006). */
const TWIN_PARAMETERS: readonly string[] = [
  LWQL_FLOOR_PARAMETER,
  LWQL_TRACE_IDS_PARAMETER,
  LWQL_WINDOW_FROM_PARAMETER,
  LWQL_WINDOW_TO_PARAMETER,
];

type IsReserved = (name: unknown) => name is string;

/**
 * ClickHouse decodes escapes in double-quoted names too, the parser only in backtick ones, so a
 * name still holding a backslash may spell a reserved one. It is refused, not decoded here.
 */
const holdsEscape: IsReserved = (name): name is string =>
  typeof name === "string" && name.includes("\\");

const isReservedList: IsReserved = (name): name is string =>
  typeof name === "string" &&
  (LWQL_LIST_PARAMETERS as readonly string[]).includes(name.toLowerCase());

const isTwinParameter: IsReserved = (name): name is string =>
  typeof name === "string" && TWIN_PARAMETERS.includes(name.toLowerCase());

/** The reserved or escaped names a node assigns: an alias, a `WITH` name or a `SET`. */
function assignedBy(node: SqlAstNode, isReserved: IsReserved): string[] {
  const names: unknown[] = [node.alias];
  if (node.type === "WithElement") names.push(node.name);
  if (node.type === "Settings" && typeof node.changes === "object" && node.changes !== null) {
    names.push(...Object.keys(node.changes).map((key) => key.replace(/^param_/i, "")));
  }

  return names
    .filter((name) => isReserved(name) || holdsEscape(name))
    .map((name) => name.toLowerCase());
}

/** The reserved names a parsed tree gives a value to, and with `declared`, declares. */
function collectNamed({
  value,
  found,
  isReserved,
  declared = false,
}: {
  value: unknown;
  found: Set<string>;
  isReserved: IsReserved;
  declared?: boolean;
}): void {
  if (Array.isArray(value)) {
    for (const item of value) collectNamed({ value: item, found, isReserved, declared });
    return;
  }
  if (typeof value !== "object" || value === null) return;
  const node = value as SqlAstNode;
  for (const name of assignedBy(node, isReserved)) found.add(name);
  if (declared && node.type === "QueryParameter" && isReserved(node.name)) {
    found.add(node.name.toLowerCase());
  }
  for (const [field, child] of Object.entries(node)) {
    if (!METADATA_FIELDS.includes(field)) {
      collectNamed({ value: child, found, isReserved, declared });
    }
  }
}

/**
 * Refuses a statement that gives a reserved list name a value of its own: `SET param_…`, an
 * alias, or a `WITH` name. Declaring the typed placeholder and reading it stays allowed.
 * @throws {LangWatchQLReservedParameterSuppliedError} naming the reserved names assigned.
 */
export function assertNoReservedNameAssigned(sql: string): void {
  if (!mayName({ sql, mention: MENTIONS_RESERVED_NAME })) return;
  const parsed = clickHouseSqlParser.parse(sql);
  // A statement that does not parse is the validator's to refuse.
  if (!parsed.ok) return;
  const assigned = new Set<string>();
  collectNamed({ value: parsed.statements, found: assigned, isReserved: isReservedList });
  if (assigned.size > 0)
    throw new LangWatchQLReservedParameterSuppliedError([...assigned].toSorted());
}

/**
 * Refuses a request that sends its own value for a name the surface fills.
 * @throws {LangWatchQLReservedParameterSuppliedError} naming the reserved names supplied, sorted.
 */
export function assertNoReservedNameSupplied({
  parameters,
}: {
  parameters: Readonly<Record<string, unknown>> | undefined;
}): void {
  const supplied = Object.keys(parameters ?? {})
    .filter(isLangWatchQLSurfaceParameter)
    .toSorted();
  if (supplied.length > 0) throw new LangWatchQLReservedParameterSuppliedError(supplied);
}

/**
 * Refuses a request that supplies, declares or assigns a twin's own parameter: only the service
 * passes them, so nothing hangs on the server's choice between a view argument and a query
 * parameter of the same name.
 * @throws {LangWatchQLReservedParameterSuppliedError} naming the twin parameters used.
 */
export function assertNoTwinParameterNamed({
  sql,
  parameters,
}: {
  sql: string;
  parameters?: Readonly<Record<string, unknown>>;
}): void {
  const named = new Set(
    Object.keys(parameters ?? {})
      .filter(isTwinParameter)
      .map((name) => name.toLowerCase()),
  );
  const isNamed = mayName({ sql, mention: MENTIONS_TWIN_PARAMETER });
  const parsed = isNamed ? clickHouseSqlParser.parse(sql) : undefined;
  if (parsed?.ok) {
    collectNamed({
      value: parsed.statements,
      found: named,
      isReserved: isTwinParameter,
      declared: true,
    });
  }
  if (named.size > 0) throw new LangWatchQLReservedParameterSuppliedError([...named].toSorted());
}
