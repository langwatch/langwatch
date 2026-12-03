/**
 * How a LangWatchQL view leaves out the traces a person archived or deleted (ADR-217 §4).
 * @see modules/trace/specs/trace-removal.feature
 */

import { removedTraceKeys, TRACE_REMOVALS_TABLE } from "@langwatch/clickhouse-markers";

import { LWQL_COLUMNS_MANIFEST } from "../../../rules/lwql-columns-manifest.rules.ts";
import { LWQL_TRACE_ID_COLUMN } from "../../../rules/lwql-dedup-trace-ids.rules.ts";
import { TENANT_COLUMN } from "../../../rules/lwql-view-catalog.rules.ts";
import {
  LangWatchQLCatalogShapesService,
  type LangWatchQLViewColumn,
  type LangWatchQLViewDefinition,
} from "../../../services/langwatch-ql-catalog-shapes.service.ts";
import { LangWatchQLSqlTextService } from "../../../services/langwatch-ql-sql-text.service.ts";
import { LWQL_SOURCE_ALIAS } from "../../lwql-catalogue/rules/lwql-source-alias.rules.ts";

const catalogShapes = LangWatchQLCatalogShapesService.create();
const sqlText = LangWatchQLSqlTextService.create();

/**
 * Spend ledgers and rollups over a trace-bearing source: they keep a removed trace's cost in every
 * total and only blank its `TraceId` (trace-removal.feature, spend totals).
 */
export const LWQL_SPEND_VIEWS: ReadonlySet<string> = new Set([
  "gateway_request_spend",
  "governance_hourly_kpis",
  "simulation_metric_rollups",
]);

/** One of the source table's columns, qualified so no projection alias wins. */
function sourceColumn(name: string): string {
  return `${LWQL_SOURCE_ALIAS}.${sqlText.quotedColumn(name)}`;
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

export class LangWatchQLRemovedTracesService {
  static create(): LangWatchQLRemovedTracesService {
    return new LangWatchQLRemovedTracesService();
  }

  private constructor() {}

  /** Whether a view reads the removals table: its source carries `TraceId` (ADR-217 §4). */
  readsTraceRemovals(view: LangWatchQLViewDefinition): boolean {
    return sourceCarriesTraceId(view);
  }

  /**
   * The removed-trace anti-join (ADR-217 §4) of a trace-level view, opening the clause when nothing
   * before it did; a spend view keeps its rows. The invoker's row policy bounds the removals table.
   */
  clause({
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
  maskedTraceId({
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
}
