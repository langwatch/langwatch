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
  "toint64",
  "toyear",
  "tomonth",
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

/** One side of a comparison that bounds a column, and the constant it is bounded by. */
export interface LangWatchQLBoundPair {
  readonly column: SqlAstNode;
  readonly bound: SqlAstNode;
}

/** The column side and the constant bound of a `column >= bound` conjunct, either way round. */
export function lowerBoundPairsOf(conjunct: SqlAstNode): LangWatchQLBoundPair[] {
  return boundPairsOf({ conjunct, lowerSide: 0 });
}

/** The same of a `column < bound` conjunct. */
export function upperBoundPairsOf(conjunct: SqlAstNode): LangWatchQLBoundPair[] {
  return boundPairsOf({ conjunct, lowerSide: 1 });
}

/**
 * The pair a comparison holds: `lowerSide` 0 reads its lower bound's column, 1 the other
 * argument, whose bound is an upper one.
 */
function boundPairsOf({
  conjunct,
  lowerSide,
}: {
  conjunct: SqlAstNode;
  lowerSide: 0 | 1;
}): LangWatchQLBoundPair[] {
  const lower = typeof conjunct.name === "string" ? LOWER_BOUND_COLUMN[conjunct.name] : undefined;
  const side = lower === undefined ? undefined : Math.abs(lower - lowerSide);
  if (conjunct.type !== "Function" || side === undefined || !Array.isArray(conjunct.arguments)) {
    return [];
  }
  const [column] = nodesOf(conjunct.arguments[side]);
  if (!column) return [];
  return nodesOf(conjunct.arguments[1 - side])
    .filter(isQueryConstant)
    .map((bound) => ({ column, bound }));
}

/**
 * The column `node` references as written, `column` or `qualifier.column` (a `database.view.`
 * prefix read as `view.`), lowercased, unless an alias shadows it: none or one.
 */
function writtenColumns(node: SqlAstNode, shadowed: ReadonlySet<string>): string[] {
  if (node.type !== "Identifier") return [];
  const parts = Array.isArray(node.name_parts) ? node.name_parts : [node.name];
  if (parts.length > 3 || !parts.every((part) => typeof part === "string")) return [];
  const written = (parts as string[]).slice(-2).join(".").toLowerCase();
  return shadowed.has(written) ? [] : [written];
}

/** The SELECT's WHERE and PREWHERE conditions: the ones that reach what the scan reads. */
function scanConditions(select: SqlAstNode): SqlAstNode[] {
  return [...conjuncts(select.prewhere), ...conjuncts(select.where)];
}

/**
 * Names the SELECT list and the SELECT's own `WITH` give their expressions, lowercased: each
 * shadows a bare column of the same name (`WITH now() AS OccurredAt`).
 */
function selectAliases(select: SqlAstNode): Set<string> {
  const items = [select.select, select.with].flatMap((list) =>
    Array.isArray(list) ? list.flatMap(nodesOf) : [],
  );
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
    for (const { column } of lowerBoundPairsOf(conjunct)) {
      for (const written of writtenColumns(column, shadowed)) bounded.add(written);
    }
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
