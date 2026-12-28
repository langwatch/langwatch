/**
 * The literal attribute keys that empty a statement's result by being missing. A missing key
 * reads as '', so it matters only where '' passes no row or shows nothing; a key that is
 * excluded, a fallback or one output of several explains no empty result.
 */
import type { SqlAstNode } from "../../../rules/langwatch-ql-parser.rules.ts";
import { viewsOf } from "../../../rules/langwatch-ql-statement-description.rules.ts";
import { conjuncts, nodesOf } from "../../../rules/lwql-lower-bound.rules.ts";
import { pickLwqlViewByName } from "../../../rules/lwql-view-catalog.rules.ts";
import { stringLiterals } from "./langwatch-ql-attribute-reads.rules.ts";

type EmptyingKeys = Readonly<{
  /** Each is required by a filter: any one of them missing leaves no row. */
  required: readonly string[];
  /** Together they are all the statement shows: it is empty only when every one is missing. */
  shown: readonly string[];
}>;

/** What a missing key reads as: `''` itself, or what a conversion makes of it. */
type MissingValue = "blank" | "zero" | "null";

/** Conversions that read '' as zero or NULL; the plain ones refuse it, and the query fails. */
const NUMBER_CONVERSION = /^to(?:U?Int(?:8|16|32|64)|Float(?:32|64))Or(Zero|Null)$/;

/**
 * The aggregates that answer zero, blank or NULL over rows that all hold one missing value.
 * `sum` and `avg` refuse text, and `uniq` counts '' and 0 as one value but skips NULL.
 */
const EMPTY_OVER: ReadonlyMap<string, readonly MissingValue[]> = new Map<
  string,
  readonly MissingValue[]
>([
  ["sum", ["zero", "null"]],
  ["avg", ["zero", "null"]],
  ["min", ["blank", "zero", "null"]],
  ["max", ["blank", "zero", "null"]],
  ["any", ["blank", "zero", "null"]],
  ["anylast", ["blank", "zero", "null"]],
  ["uniq", ["null"]],
  ["uniqexact", ["null"]],
  ["uniqcombined", ["null"]],
]);

/** The functions whose answer is always a date or a time, which shows no data by itself. */
const TIME_BUCKET =
  /^(?:toStartOf[A-Z]\w*|toMonday|toLastDayOfMonth|date_?trunc|toDate(?:32|Time|Time64)?)$/i;

function argumentsOf(node: SqlAstNode): SqlAstNode[] {
  if (node.type !== "Function" || !Array.isArray(node.arguments)) return [];
  return node.arguments.flatMap(nodesOf);
}

function nameOf({ name }: SqlAstNode): string {
  return typeof name === "string" ? name : "";
}

/** The key a call to `reader` takes, as a list of none or one. */
function keysReadBy({
  reader,
  node,
}: {
  reader: "arrayElement" | "mapContains";
  node: SqlAstNode | undefined;
}): string[] {
  if (node === undefined || node.name !== reader) return [];
  return stringLiterals(argumentsOf(node)[1]);
}

/** The key of `map['key']`, as a list of none or one. */
function valueKeys(node: SqlAstNode | undefined): string[] {
  return keysReadBy({ reader: "arrayElement", node });
}

/** The key compared with a literal that '' can never satisfy, either way round. */
function comparedKeys({
  condition,
  isUnmetByMissing,
}: {
  condition: SqlAstNode;
  isUnmetByMissing: (text: string) => boolean;
}): string[] {
  const [left, right] = argumentsOf(condition);
  if (stringLiterals(right).some(isUnmetByMissing)) return valueKeys(left);
  return stringLiterals(left).some(isUnmetByMissing) ? valueKeys(right) : [];
}

/** The strings an IN lists; none when a member is no string. One member stands without a list. */
function listedStrings(list: SqlAstNode | undefined): string[] {
  if (list?.type !== "Literal" || !Array.isArray(list.value)) return stringLiterals(list);
  const strings = list.value.flatMap((member: object) =>
    stringLiterals({ ...member, type: "Literal" }),
  );
  return strings.length === list.value.length ? strings : [];
}

