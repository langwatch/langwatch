/**
 * What provisioning LangWatchQL views involves beyond the view statements:
 * grants, row policies, and run order.
 * @see ./langwatch-ql-view-statements.service.ts — the views
 * @see ./langwatch-ql-access-model.service.ts — the access model applied over them
 */

import { TRACE_REMOVALS_TABLE } from "@langwatch/clickhouse-markers";

import { flooredViewName } from "../../../rules/lwql-dedup-floor.rules.ts";
import { traceIdsViewName } from "../../../rules/lwql-dedup-trace-ids.rules.ts";
import { windowedViewName } from "../../../rules/lwql-dedup-window.rules.ts";
import { unjoinedViewName } from "../../../rules/lwql-unused-join.rules.ts";
import { LWQL_VIEW_CATALOG, TENANT_COLUMN } from "../../../rules/lwql-view-catalog.rules.ts";
import type { LangWatchQLDedupStrategy } from "../../../rules/lwql-view-dedup-shape.rules.ts";
import type {
  LangWatchQLNames,
  LangWatchQLTable,
} from "../../../services/langwatch-ql-access-model.service.ts";
import {
  LangWatchQLCatalogShapesService,
  type LangWatchQLViewDefinition,
} from "../../../services/langwatch-ql-catalog-shapes.service.ts";
import { LangWatchQLRemovedTracesService } from "./langwatch-ql-removed-traces.service.ts";
import {
  LangWatchQLViewStatementsService,
  NO_FILLED_TABLES,
} from "./langwatch-ql-view-statements.service.ts";
import { LangWatchQLViewTwinStatementsService } from "./langwatch-ql-view-twin-statements.service.ts";

const catalogShapes = LangWatchQLCatalogShapesService.create();
const removedTraces = LangWatchQLRemovedTracesService.create();
const viewStatements = LangWatchQLViewStatementsService.create();
const twinStatements = LangWatchQLViewTwinStatementsService.create();

/** The grants, row-policy sources and ordered setup list the views need. */
export class LangWatchQLViewProvisioningService {
  static create(): LangWatchQLViewProvisioningService {
    return new LangWatchQLViewProvisioningService();
  }

  private constructor() {}

  /**
   * The source tables the catalog reads, each with its tenant column, ready for a row policy.
   * Deduplicated by qualified name: two views over one table in one database share its policy,
   * and creating the same policy twice is not idempotent in a way worth relying on.
   */
  sourceTables({
    names,
    sourceDatabase,
    views = LWQL_VIEW_CATALOG,
  }: {
    names: LangWatchQLNames;
    sourceDatabase: string;
    views?: readonly LangWatchQLViewDefinition[];
  }): LangWatchQLTable[] {
    const byTable = new Map<string, LangWatchQLTable>();
    for (const view of views) {
      // A PostgreSQL-engine table lives in the LangWatchQL database, beside the
      // view over it, rather than in the application's.
      const database = catalogShapes.isPostgresResident(view) ? names.database : sourceDatabase;
      // Keyed on the qualified name, not the bare table. Two catalog entries can share a
      // `sourceTable` while resolving to different databases — one PostgreSQL-resident, one a
      // fact table — and keying on the bare name collapses them to a single entry. The one that
      // loses gets no row policy, and the row policy is the tenant boundary, so the physical
      // table becomes readable across tenants by the restricted identity.
      byTable.set(`${database}.${view.sourceTable}`, {
        table: view.sourceTable,
        // Almost every source names the owning project `TenantId` — the fact
        // tables because that is their column, the PostgreSQL-engine tables
        // because the approved view renamed the application's `projectId` to
        // match. A source that spells it differently declares the real column,
        // and the row policy must filter that one or it reads zero rows.
        tenantColumn: view.tenantColumn ?? TENANT_COLUMN,
        database,
      });
      // A joined view reads a second fact table, which must be policed too or
      // the join reaches the joined side unscoped. It is a ClickHouse fact table
      // in the source database, a join being refused for PostgreSQL residents.
      if (view.join) {
        byTable.set(`${database}.${view.join.table}`, {
          table: view.join.table,
          tenantColumn: view.join.tenantColumn ?? TENANT_COLUMN,
          database,
        });
      }
      // Policed before it is marked filled, so the switch to it needs no new policy.
      const filled = view.join?.filled;
      if (filled) {
        byTable.set(`${database}.${filled.table}`, {
          table: filled.table,
          tenantColumn: TENANT_COLUMN,
          database,
        });
      }
    }
    // The removals table every trace-bearing view reads to leave removed traces out (ADR-217 §4).
    if (views.some((view) => removedTraces.readsTraceRemovals(view))) {
      byTable.set(`${sourceDatabase}.${TRACE_REMOVALS_TABLE}`, {
        table: TRACE_REMOVALS_TABLE,
        tenantColumn: TENANT_COLUMN,
        database: sourceDatabase,
      });
    }

    return [...byTable.values()];
  }

