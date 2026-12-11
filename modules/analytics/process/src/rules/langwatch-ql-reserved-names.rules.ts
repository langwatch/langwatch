import {
  LangWatchQLReservedParameterSuppliedError,
  LWQL_LIST_PARAMETERS,
  LWQL_RUN_BOUND_PARAMETERS,
} from "@langwatch/analytics-contract";

import { clickHouseSqlParser, type SqlAstNode } from "./langwatch-ql-parser.rules.ts";
import {
  METADATA_FIELDS,
  type LangWatchQLParameter,
} from "./langwatch-ql-validation-shape.rules.ts";

/** The names no statement may give a value of its own: the surface's lists and the run's own. */
const RESERVED_NAMES: readonly string[] = [...LWQL_LIST_PARAMETERS, ...LWQL_RUN_BOUND_PARAMETERS];
const RUN_BOUND_NAMES: readonly string[] = LWQL_RUN_BOUND_PARAMETERS;

const MENTIONS_RESERVED_NAME = new RegExp(RESERVED_NAMES.join("|"), "i");

/** A backslash escape: `\xHH`, or any other character after the backslash. */
const ESCAPE = /\\(?:x([0-9a-f]{2})|([\s\S]))/gi;

/**
 * `name` with its escapes decoded as ClickHouse decodes a quoted name, which the parser leaves
 * as written inside double quotes. A control escape reads as its letter: a closer match only.
 */
const decoded = (name: string): string =>
  name.replace(ESCAPE, (_escape, hex: string | undefined, char: string | undefined) =>
    hex ? String.fromCharCode(Number.parseInt(hex, 16)) : (char ?? ""),
  );

/** The reserved names a node assigns by its own fields: an alias, a `WITH` name or a `SET`. */
function assignedBy(node: SqlAstNode): string[] {
  const names = [node.alias, node.type === "WithElement" ? node.name : undefined]
    .filter((name): name is string => typeof name === "string")
    .map(decoded);
  if (node.type === "Settings" && typeof node.changes === "object" && node.changes !== null) {
    names.push(...Object.keys(node.changes).map((key) => decoded(key).replace(/^param_/i, "")));
  }

  return names.map((name) => name.toLowerCase()).filter((name) => RESERVED_NAMES.includes(name));
}

/** The reserved names a parsed tree gives a value to. */
function collectAssigned(value: unknown, found: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectAssigned(item, found);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  const node = value as SqlAstNode;
  for (const name of assignedBy(node)) found.add(name);
  for (const [field, child] of Object.entries(node)) {
    if (!METADATA_FIELDS.includes(field)) collectAssigned(child, found);
  }
}

/**
 * Refuses a statement or request that gives a reserved name a value of its own: `SET param_…`, an
 * alias or a `WITH` name; for a run-bound name, also a supplied value. Its declared placeholder is
 * refused by {@link assertNoRunBoundNameDeclared}, once the statement is parsed.
 * @throws {LangWatchQLReservedParameterSuppliedError} naming the reserved names claimed.
 */
export function assertNoReservedNameClaimed({
  sql,
  parameters,
}: {
  sql: string;
  parameters?: Readonly<Record<string, unknown>> | undefined;
}): void {
  const claimed = new Set(
    Object.keys(parameters ?? {})
      .map((name) => name.toLowerCase())
      .filter((name) => RUN_BOUND_NAMES.includes(name)),
  );
  // A backslash may spell a reserved name the text does not show.
  if (MENTIONS_RESERVED_NAME.test(sql) || sql.includes("\\")) {
    const parsed = clickHouseSqlParser.parse(sql);
    // A statement that does not parse is the validator's to refuse.
    if (parsed.ok) collectAssigned(parsed.statements, claimed);
  }
  if (claimed.size > 0) {
    throw new LangWatchQLReservedParameterSuppliedError([...claimed].toSorted());
  }
}

/**
 * Refuses a statement whose parsed placeholders declare a run-bound name, since reading one would
 * hand the caller the list. Read from the parse, so no comment or quoting can hide one.
 * @throws {LangWatchQLReservedParameterSuppliedError} naming the run-bound names declared.
 */
export function assertNoRunBoundNameDeclared(declared: readonly LangWatchQLParameter[]): void {
  const claimed = new Set(
    declared.map(({ name }) => name.toLowerCase()).filter((name) => RUN_BOUND_NAMES.includes(name)),
  );
  if (claimed.size > 0) {
    throw new LangWatchQLReservedParameterSuppliedError([...claimed].toSorted());
  }
}
