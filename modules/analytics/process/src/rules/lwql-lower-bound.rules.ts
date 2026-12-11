/**
 * LangWatchQL analytics SQL: which conditions bound a column below with one value for the whole
 * query. One recogniser for the floor rewrite and the window rule, so the two cannot disagree
 * on what counts as a bound (analytics ADR-005, ADR-006).
 * @see specs/lwql/dedup-floor.feature
 */
import type { SqlAstNode } from "./langwatch-ql-parser.rules.ts";

/** Which argument of a comparison is the column when the other is a lower bound on it. */
const LOWER_BOUND_COLUMN: Readonly<Record<string, 0 | 1>> = {
  greaterOrEquals: 0,
  greater: 0,
  lessOrEquals: 1,
  less: 1,
};
/**
 * The functions a bound may call: each is one value for the whole query, so the twin's argument
 * and the statement's own WHERE agree. Lower-cased; anything else keeps the whole-history dedup.
 */
const QUERY_CONSTANT_FUNCTIONS: ReadonlySet<string> = new Set([
  "now",
  "now64",
  "today",
  "yesterday",
  "todate",
  "todate32",
  "todatetime",
  "todatetime64",
  "cast",
  "plus",
  "minus",
  "multiply",
  "intdiv",
  "datediff",
  "least",
  "greatest",
  "fromunixtimestamp",
  "fromunixtimestamp64milli",
  ...["second", "minute", "hour", "day", "week", "month", "quarter", "year"].flatMap((unit) => [
    `tointerval${unit}`,
    `add${unit}s`,
    `subtract${unit}s`,
  ]),
  ...["minute", "hour", "day", "week", "month"].map((unit) => `tostartof${unit}`),
  "tostartofinterval",
]);

/** `value` as a tree node, in a list of none or one. */
export function nodesOf(value: unknown): SqlAstNode[] {
  return typeof value === "object" &&
    value !== null &&
    typeof (value as SqlAstNode).type === "string"
    ? [value as SqlAstNode]
    : [];
}

/** The conditions `value` ANDs together, each on its own; an `OR` stays one condition. */
export function conjuncts(value: unknown): SqlAstNode[] {
  return nodesOf(value).flatMap((node) =>
    node.type === "Function" && node.name === "and" && Array.isArray(node.arguments)
      ? node.arguments.flatMap(conjuncts)
      : [node],
  );
}

/** A non-NULL literal, a query parameter, or an allowed function of those: no column, no query. */
export function isQueryConstant(node: SqlAstNode): boolean {
  if (node.type === "Literal") return node.value_type !== "Null";
  if (node.type === "QueryParameter") return true;
  if (node.type !== "Function" || typeof node.name !== "string") return false;
  if (!QUERY_CONSTANT_FUNCTIONS.has(node.name.toLowerCase())) return false;
  const args = [
    ...(Array.isArray(node.arguments) ? node.arguments : []),
    ...(Array.isArray(node.parameters) ? node.parameters : []),
  ];
  return args.every((argument) => nodesOf(argument).some(isQueryConstant));
}

/** The bound of a `column >= bound` conjunct (either way round) on the column `isColumn` names. */
export function lowerBoundsOf({
  conjunct,
  isColumn,
}: {
  conjunct: SqlAstNode;
  isColumn: (identifier: SqlAstNode) => boolean;
}): SqlAstNode[] {
  const side = typeof conjunct.name === "string" ? LOWER_BOUND_COLUMN[conjunct.name] : undefined;
  if (conjunct.type !== "Function" || side === undefined || !Array.isArray(conjunct.arguments)) {
    return [];
  }
  const columns = nodesOf(conjunct.arguments[side]);
  const isOnColumn = columns.some((node) => node.type === "Identifier" && isColumn(node));
  return isOnColumn ? nodesOf(conjunct.arguments[1 - side]).filter(isQueryConstant) : [];
}

/**
 * The column `node` references as written, `column` or `qualifier.column`, lowercased, unless a
 * SELECT alias shadows it: none or one.
 */
function writtenColumns(node: SqlAstNode, shadowed: ReadonlySet<string>): string[] {
  if (node.type !== "Identifier") return [];
  const parts = Array.isArray(node.name_parts) ? node.name_parts : [node.name];
  if (parts.length > 2 || !parts.every((part) => typeof part === "string")) return [];
  const written = (parts as string[]).join(".").toLowerCase();
  return shadowed.has(written) ? [] : [written];
}

/** The SELECT's WHERE and PREWHERE conditions: the ones that reach what the scan reads. */
function scanConditions(select: SqlAstNode): SqlAstNode[] {
  return [...conjuncts(select.prewhere), ...conjuncts(select.where)];
}

/** Names the SELECT list gives its expressions, lowercased: they shadow a bare column. */
function selectAliases(select: SqlAstNode): Set<string> {
  const items = Array.isArray(select.select) ? select.select.flatMap(nodesOf) : [];
  return new Set(
    items.flatMap(({ alias }) => (typeof alias === "string" ? [alias.toLowerCase()] : [])),
  );
}

/**
 * The columns one SELECT bounds below with a query constant in WHERE or PREWHERE, as written
 * (`occurredat`, `t.occurredat`). A bare name a SELECT alias shadows is no column's bound.
 */
export function lowerBoundedColumnsOf(select: SqlAstNode): string[] {
  const shadowed = selectAliases(select);
  const bounded = new Set<string>();
  for (const conjunct of scanConditions(select)) {
    const side = typeof conjunct.name === "string" ? LOWER_BOUND_COLUMN[conjunct.name] : undefined;
    if (side === undefined || !Array.isArray(conjunct.arguments)) continue;
    const [column] = nodesOf(conjunct.arguments[side]).flatMap((node) =>
      writtenColumns(node, shadowed),
    );
    const isBound = lowerBoundsOf({ conjunct, isColumn: () => true }).length > 0;
    if (column !== undefined && isBound) bounded.add(column);
  }
  return [...bounded];
}

/** The columns one SELECT equates with a query constant in WHERE or PREWHERE, as written. */
export function keyEqualitiesOf(select: SqlAstNode): string[] {
  const shadowed = selectAliases(select);
  const equated = new Set<string>();
  for (const conjunct of scanConditions(select)) {
    if (conjunct.type !== "Function" || conjunct.name !== "equals") continue;
    const sides = Array.isArray(conjunct.arguments) ? conjunct.arguments.flatMap(nodesOf) : [];
    for (const [index, node] of sides.entries()) {
      const other = sides[1 - index];
      if (!other || !isQueryConstant(other)) continue;
      for (const written of writtenColumns(node, shadowed)) equated.add(written);
    }
  }
  return [...equated];
}
