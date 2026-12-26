/**
 * Which app-owned ClickHouse relations have drifted from the catalog (ADR-159).
 * @see specs/lwql/api.feature
 */
import { baseViewName, flooredViewName } from "../../../rules/lwql-dedup-floor.rules.ts";
import {
  traceIdsBaseViewName,
  traceIdsViewName,
} from "../../../rules/lwql-dedup-trace-ids.rules.ts";
import { windowedBaseViewName, windowedViewName } from "../../../rules/lwql-dedup-window.rules.ts";
import { deriveUnjoinedView, unjoinedViewName } from "../../../rules/lwql-unused-join.rules.ts";
import { LWQL_VIEW_CATALOG, pickLwqlViewByName } from "../../../rules/lwql-view-catalog.rules.ts";
import {
  LangWatchQLCatalogShapesService,
  type LangWatchQLViewDefinition,
} from "../../../services/langwatch-ql-catalog-shapes.service.ts";

const catalogShapes = LangWatchQLCatalogShapesService.create();

/** The view a floored or trace-ids twin is cut from, whose columns it carries; else `name`. */
const twinBase = (name: string) => baseViewName(traceIdsBaseViewName(windowedBaseViewName(name)));

/** The definition `name` is judged by: an unjoined twin's own, which lacks the joined columns. */
const pickRelationDefinition = (name: string): LangWatchQLViewDefinition | undefined =>
  LWQL_VIEW_CATALOG.flatMap((view) => deriveUnjoinedView(view) ?? []).find(
    (view) => view.name === name,
  ) ?? pickLwqlViewByName(twinBase(name));

/** What the probe found in ClickHouse for the relations it looked at. */
export type LwqlRelationsFound = Readonly<{
  relations: readonly string[];
  /** Each present relation's `system.tables` comment. */
  comments: Readonly<Record<string, string>>;
  /** Each present relation's column names. */
  columns: Readonly<Record<string, readonly string[]>>;
}>;

export class LangWatchQLClickHouseDriftService {
  static create(): LangWatchQLClickHouseDriftService {
    return new LangWatchQLClickHouseDriftService();
  }

  /** The relations absent, stamped with other credentials, or lacking a catalog column. */
  relationsToRebuild({
    relations,
    found,
    engineTables,
    currentComment,
  }: {
    relations: readonly string[];
    found: LwqlRelationsFound;
    engineTables: readonly string[];
    currentComment: string;
  }): string[] {
    const isStale = (name: string) =>
      engineTables.includes(name) && found.comments[name] !== currentComment;
    // Only a missing column is drift, never an extra one (specs/lwql/api.feature, rolling deploys).
    // A floored twin carries its view's columns (analytics ADR-005); system.columns lists none for
    // a parameterised view, so it is judged by its view's, and drifts with it.
    const lacksColumns = (name: string) => {
      const view = pickRelationDefinition(name);
      const held = found.columns[name] ?? found.columns[twinBase(name)];
      return !!view && !!held && view.columns.some((column) => !held.includes(column.name));
    };
    // A PostgreSQL-backed view reads its engine table's columns, so that table is rebuilt too.
    const widened = new Set(
      catalogShapes
        .postgresViews(LWQL_VIEW_CATALOG)
        .filter((view) => lacksColumns(view.name))
        .map((view) => view.sourceTable),
    );
    return relations.filter(
      (name) =>
        !found.relations.includes(name) || isStale(name) || lacksColumns(name) || widened.has(name),
    );
  }

  /** The drifted engine tables, and the views to rebuild: drifted, or over a replaced table. */
  driftedViews({
    only,
    catalog = LWQL_VIEW_CATALOG,
  }: {
    only: readonly string[];
    /** The views this server may hold; a pushed server holds none over an engine table. */
    catalog?: readonly LangWatchQLViewDefinition[];
  }): {
    engineTables: ReturnType<typeof catalogShapes.postgresViews>;
    views: readonly LangWatchQLViewDefinition[];
  } {
    const drifted = new Set(only);
    const engineTables = catalogShapes
      .postgresViews(catalog)
      .filter((view) => drifted.has(view.sourceTable));
    const replaced = new Set(engineTables.map((view) => view.sourceTable));
    const views = catalog.filter(
      (view) =>
        drifted.has(view.name) ||
        drifted.has(flooredViewName(view.name)) ||
        drifted.has(traceIdsViewName(view.name)) ||
        drifted.has(unjoinedViewName(view.name)) ||
        drifted.has(windowedViewName(view.name)) ||
        (catalogShapes.isPostgresResident(view) && replaced.has(view.sourceTable)),
    );
    return { engineTables, views };
  }
}
