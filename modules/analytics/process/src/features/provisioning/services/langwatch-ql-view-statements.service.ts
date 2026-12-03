/**
 * @see ./catalog/lwql-views.ts: the catalog these statements are built from
 * @see ./provisioning.ts: the access model applied over them
 * @see specs/lwql/api.feature
 */

import { removedTraceKeys, TRACE_REMOVALS_TABLE } from "@langwatch/clickhouse-markers";

import { LWQL_COLUMNS_MANIFEST } from "../../../rules/lwql-columns-manifest.rules.ts";
import { LWQL_TRACE_ID_COLUMN, twinViewName } from "../../../rules/lwql-dedup-trace-ids.rules.ts";
import { TENANT_COLUMN } from "../../../rules/lwql-view-catalog.rules.ts";
import { type LangWatchQLDedupStrategy } from "../../../rules/lwql-view-dedup-shape.rules.ts";
import {
  KEY_MAP_COLUMNS,
  type LangWatchQLNames,
} from "../../../services/langwatch-ql-access-model.service.ts";
import {
  LangWatchQLCatalogShapesService,
  type LangWatchQLViewColumn,
  type LangWatchQLViewDefinition,
} from "../../../services/langwatch-ql-catalog-shapes.service.ts";
import { LangWatchQLSqlTextService } from "../../../services/langwatch-ql-sql-text.service.ts";
import { LWQL_SOURCE_ALIAS } from "../../lwql-catalogue/rules/lwql-source-alias.rules.ts";
import { postgresEngineColumnType } from "../rules/lwql-postgres-engine-type.rules.ts";
import { LangWatchQLViewDedupService } from "./langwatch-ql-view-dedup.service.ts";

const catalogShapes = LangWatchQLCatalogShapesService.create();
const sqlText = LangWatchQLSqlTextService.create();
const viewDedup = LangWatchQLViewDedupService.create();

/**
 * The strategy the shipped views use where a catalog entry pins none of its own
 * (`LangWatchQLViewDedup.strategy`, in `./catalog/types.ts`). Set by measurement, not by
 * preference.
 */
export const SHIPPED_LWQL_DEDUP: LangWatchQLDedupStrategy = "final";

/**
 * Spend ledgers and rollups over a trace-bearing source: they keep a removed trace's cost in every
 * total and only blank its `TraceId` (trace-removal.feature, spend totals).
 */
export const LWQL_SPEND_VIEWS: ReadonlySet<string> = new Set([
  "gateway_request_spend",
  "governance_hourly_kpis",
  "simulation_metric_rollups",
]);

/**
 * Alias every view body gives its source table. Load-bearing, not cosmetic.
 */
const SOURCE_ALIAS = LWQL_SOURCE_ALIAS;

/**
 * Alias the tenant-predicate subquery gives the key map. Needed because the key map and every
 * mapped source name their tenant column identically; see {@link postgresTenantPredicate}.
 */
const KEY_MAP_ALIAS = "km";

/** One of the source table's columns, qualified so no projection alias wins. */
function sourceColumn(name: string): string {
  return `${SOURCE_ALIAS}.${sqlText.quotedColumn(name)}`;
}

/**
 * The column a dataset's source table names the owning project with. One name across both
 * residences, and that is a design decision rather than a coincidence: the fact tables call it
 * this, and the approved PostgreSQL views rename the application's `projectId` to match.
 */

/**
 * The physical table a view reads. A PostgreSQL-resident dataset's source is the engine table
 * in the *LangWatchQL* database rather than a fact table in the application's, so the database
 * is chosen from the entry rather than always taken from the argument.
 */
function sourceRelation({
  names,
  sourceDatabase,
  view,
}: {
  names: LangWatchQLNames;
  sourceDatabase: string;
  view: LangWatchQLViewDefinition;
}): string {
  const database = catalogShapes.isPostgresResident(view) ? names.database : sourceDatabase;

  return `${sqlText.assertIdentifier(database, "sourceDatabase")}.${sqlText.assertIdentifier(view.sourceTable, "sourceTable")}`;
}

/**
 * The predicate a PostgreSQL-resident view carries so the read that reaches the primary is the
 * caller's tenant and not the whole table.
 */