  /**
   * Every statement that provisions the LangWatchQL views, in dependency order.
   */
  setupStatements({
    names,
    sourceDatabase,
    views = LWQL_VIEW_CATALOG,
    dedup,
    traceRemovalsGranted = true,
    filledTables = NO_FILLED_TABLES,
  }: {
    names: LangWatchQLNames;
    sourceDatabase: string;
    views?: readonly LangWatchQLViewDefinition[];
    dedup: LangWatchQLDedupStrategy;
    /** False keeps the bodies that read no removals until the reader holds its grant. */
    traceRemovalsGranted?: boolean;
    /** The filled copies marked on the target, read in their joined tables' place. */
    filledTables?: ReadonlySet<string>;
  }): string[] {
    // Grants and row policies are the access model's (ADR-159), emitted from its definition.
    const input = { names, sourceDatabase, dedup, traceRemovalsGranted, filledTables };
    return views.flatMap((view) => [
      viewStatements.viewStatement({ ...input, view }),
      ...twinStatements.flooredViewStatements({ ...input, view }),
      ...twinStatements.traceIdsViewStatements({ ...input, view }),
      ...twinStatements.unjoinedViewStatements({ ...input, view }),
      ...twinStatements.windowedViewStatements({ ...input, view }),
    ]);
  }

  /** The views, twins included, whose body reads the removals once the reader holds its grant. */
  removalReadingViewNames({
    names,
    sourceDatabase,
    views = LWQL_VIEW_CATALOG,
    dedup,
  }: {
    names: LangWatchQLNames;
    sourceDatabase: string;
    views?: readonly LangWatchQLViewDefinition[];
    dedup: LangWatchQLDedupStrategy;
  }): string[] {
    return viewsNaming({
      input: { names, sourceDatabase, dedup },
      views,
      relation: TRACE_REMOVALS_TABLE,
    });
  }

  /** The views, twins included, whose body reads the filled copy `table` once it is marked. */
  filledReadingViewNames({
    names,
    sourceDatabase,
    views = LWQL_VIEW_CATALOG,
    dedup,
    table,
  }: {
    names: LangWatchQLNames;
    sourceDatabase: string;
    views?: readonly LangWatchQLViewDefinition[];
    dedup: LangWatchQLDedupStrategy;
    table: string;
  }): string[] {
    const filledTables = new Set([table]);
    return viewsNaming({
      input: { names, sourceDatabase, dedup, filledTables },
      views,
      relation: table,
    });
  }
}

/** The views and twins whose statement, rendered from `input`, names `relation`. */
function viewsNaming({
  input,
  views,
  relation,
}: {
  input: {
    names: LangWatchQLNames;
    sourceDatabase: string;
    dedup: LangWatchQLDedupStrategy;
    filledTables?: ReadonlySet<string>;
  };
  views: readonly LangWatchQLViewDefinition[];
  relation: string;
}): string[] {
  const named = (name: string, statements: readonly string[]) =>
    statements.some((statement) => statement.includes(relation)) ? [name] : [];
  return views.flatMap((view) => [
    ...named(view.name, [viewStatements.viewStatement({ ...input, view })]),
    ...named(flooredViewName(view.name), twinStatements.flooredViewStatements({ ...input, view })),
    ...named(
      traceIdsViewName(view.name),
      twinStatements.traceIdsViewStatements({ ...input, view }),
    ),
    ...named(
      unjoinedViewName(view.name),
      twinStatements.unjoinedViewStatements({ ...input, view }),
    ),
    ...named(
      windowedViewName(view.name),
      twinStatements.windowedViewStatements({ ...input, view }),
    ),
  ]);
}
