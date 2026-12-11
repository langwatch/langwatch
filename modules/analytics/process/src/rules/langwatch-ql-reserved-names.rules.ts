import {
  LangWatchQLReservedParameterSuppliedError,
  LWQL_LIST_PARAMETERS,
  LWQL_RUN_BOUND_PARAMETERS,
  lwqlExecutedText,
} from "@langwatch/analytics-contract";

import { clickHouseSqlParser, type SqlAstNode } from "./langwatch-ql-parser.rules.ts";
import { METADATA_FIELDS } from "./langwatch-ql-validation-shape.rules.ts";

/** The names no statement may give a value of its own: the surface's lists and the run's own. */
const RESERVED_NAMES: readonly string[] = [...LWQL_LIST_PARAMETERS, ...LWQL_RUN_BOUND_PARAMETERS];
const RUN_BOUND_NAMES: readonly string[] = LWQL_RUN_BOUND_PARAMETERS;

const MENTIONS_RESERVED_NAME = new RegExp(RESERVED_NAMES.join("|"), "i");
const DECLARES_RUN_BOUND_NAME = new RegExp(`\\{\\s*(${RUN_BOUND_NAMES.join("|")})\\s*:`, "gi");

const isReserved = (name: unknown): name is string =>
  typeof name === "string" && RESERVED_NAMES.includes(name.toLowerCase());

/** The reserved names a node assigns by its own fields: an alias, a `WITH` name or a `SET`. */
function assignedBy(node: SqlAstNode): string[] {
  const names: unknown[] = [node.alias];
  if (node.type === "WithElement") names.push(node.name);
  if (node.type === "Settings" && typeof node.changes === "object" && node.changes !== null) {
    names.push(...Object.keys(node.changes).map((key) => key.replace(/^param_/i, "")));
  }

  return names.filter(isReserved).map((name) => name.toLowerCase());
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

/** The run-bound names a statement declares as a placeholder, outside comments and literals. */
function declaredRunBound(sql: string): string[] {
  return [...lwqlExecutedText(sql).matchAll(DECLARES_RUN_BOUND_NAME)].flatMap(([, name]) =>
    name ? [name.toLowerCase()] : [],
  );
}

/**
 * Refuses a statement or request that gives a reserved name a value of its own: `SET param_…`, an
 * alias or a `WITH` name; for a run-bound name, also a declared placeholder or a supplied value,
 * since reading one would hand the caller the list. A surface list's placeholder stays readable.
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
  if (MENTIONS_RESERVED_NAME.test(sql)) {
    for (const name of declaredRunBound(sql)) claimed.add(name);
    const parsed = clickHouseSqlParser.parse(sql);
    // A statement that does not parse is the validator's to refuse.
    if (parsed.ok) collectAssigned(parsed.statements, claimed);
  }
  if (claimed.size > 0) {
    throw new LangWatchQLReservedParameterSuppliedError([...claimed].toSorted());
  }
}