function postgresTenantPredicate({
  names,
  sourceDatabase,
}: {
  names: LangWatchQLNames;
  /** Where the key map lives: in a real deploy, the app's own ClickHouse database (00084). */
  sourceDatabase: string;
}): string {
  // The key map is aliased and the inner reference qualified because the two relations name
  // their tenant column the same way: written bare, the identifier could bind to the outer
  // scope and turn this into a correlated subquery, which ClickHouse does not support and would
  // fail rather than silently widen — but failing at provisioning time is not a risk worth
  // taking for two characters.
  const keyMap = `${sqlText.assertIdentifier(sourceDatabase, "sourceDatabase")}.${sqlText.assertIdentifier(names.keyMapTable, "keyMapTable")}`;

  // A group project's session holds one hash per member, so the self-policy admits one row per
  // member and an equality kept only the first. `IN (subquery)` stays a set and is not pushed
  // down, so the bound is a min/max range of scalars: one tenant still sends an exact match, a
  // group sends the span of its members, and the row policy underneath decides the answer.
  const tenantId = `${KEY_MAP_ALIAS}.${sqlText.quotedColumn(KEY_MAP_COLUMNS.tenantId)}`;
  const bound = (fn: "min" | "max") =>
    `(SELECT ${fn}(${tenantId}) FROM ${keyMap} AS ${KEY_MAP_ALIAS})`;

  return (
    `WHERE ${sourceColumn(TENANT_COLUMN)} >= ${bound("min")}\n` +
    `  AND ${sourceColumn(TENANT_COLUMN)} <= ${bound("max")}`
  );
}

/**
 * Keeps one copy of a row the view repeats per project (tasks#1212); the row policy has already
 * dropped copies outside the caller's key set. The lowest project wins, so `TenantId` is stable
 * across reads. "" for a view with no fan-out.
 */
function postgresFanOutCollapse(view: LangWatchQLViewDefinition): string {
  const keys = view.postgres?.entityKeyColumns ?? [];
  if (keys.length === 0) return "";
  const byEntity = keys.map(sourceColumn).join(", ");
  return `\nORDER BY ${byEntity}, ${sourceColumn(TENANT_COLUMN)}\nLIMIT 1 BY ${byEntity}`;
}

/**
 * One grain column as a `GROUP BY` key: a derived column groups by its expression, so the view
 * holds one row per published value rather than one per source value it maps from.
 */
function groupKey(view: LangWatchQLViewDefinition, name: string): string {
  const column = view.columns.find((candidate) => candidate.name === name);
  return column?.expression
    ? catalogShapes.columnExpression({ column, source: sourceColumn })
    : sourceColumn(catalogShapes.physicalColumn(view, name));
}

/** The `GROUP BY` closing a grouped or settled view, with a settled view's `HAVING`; else "". */
function groupingClause({
  view,
  grouped,
  settled,
}: {
  view: LangWatchQLViewDefinition;
  grouped: boolean;
  settled: boolean;
}): string {
  if (!grouped && !settled) return "";
  const keys = grouped
    ? catalogShapes.grainColumns(view).map((name) => groupKey(view, name))
    : viewDedup.settledGroupKeys(view);
  const having = settled ? `\nHAVING ${viewDedup.settledHaving(view)}` : "";
  return `\nGROUP BY ${keys.join(", ")}${having}`;
}

/**
 * One projection expression under the `GROUP BY` render mode. A grain column passes through
 * untouched — it is what the view groups on — and every other column must be a summed measure,
 * whose expression sums inside the derived cast.
 */
function groupedColumnExpression(
  view: LangWatchQLViewDefinition,
  column: LangWatchQLViewColumn,
): string {
  const grain = catalogShapes.grainColumns(view);
  if (grain.includes(column.name)) {
    return catalogShapes.columnExpression({ column, source: sourceColumn });
  }

  // An aggregate-function column carries its own combinator in its expression
  // (`sumMerge`, `argMaxMerge`, a plain `max` for a SimpleAggregateFunction) —
  // itself an aggregate, so it is well-defined under the group.
  if (column.aggregate) {
    return catalogShapes.columnExpression({
      column,
      source: sourceColumn,
      joined: deriveJoinedColumnQualifier(view),
    });
  }

  if (!column.summed) {
    throw new Error(
      `LangWatchQL view ${view.name} groups by its grain, and column "${column.name}" is neither part of ` +
        `the grain nor a summed measure, so it would take an arbitrary value from its group`,
    );
  }

  return catalogShapes.columnExpression({ column, source: sourceColumn, isAggregated: true });
}