/** The key without which a condition holds for no row, as a list of none or one. */
function requiredKeys(condition: SqlAstNode): string[] {
  const [subject, list] = argumentsOf(condition);
  switch (condition.name) {
    case "equals":
      return comparedKeys({ condition, isUnmetByMissing: (text) => text !== "" });
    case "notEquals":
      return comparedKeys({ condition, isUnmetByMissing: (text) => text === "" });
    case "in": {
      const strings = listedStrings(list);
      return strings.length > 0 && !strings.includes("") ? valueKeys(subject) : [];
    }
    case "notEmpty":
      return valueKeys(subject);
    case "mapContains":
      return keysReadBy({ reader: "mapContains", node: condition });
    default:
      return [];
  }
}

/** A bare or converted read of one key, and what it gives when the key is missing. */
function missingValuesOf(node: SqlAstNode): { key: string; value: MissingValue }[] {
  const bare = valueKeys(node);
  if (bare.length > 0) return bare.map((key) => ({ key, value: "blank" }));
  const fallback = NUMBER_CONVERSION.exec(nameOf(node))?.[1];
  if (fallback === undefined) return [];
  const value: MissingValue = fallback === "Null" ? "null" : "zero";
  return valueKeys(argumentsOf(node)[0]).map((key) => ({ key, value }));
}

/** The key without which an output shows nothing, as a list of none or one. */
function shownKeys(output: SqlAstNode): string[] {
  const [direct] = missingValuesOf(output);
  if (direct) return [direct.key];
  const contained = keysReadBy({ reader: "mapContains", node: output });
  if (contained.length > 0) return contained;
  const [argument, ...others] = argumentsOf(output);
  if (argument === undefined || others.length > 0) return [];
  // ClickHouse reads these names in any case, and refuses the ones it does not.
  const aggregate = nameOf(output).toLowerCase();
  if (aggregate === "countif") return requiredKeys(argument);
  return missingValuesOf(argument).flatMap(({ key, value }) =>
    EMPTY_OVER.get(aggregate)?.includes(value) ? [key] : [],
  );
}

function isTimeOutput({
  output,
  timeColumn,
}: {
  output: SqlAstNode;
  timeColumn: string | undefined;
}): boolean {
  if (output.type === "Function") return TIME_BUCKET.test(nameOf(output));
  return output.type === "Identifier" && nameOf(output).split(".").at(-1) === timeColumn;
}

/** The keys behind every output that is no time; none when one shows anything else. */
function keysBehindEveryOutput(select: SqlAstNode): string[] {
  // A WITH may give a name used here another meaning.
  if (Array.isArray(select.with) && select.with.length > 0) return [];
  const [timeColumn] = viewsOf(select).map((view) => pickLwqlViewByName(view)?.timeColumn);
  const outputs = Array.isArray(select.select) ? select.select.flatMap(nodesOf) : [];
  const keys = outputs
    .filter((output) => !isTimeOutput({ output, timeColumn }))
    .map((output) => shownKeys(output));
  return keys.every((each) => each.length > 0) ? keys.flat() : [];
}

/** The one SELECT of a query, as a list of none (a UNION, an EXCEPT) or one. */
function onlySelectsOf(query: SqlAstNode): SqlAstNode[] {
  if (query.type !== "SelectWithUnionQuery" || !Array.isArray(query.selects)) return [];
  const selects = query.selects.flatMap(nodesOf);
  return selects.length === 1 ? selects.filter(({ type }) => type === "SelectQuery") : [];
}

/** A SELECT, then the SELECT that is its only source, and so on down. */
function sourceChain(select: SqlAstNode): SqlAstNode[] {
  const sources = nodesOf(select.from).flatMap(({ children }) =>
    Array.isArray(children) ? children.flatMap(nodesOf) : [],
  );
  if (sources.length !== 1) return [select];
  const inner = sources
    .flatMap((source) => nodesOf(source.table_expression))
    .flatMap((table) => nodesOf(table.subquery))
    .flatMap((subquery) => nodesOf(subquery.query))
    .flatMap(onlySelectsOf);
  return [select, ...inner.flatMap(sourceChain)];
}

/**
 * The keys whose absence by itself empties one statement's result. Read only where
 * `literalAttributeReads` traced every key: OR, NOT, HAVING, joins, CTEs and UNION are not judged.
 */
export function emptyingKeysOf(statements: readonly SqlAstNode[]): EmptyingKeys {
  const [select] = statements.flatMap(onlySelectsOf);
  if (select === undefined) return { required: [], shown: [] };
  const conditions = sourceChain(select).flatMap((each) => [
    ...conjuncts(each.prewhere),
    ...conjuncts(each.where),
  ]);
  return { required: conditions.flatMap(requiredKeys), shown: keysBehindEveryOutput(select) };
}
