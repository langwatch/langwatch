/**
 * Which columns of each LangWatchQL view's source name a trace, so the view can leave out or
 * stop naming the traces a person archived or deleted (ADR-217 §4).
 * @see specs/lwql/removed-traces.feature
 */
import { LOG_RECORD_TRACE_ID_COLUMNS } from "@langwatch/clickhouse-markers";

import { LWQL_COLUMNS_MANIFEST } from "../../../rules/lwql-columns-manifest.rules.ts";
import { LWQL_TRACE_ID_COLUMN } from "../../../rules/lwql-dedup-trace-ids.rules.ts";
import {
  LangWatchQLCatalogShapesService,
  type LangWatchQLViewDefinition,
} from "../../../services/langwatch-ql-catalog-shapes.service.ts";

const catalogShapes = LangWatchQLCatalogShapesService.create();

type LwqlTraceIdColumns = Readonly<{
  /** Source columns holding one trace id each, or an empty one. */
  scalars: readonly string[];
  /** Source columns holding a list of trace ids. */
  lists: readonly string[];
  /** True where a removed trace's row stays, its ids blanked; false where the row is left out. */
  keepsRows: boolean;
}>;

/**
 * Views whose source names a trace by another column than `TraceId`, or that keep a removed
 * trace's row: spend stays in every total, and a coding session spans more than one trace.
 */
const DECLARED: Readonly<Record<string, Partial<LwqlTraceIdColumns>>> = {
  logs: { scalars: LOG_RECORD_TRACE_ID_COLUMNS },
  simulations: { lists: ["TraceIds"] },
  objects: { scalars: ["owner_id"] },
  share_links: { scalars: ["ResourceId"] },
  coding_sessions: { lists: ["TraceIds"], keepsRows: true },
  costs: { scalars: ["ReferenceId"], keepsRows: true },
  gateway_realtime_sessions: { scalars: [LWQL_TRACE_ID_COLUMN], keepsRows: true },
  gateway_request_spend: { scalars: [LWQL_TRACE_ID_COLUMN], keepsRows: true },
  governance_hourly_kpis: { scalars: [LWQL_TRACE_ID_COLUMN], keepsRows: true },
  simulation_metric_rollups: { scalars: [LWQL_TRACE_ID_COLUMN], keepsRows: true },
};

/** The columns a view's source table offers: a mapped PostgreSQL table carries the view's own. */
function sourceTableColumns(view: LangWatchQLViewDefinition): readonly string[] {
  if (catalogShapes.isPostgresResident(view)) return view.columns.map((column) => column.name);
  const table = LWQL_COLUMNS_MANIFEST.tables.find((entry) => entry.name === view.sourceTable);
  return table?.columns.map((column) => column.name) ?? [];
}

export class LangWatchQLTraceIdColumnsService {
  static create(): LangWatchQLTraceIdColumnsService {
    return new LangWatchQLTraceIdColumnsService();
  }

  private constructor() {}

  /** A view's trace-id columns: `TraceId` unless declared, none where its source has none. */
  columnsOf(view: LangWatchQLViewDefinition): LwqlTraceIdColumns {
    const declared = DECLARED[view.name];
    if (declared) return { scalars: [], lists: [], keepsRows: false, ...declared };
    const scalars = sourceTableColumns(view).filter((name) => name === LWQL_TRACE_ID_COLUMN);
    return { scalars, lists: [], keepsRows: false };
  }
}