/**
 * One projection expression: an identity over a PostgreSQL engine table (the
 * approved view already renamed, a date cast back to its catalogue type), the
 * grouped form under `GROUP BY`, else the column's own expression.
 */
function projectedExpression({
  view,
  column,
  postgres,
  grouped,
  joinedColumn,
}: {
  view: LangWatchQLViewDefinition;
  column: LangWatchQLViewColumn;
  postgres: boolean;
  grouped: boolean;
  joinedColumn: ((name: string) => string) | undefined;
}): string {
  if (postgres) {
    const source = sourceColumn(column.name);
    // The engine table widens a date to read it right; the view keeps the catalogue's type.
    return postgresEngineColumnType(column.type) === column.type
      ? source
      : `CAST(${source} AS ${column.type})`;
  }

  if (grouped) {
    return groupedColumnExpression(view, column);
  }

  return catalogShapes.columnExpression({ column, source: sourceColumn, joined: joinedColumn });
}

/**
 * Qualifies a joined-table column, passed to a column's expression as its
 * `joined` argument. `undefined` for a single-table view, so a column there
 * cannot reference a table the view does not read.
 */
function deriveJoinedColumnQualifier(
  view: LangWatchQLViewDefinition,
): ((name: string) => string) | undefined {
  const { join } = view;
  if (!join) {
    return undefined;
  }

  return (name: string) =>
    `${sqlText.assertIdentifier(join.alias, "join alias")}.${sqlText.quotedColumn(name)}`;
}

/**
 * The `<kind> JOIN <table> AS <alias> ON <predicate>` clause, or `""` for a
 * single-table view — which is what keeps every existing view's SQL identical.
 * The joined table lives in the same source database as the primary.
 */
function joinRelationClause(view: LangWatchQLViewDefinition, sourceDatabase: string): string {
  const { join } = view;
  if (!join) {
    return "";
  }

  const relation = `${sqlText.assertIdentifier(sourceDatabase, "sourceDatabase")}.${sqlText.assertIdentifier(join.table, "join table")}`;

  return (
    `\n${join.kind ?? "INNER"} JOIN ${relation} ` +
    `AS ${sqlText.assertIdentifier(join.alias, "join alias")} ON ${join.on}`
  );
}

/**
 * The pre-filter clause: ANDed onto whatever `where` the dedup or postgres shape
 * already emitted, and opening the clause itself when there is none.
 */
function preFilterClause(view: LangWatchQLViewDefinition, where: string): string {
  if (!view.where) {
    return "";
  }

  return where ? `\n  AND (${view.where})` : `\nWHERE ${view.where}`;
}

/** Whether a ClickHouse source carries `TraceId` in the committed manifest. */
function sourceCarriesTraceId(view: LangWatchQLViewDefinition): boolean {
  if (catalogShapes.isPostgresResident(view)) return false;
  const table = LWQL_COLUMNS_MANIFEST.tables.find((entry) => entry.name === view.sourceTable);
  return table?.columns.some((column) => column.name === LWQL_TRACE_ID_COLUMN) ?? false;
}

/** Whether a view's source row is one of a removed trace's, over the source's removals table. */
function removedTracePredicate({
  view,
  sourceDatabase,
  negated,
}: {
  view: LangWatchQLViewDefinition;
  sourceDatabase: string;
  negated: boolean;
}): string {
  const removals = `${sqlText.assertIdentifier(sourceDatabase, "sourceDatabase")}.${TRACE_REMOVALS_TABLE}`;
  const keys = `(${sourceColumn(view.tenantColumn ?? TENANT_COLUMN)}, ifNull(${sourceColumn(LWQL_TRACE_ID_COLUMN)}, ''))`;
  return `${keys} ${negated ? "NOT IN" : "IN"} (${removedTraceKeys({ table: removals })})`;
}

/**
 * The removed-trace anti-join (ADR-217 §4) of a trace-level view, opening the clause when nothing
 * before it did; a spend view keeps its rows. The invoker's row policy bounds the removals table.
 */
function removedTracesClause({
  view,
  sourceDatabase,
  opened,
}: {
  view: LangWatchQLViewDefinition;
  sourceDatabase: string;
  opened: boolean;
}): string {
  if (!sourceCarriesTraceId(view) || LWQL_SPEND_VIEWS.has(view.name)) return "";
  if (!catalogShapes.viewSourceColumns(view).includes(LWQL_TRACE_ID_COLUMN)) {
    throw new Error(
      `LangWatchQL view ${view.name} reads ${view.sourceTable} but not its ${LWQL_TRACE_ID_COLUMN}, ` +
        `so it cannot leave archived and deleted traces out`,
    );
  }
  const predicate = removedTracePredicate({ view, sourceDatabase, negated: true });
  return opened ? `\n  AND ${predicate}` : `\nWHERE ${predicate}`;
}

