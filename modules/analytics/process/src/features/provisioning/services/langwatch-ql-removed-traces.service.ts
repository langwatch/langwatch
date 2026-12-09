/**
 * How a LangWatchQL view leaves out the traces a person archived or deleted (ADR-217 §4).
 * @see specs/lwql/removed-traces.feature
 */

import { removedTraceKeys, TRACE_REMOVALS_TABLE } from "@langwatch/clickhouse-markers";

import { TENANT_COLUMN } from "../../../rules/lwql-view-catalog.rules.ts";
import {
  LangWatchQLCatalogShapesService,
  type LangWatchQLViewColumn,
  type LangWatchQLViewDefinition,
} from "../../../services/langwatch-ql-catalog-shapes.service.ts";
import { LangWatchQLSqlTextService } from "../../../services/langwatch-ql-sql-text.service.ts";
import { LWQL_SOURCE_ALIAS } from "../../lwql-catalogue/rules/lwql-source-alias.rules.ts";
import { LangWatchQLTraceIdColumnsService } from "./langwatch-ql-trace-id-columns.service.ts";

const traceIdColumns = LangWatchQLTraceIdColumnsService.create();
const catalogShapes = LangWatchQLCatalogShapesService.create();
const sqlText = LangWatchQLSqlTextService.create();

/** One of the source table's columns, qualified so no projection alias wins. */
function sourceColumn(name: string): string {
  return `${LWQL_SOURCE_ALIAS}.${sqlText.quotedColumn(name)}`;
}

/** Whether the trace `id` names in the row's tenant is a removed one, over the removals table. */
function removalTest({
  view,
  sourceDatabase,
  id,
  operator,
}: {
  view: LangWatchQLViewDefinition;
  sourceDatabase: string;
  id: string;
  operator: "IN" | "NOT IN";
}): string {
  const removals = `${sqlText.assertIdentifier(sourceDatabase, "sourceDatabase")}.${TRACE_REMOVALS_TABLE}`;
  const tenant = sourceColumn(view.tenantColumn ?? TENANT_COLUMN);
  return `(${tenant}, ${id}) ${operator} (${removedTraceKeys({ table: removals })})`;
}

/** A trace-id column, empty where the row names no trace: no removal is keyed by ''. */
function scalarId(name: string): string {
  return `ifNull(${sourceColumn(name)}, '')`;
}

/** The source columns a view body may read: a mapped PostgreSQL table carries the view's own. */
function readableSourceColumns(view: LangWatchQLViewDefinition): readonly string[] {
  return catalogShapes.isPostgresResident(view)
    ? view.columns.map((column) => column.name)
    : catalogShapes.viewSourceColumns(view);
}

/** The source columns a projected column is built from. */
function projectedSources({
  view,
  column,
}: {
  view: LangWatchQLViewDefinition;
  column: LangWatchQLViewColumn;
}): readonly string[] {
  return catalogShapes.isPostgresResident(view) ? [column.name] : column.sourceColumns;
}

export class LangWatchQLRemovedTracesService {
  static create(): LangWatchQLRemovedTracesService {
    return new LangWatchQLRemovedTracesService();
  }

  private constructor() {}

  /** Whether a view reads the removals table: its source names a trace (ADR-217 §4). */
  readsTraceRemovals(view: LangWatchQLViewDefinition): boolean {
    const { scalars, lists } = traceIdColumns.columnsOf(view);
    return scalars.length + lists.length > 0;
  }

  /**
   * The removed-trace anti-join (ADR-217 §4), opening the clause when nothing before it did: a
   * row naming any removed trace is left out. A view that keeps its rows gets none. The invoker's
   * row policy bounds the removals table.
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
    const ids = traceIdColumns.columnsOf(view);
    if (ids.scalars.length + ids.lists.length === 0) return "";
    const readable = readableSourceColumns(view);
    const unread = [...ids.scalars, ...ids.lists].find((name) => !readable.includes(name));
    if (unread !== undefined) {
      throw new Error(
        `LangWatchQL view ${view.name} reads ${view.sourceTable} but not its ${unread}, ` +
          `so it cannot leave archived and deleted traces out`,
      );
    }
    if (ids.keepsRows) return "";
    const predicates = [
      ...ids.scalars.map((name) =>
        removalTest({ view, sourceDatabase, id: scalarId(name), operator: "NOT IN" }),
      ),
      ...ids.lists.map((name) => {
        const removed = removalTest({ view, sourceDatabase, id: "trace_id", operator: "IN" });
        return `NOT arrayExists(trace_id -> ${removed}, ${sourceColumn(name)})`;
      }),
    ];
    return `${opened ? "\n  AND " : "\nWHERE "}${predicates.join("\n  AND ")}`;
  }

  /**
   * A trace-id column of a view that keeps a removed trace's row: empty for a removed trace, or
   * without it in a list, so the row stays and names no removed trace.
   */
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
    const ids = traceIdColumns.columnsOf(view);
    const [source, ...others] = projectedSources({ view, column });
    if (!ids.keepsRows || source === undefined || others.length > 0) return expression;
    if (ids.lists.includes(source)) {
      const kept = removalTest({ view, sourceDatabase, id: "trace_id", operator: "NOT IN" });
      return `arrayFilter(trace_id -> ${kept}, ${expression})`;
    }
    if (!ids.scalars.includes(source)) return expression;
    const removed = removalTest({ view, sourceDatabase, id: scalarId(source), operator: "IN" });
    return `if(${removed}, '', ${expression})`;
  }
}
