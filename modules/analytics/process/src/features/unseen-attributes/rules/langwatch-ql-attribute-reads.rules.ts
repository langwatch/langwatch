/**
 * The attribute keys a parsed statement reads as literals, each traced to the stored map its view
 * serves. All or nothing: one read that cannot be traced leaves the whole statement unjudged.
 */
import type { SqlAstNode } from "../../../rules/langwatch-ql-parser.rules.ts";
import { viewsOf } from "../../../rules/langwatch-ql-statement-description.rules.ts";
import { isContentAttributeKey } from "../../../rules/lwql-content-gating.rules.ts";
import { LWQL_VIEW_CATALOG, pickLwqlViewByName } from "../../../rules/lwql-view-catalog.rules.ts";

/** A stored attribute map whose keys can be checked. */
export type AttributeMapName = "trace" | "span" | "resource";

/** Keys of one attribute map. */
export type AttributeMapKeys = Readonly<{ map: AttributeMapName; keys: readonly string[] }>;

/** The view columns that serve a stored map key for key, less the captured-content keys. */
export const CHECKABLE_ATTRIBUTE_MAPS: readonly Readonly<{
  map: AttributeMapName;
  view: string;
  column: string;
}>[] = [
  { map: "trace", view: "traces", column: "Attributes" },
  { map: "span", view: "spans", column: "SpanAttributes" },
  { map: "resource", view: "spans", column: "ResourceAttributes" },
];

const isMapType = (type: string): boolean => type.startsWith("Map(");

/** Every name a view gives a map column: naming one is a read that has to be traced. */
const MAP_COLUMN_NAMES: ReadonlySet<string> = new Set(
  LWQL_VIEW_CATALOG.flatMap((view) =>
    view.columns.filter((column) => isMapType(column.type)).map((column) => column.name),
  ),
);

/** The functions that take a map and one key. */
const KEY_READS: ReadonlySet<string> = new Set(["arrayElement", "mapContains"]);

/** The one view a SELECT reads and the names that may qualify its columns. */
type Scope = Readonly<{ view: string; qualifiers: readonly string[] }>;

/** A join, a subquery, a CTE or no table: no catalogue view has an empty name. */
const NO_VIEW: Scope = { view: "", qualifiers: [] };

type Walk = { isDoubtful: boolean; readonly reads: Map<AttributeMapName, Set<string>> };

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null;
}

function isNodeOf(value: unknown, type: string): value is SqlAstNode {
  return isRecord(value) && value.type === type;
}

/** The alias of the only table in a SELECT's FROM, as a list of none or one. */
function tableAliasesOf(select: SqlAstNode): string[] {
  const children = isRecord(select.from) ? select.from.children : undefined;
  const [only]: unknown[] = Array.isArray(children) ? children : [];
  const expression = isRecord(only) ? only.table_expression : undefined;
  const table = isRecord(expression) ? expression.database_and_table_name : undefined;
  return isRecord(table) && typeof table.alias === "string" ? [table.alias] : [];
}

function scopeOf(select: SqlAstNode): Scope {
  const [view] = viewsOf(select);
  if (view === undefined || pickLwqlViewByName(view) === undefined) return NO_VIEW;
  return { view, qualifiers: [view, ...tableAliasesOf(select)] };
}

function segmentsOf(identifier: SqlAstNode): string[] {
  const parts = Array.isArray(identifier.name_parts) ? identifier.name_parts : [identifier.name];
  return parts.filter((part): part is string => typeof part === "string");
}

/** Whether an identifier may name a map: any segment does, unless its view has it as no map. */
function mayNameMap(identifier: SqlAstNode, scope: Scope): boolean {
  const named = segmentsOf(identifier).filter((segment) => MAP_COLUMN_NAMES.has(segment));
  const columns = pickLwqlViewByName(scope.view)?.columns;
  return named.some((name) => {
    const column = columns?.find((each) => each.name === name);
    return column === undefined || isMapType(column.type);
  });
}