/** A spend view's `TraceId`, empty for a removed trace so its cost stays without naming it. */
function maskedTraceIdExpression({
  view,
  column,
  expression,
  sourceDatabase,
}: {
  view: LangWatchQLViewDefinition;
  column: LangWatchQLViewColumn;
  expression: string;
  sourceDatabase: string;
}): string {
  if (!LWQL_SPEND_VIEWS.has(view.name) || column.name !== LWQL_TRACE_ID_COLUMN) return expression;
  if (!sourceCarriesTraceId(view)) {
    throw new Error(
      `LangWatchQL spend view ${view.name} reads ${view.sourceTable}, which carries no ${LWQL_TRACE_ID_COLUMN}`,
    );
  }
  return `if(${removedTracePredicate({ view, sourceDatabase, negated: false })}, '', ${expression})`;
}

/**
 * Refuses a `where`/`on` predicate whose columns no grant covers. The columns
 * are declared rather than parsed out of the SQL, so a predicate set without its
 * column list would silently deny the restricted read at query time.
 */
function assertPredicateColumnsDeclared(view: LangWatchQLViewDefinition): void {
  if (view.where && !view.whereSourceColumns?.length) {
    throw new Error(
      `LangWatchQL view ${view.name} sets a where predicate but no whereSourceColumns; ` +
        `list the columns it reads so they are granted`,
    );
  }

  if (!view.join) {
    return;
  }

  const on = view.join.onSourceColumns;
  if ((on?.primary?.length ?? 0) + (on?.joined?.length ?? 0) === 0) {
    throw new Error(
      `LangWatchQL view ${view.name} declares a join but no join.onSourceColumns; ` +
        `list the columns its ON reads on each side so they are granted`,
    );
  }
}

/**
 * Column-scoped `SELECT` on a view's source table. The catalog's source columns and nothing
 * else, so an off-catalog column is refused by the database with ACCESS_DENIED rather than by
 * the gateway.
 */

/** The `analytics.*` views, as the ClickHouse statements that create them. */
export class LangWatchQLViewStatementsService {
  static create(): LangWatchQLViewStatementsService {
    return new LangWatchQLViewStatementsService();
  }

  private constructor() {}

  /** Whether a view reads the removals table: its source carries `TraceId` (ADR-217 §4). */
  readsTraceRemovals(view: LangWatchQLViewDefinition): boolean {
    return sourceCarriesTraceId(view);
  }

  /**
   * The columns the restricted identity is granted on a dataset's source table. The two
   * residences answer this differently because their source tables are different objects.
   */
  grantedSourceColumns(view: LangWatchQLViewDefinition): readonly string[] {
    if (catalogShapes.isPostgresResident(view)) {
      return view.columns.map((column) => column.name);
    }

    return catalogShapes.viewSourceColumns(view);
  }