/** The checkable map an identifier names in full, as a list of none or one. */
function checkableMapsOf(identifier: SqlAstNode, scope: Scope): AttributeMapName[] {
  const segments = segmentsOf(identifier);
  const column = segments.at(-1);
  const qualifier = segments.at(-2);
  if (qualifier !== undefined && !scope.qualifiers.includes(qualifier)) return [];
  return CHECKABLE_ATTRIBUTE_MAPS.filter(
    (each) => each.view === scope.view && each.column === column,
  ).map((each) => each.map);
}

/** A string literal's text, as a list of none or one. */
export function stringLiterals(value: unknown): string[] {
  if (!isNodeOf(value, "Literal") || value.value_type !== "String") return [];
  return typeof value.value === "string" ? [value.value] : [];
}

function isKeyRead(value: unknown): value is SqlAstNode {
  return isNodeOf(value, "Function") && KEY_READS.has(String(value.name));
}

/** Records `map['key']` and answers true, or answers false for any other shape. */
function recordKeyRead({
  call,
  scope,
  walk,
}: {
  call: SqlAstNode;
  scope: Scope;
  walk: Walk;
}): boolean {
  const [base, index, ...rest]: unknown[] = Array.isArray(call.arguments) ? call.arguments : [];
  if (rest.length > 0 || !isNodeOf(base, "Identifier")) return false;
  const [map] = checkableMapsOf(base, scope);
  const [key] = stringLiterals(index);
  if (map === undefined || key === undefined) return false;
  // The view serves captured content under other columns, so its keys say nothing here.
  if (isContentAttributeKey(key)) return false;
  walk.reads.set(map, (walk.reads.get(map) ?? new Set()).add(key));
  return true;
}

/** `x['key']` or `x[{key:String}]`: only a map takes a string, and this one was not traced. */
function hasStringIndex(call: SqlAstNode): boolean {
  const index: unknown = Array.isArray(call.arguments) ? call.arguments[1] : undefined;
  if (stringLiterals(index).length > 0) return true;
  return isNodeOf(index, "QueryParameter") && String(index.param_type).includes("String");
}

/** An alias over a map column's name, or a CTE over a view's, changes what the name reads. */
function rebindsName(node: Readonly<Record<string, unknown>>): boolean {
  if (typeof node.alias === "string" && MAP_COLUMN_NAMES.has(node.alias)) return true;
  if (!isNodeOf(node, "WithElement") || typeof node.name !== "string") return false;
  return MAP_COLUMN_NAMES.has(node.name) || pickLwqlViewByName(node.name) !== undefined;
}

function visit({ value, scope, walk }: { value: unknown; scope: Scope; walk: Walk }): void {
  if (walk.isDoubtful || !isRecord(value)) return;
  if (rebindsName(value)) {
    walk.isDoubtful = true;
    return;
  }
  if (isNodeOf(value, "Identifier")) {
    walk.isDoubtful = mayNameMap(value, scope);
    return;
  }
  if (isKeyRead(value)) {
    if (recordKeyRead({ call: value, scope, walk })) return;
    walk.isDoubtful = hasStringIndex(value);
  }
  const inner = isNodeOf(value, "SelectQuery") ? scopeOf(value) : scope;
  for (const [field, child] of Object.entries(value)) {
    if (field !== "location") visit({ value: child, scope: inner, walk });
  }
}

/**
 * The literal keys one statement reads, per stored map. Empty when it reads none, and on any
 * doubt: a computed or parameterised key, the map used whole, or a map no single view explains.
 */
export function literalAttributeReads(statements: readonly SqlAstNode[]): AttributeMapKeys[] {
  if (statements.length !== 1) return [];
  const walk: Walk = { isDoubtful: false, reads: new Map() };
  visit({ value: statements[0], scope: NO_VIEW, walk });
  if (walk.isDoubtful) return [];
  return [...walk.reads].map(([map, keys]) => ({ map, keys: [...keys] }));
}