  /**
   * `CREATE OR REPLACE VIEW` for one catalog entry.
   */
  viewStatement({
    names,
    sourceDatabase,
    view,
    dedup,
    floor,
    traceIds,
    traceRemovalsGranted = true,
  }: {
    names: LangWatchQLNames;
    sourceDatabase: string;
    view: LangWatchQLViewDefinition;
    dedup: LangWatchQLDedupStrategy;
    /** Renders the floored twin, whose dedup reads only versions from this bound. */
    floor?: string;
    /** Renders the trace-ids twin, whose dedup reads only these traces. */
    traceIds?: string;
    /** False until the reader holds its removals grant: the body then reads no removals. */
    traceRemovalsGranted?: boolean;
  }): string {
    const relation = sourceRelation({ names, sourceDatabase, view });
    // A PostgreSQL-resident source keeps one row per key, so there is no version
    // to collapse and neither dedup shape applies; what it needs instead is the
    // predicate that keeps the read off the primary from being a whole-table one.
    const postgres = catalogShapes.isPostgresResident(view);
    // A join reaches a second fact table in the same source database. Refused for
    // a PostgreSQL-resident dataset, whose only relation is its own engine table.
    if (view.join && postgres) {
      throw new Error(
        `LangWatchQL view ${view.name} declares a join and is PostgreSQL-resident; ` +
          `a join reads a second ClickHouse fact table and cannot apply here`,
      );
    }

    assertPredicateColumnsDeclared(view);
    const joinedColumn = deriveJoinedColumnQualifier(view);
    const strategy = viewDedup.strategyFor({ view, dedup });
    // Any aggregating source renders as a `GROUP BY`, whether its published grain
    // is narrower than the engine key (a rollup that groups away a breakdown
    // column) or equal to it (a per-key rollup whose measures are aggregate
    // states only a merge combinator can read). `FINAL` is not an option for the
    // latter: after a merge the state column is still binary.
    const grouped = !postgres && view.dedup.aggregating === true;
    const settled = !postgres && strategy === "settled";
    const projection = view.columns
      .map((column) => {
        const projected = projectedExpression({ view, column, postgres, grouped, joinedColumn });
        const expression = traceRemovalsGranted
          ? maskedTraceIdExpression({ view, column, expression: projected, sourceDatabase })
          : projected;

        return `  ${expression} AS ${sqlText.quotedColumn(column.name)}`;
      })
      .join(",\n");
    const floored = floor === undefined ? {} : { floor };
    const from = settled
      ? viewDedup.settledRelation({ view, relation, ...floored })
      : viewDedup.relation({
          view,
          relation,
          strategy,
          engineDedup: !postgres && !grouped,
          ...floored,
          ...(traceIds === undefined ? {} : { traceIds }),
        });
    const joinClause = joinRelationClause(view, sourceDatabase);
    const enginePredicate =
      strategy === "in-tuple" ? `\n${viewDedup.predicate({ view, relation, ...floored })}` : "";
    const where = postgres
      ? `\n${postgresTenantPredicate({ names, sourceDatabase })}`
      : enginePredicate;
    const preFilter = preFilterClause(view, where);
    const removed = traceRemovalsGranted
      ? removedTracesClause({ view, sourceDatabase, opened: `${where}${preFilter}` !== "" })
      : "";
    const grouping = groupingClause({ view, grouped, settled });
    const collapse = postgres ? postgresFanOutCollapse(view) : "";

    const viewName = twinViewName({ view: view.name, floor, traceIds });
    return (
      `CREATE OR REPLACE VIEW ` +
      `${sqlText.assertIdentifier(names.database, "database")}.${sqlText.assertIdentifier(viewName, "view")}\n` +
      `SQL SECURITY INVOKER\n` +
      `AS SELECT\n${projection}\n` +
      `FROM ${from}${joinClause}${where}${preFilter}${removed}${grouping}${collapse}`
    );
  }

  /**
   * The column grant that bounds what the view may read. The catalog's source columns and
   * nothing else, so an off-catalog column is refused by the database with ACCESS_DENIED rather
   * than by the gateway.
   */
  sourceColumnGrantStatement({
    names,
    sourceDatabase,
    view,
  }: {
    names: LangWatchQLNames;
    sourceDatabase: string;
    view: LangWatchQLViewDefinition;
  }): string {
    const columns = this.grantedSourceColumns(view)
      .map((column) => sqlText.quotedColumn(column))
      .join(", ");

    return (
      `GRANT SELECT(${columns}) ON ${sourceRelation({ names, sourceDatabase, view })} ` +
      `TO ${sqlText.assertIdentifier(names.restrictedUser, "restrictedUser")}`
    );
  }

  /** Column-scoped `SELECT` on a joined view's *second* source table. */
  buildJoinSourceColumnGrantStatement({
    names,
    sourceDatabase,
    view,
  }: {
    names: LangWatchQLNames;
    sourceDatabase: string;
    view: LangWatchQLViewDefinition;
  }): string | undefined {
    const { join } = view;
    if (!join) {
      return undefined;
    }

    const columns = [...new Set([...join.sourceColumns, ...(join.onSourceColumns?.joined ?? [])])]
      .map((column) => sqlText.quotedColumn(column))
      .join(", ");
    const relation = `${sqlText.assertIdentifier(sourceDatabase, "sourceDatabase")}.${sqlText.assertIdentifier(join.table, "join table")}`;

    return (
      `GRANT SELECT(${columns}) ON ${relation} ` +
      `TO ${sqlText.assertIdentifier(names.restrictedUser, "restrictedUser")}`
    );
  }
}
