/**
 * How a view's source keeps one version per logical row: the strategy it is rendered with, the
 * `WHERE` clause of the in-tuple form, the FROM relation of the engine-level forms and the
 * grouping of the settled form (analytics ADR-005, ADR-006, ADR-007).
 */
import { LWQL_TRACE_ID_COLUMN } from "../../../rules/lwql-dedup-trace-ids.rules.ts";
import {
  hasWindowedTwin,
  type LangWatchQLTwinWindow,
} from "../../../rules/lwql-dedup-window.rules.ts";
import { TENANT_COLUMN } from "../../../rules/lwql-view-catalog.rules.ts";
import type { LangWatchQLDedupStrategy } from "../../../rules/lwql-view-dedup-shape.rules.ts";
import {
  LangWatchQLCatalogShapesService,
  type LangWatchQLViewDefinition,
} from "../../../services/langwatch-ql-catalog-shapes.service.ts";
import { LangWatchQLSqlTextService } from "../../../services/langwatch-ql-sql-text.service.ts";
import { LWQL_SOURCE_ALIAS } from "../../lwql-catalogue/rules/lwql-source-alias.rules.ts";

const catalogShapes = LangWatchQLCatalogShapesService.create();
const sqlText = LangWatchQLSqlTextService.create();

/** The alias of a floored twin's hashed grain inside its dedup subquery. */
const FLOOR_GRAIN_KEY = "lwql_grain";

/** One of the source table's columns, qualified so no projection alias wins. */
function sourceColumn(name: string): string {
  return `${LWQL_SOURCE_ALIAS}.${sqlText.quotedColumn(name)}`;
}

/** The dedup half of a view's statement; the view statements service renders the rest. */
export class LangWatchQLViewDedupService {
  static create(): LangWatchQLViewDedupService {
    return new LangWatchQLViewDedupService();
  }

  private constructor() {}

  /**
   * The strategy one view is rendered with: its own where it pins one, and the caller's default
   * otherwise. The entry wins because the reason an entry pins a strategy is a property of its
   * source table that no default can be right about; see `SHIPPED_LWQL_DEDUP`.
   */
  strategyFor({
    view,
    dedup,
  }: {
    view: LangWatchQLViewDefinition;
    dedup: LangWatchQLDedupStrategy;
  }): LangWatchQLDedupStrategy {
    return view.dedup.strategy ?? dedup;
  }

  /**
   * The `WHERE` clause that keeps one version per logical row.
   */
  predicate({
    view,
    relation,
    floor,
  }: {
    view: LangWatchQLViewDefinition;
    relation: string;
    /** The floored twin's lower bound on the floor column; absent, every version is read. */
    floor?: string;
  }): string {
    const { versionColumn } = view.dedup;
    if (!versionColumn) {
      // Refuse at provisioning time rather than emit a view that collapses
      // nothing: this strategy exists to keep one version per key, and a source
      // with no version column has no survivor to pick. Reachable only if a
      // dataset is given this strategy without declaring the column: the
      // PostgreSQL-resident ones take the tenant-predicate branch instead.
      throw new Error(
        view.dedup.aggregating
          ? `LangWatchQL view ${view.name} reads an aggregating source, whose rows for one key are summed ` +
              `rather than superseded, so there is no version for this strategy to pick`
          : `LangWatchQL view ${view.name} deduplicates on a version column it does not declare`,
      );
    }

    // Grain is exposed names; the subquery runs against the source table, so map
    // each to the physical column its view column reads (an alias renames it).
    const grain = catalogShapes
      .grainColumns(view)
      .map((column) => catalogShapes.physicalColumn(view, column));
    const outerKeys = grain.map((column) => sourceColumn(column));
    const innerKeys = grain.map((column) => sqlText.quotedColumn(column));
    const version = sqlText.quotedColumn(versionColumn);

    // A keyed floor cuts only the GROUP BY to the keys with a version from the bound; the outer
    // match on (keys, latest version) then drops every other key (analytics ADR-006, 2026-12-11).
    if (floor !== undefined && view.dedup.floorKind === "keyed") {
      const keyColumns = this.tenantQualifiedGrain({ view, grain: innerKeys });
      const keyed = this.keyedFloorCondition({ view, relation, keyColumns, floor });
      return (
        `WHERE (${[...outerKeys, sourceColumn(versionColumn)].join(", ")}) IN (\n` +
        `    SELECT ${innerKeys.join(", ")}, max(${version})\n` +
        `    FROM ${relation}\n` +
        `    WHERE ${keyed}\n` +
        `    GROUP BY ${innerKeys.join(", ")}\n` +
        `  )`
      );
    }

    // The floor column never falls between versions, so every row at or after the bound has its
    // latest version there too (analytics ADR-005).
    const innerFloor = this.floorCondition({ view, floor });
    const outerFloor = this.floorCondition({ view, floor, column: sourceColumn });
    if (innerFloor === undefined || outerFloor === undefined) {
      return (
        `WHERE (${[...outerKeys, sourceColumn(versionColumn)].join(", ")}) IN (\n` +
        `    SELECT ${innerKeys.join(", ")}, max(${version})\n` +
        `    FROM ${relation}\n` +
        `    GROUP BY ${innerKeys.join(", ")}\n` +
        `  )`
      );
    }
    // The twin keeps only its window's versions, keyed by a 128-bit hash of the grain so the set
    // holds 16 bytes a row (analytics ADR-005).
    return (
      `WHERE (sipHash128(${outerKeys.join(", ")}), ${sourceColumn(versionColumn)}) IN (\n` +
      `    SELECT sipHash128(${innerKeys.join(", ")}) AS ${FLOOR_GRAIN_KEY}, max(${version})\n` +
      `    FROM ${relation}\n` +
      `    WHERE ${innerFloor}\n` +
      `    GROUP BY ${FLOOR_GRAIN_KEY}\n` +
      `  )\n` +
      `  AND ${outerFloor}`
    );
  }

  /**
   * A floored twin's bound on the view's floor column, or undefined when the view reads every
   * version. `column` renders the physical column: bare inside a subquery, qualified outside it.
   */
  private floorCondition({
    view,
    floor,
    column = (name) => sqlText.quotedColumn(name),
  }: {
    view: LangWatchQLViewDefinition;
    floor?: string;
    column?: (name: string) => string;
  }): string | undefined {
    const { floorColumn, floorKind } = view.dedup;
    if (floor === undefined || floorColumn === undefined) return undefined;
    if (floorKind === "keyed") {
      throw new Error(
        `LangWatchQL view ${view.name} declares a keyed floor, which only latest-in-order and ` +
          `in-tuple render`,
      );
    }
    return `${column(catalogShapes.physicalColumn(view, floorColumn))} >= ${floor}`;
  }

  /**
   * A FINAL or rollup twin's bound, as a PREWHERE before the merge or GROUP BY. Exact while the
   * floor never falls between versions: for spans its floor is the version, for a rollup the
   * month its newest state is in (analytics ADR-005, amendment 2026-12-14).
   */
  finalFloorClause({
    view,
    strategy,
    engineDedup,
    floor,
  }: {
    view: LangWatchQLViewDefinition;
    strategy: LangWatchQLDedupStrategy;
    engineDedup: boolean;
    /** The floored twin's lower bound; absent, every version is merged. */
    floor?: string;
  }): string {
    // A PREWHERE beside a join is not the same filter on every join kind; no such view floors.
    if (view.join) return "";
    const isMerged = strategy === "final" && engineDedup;
    const isRollup = view.dedup.aggregating === true && strategy !== "settled" && !view.postgres;
    if (!isMerged && !isRollup) return "";
    const condition = this.floorCondition({ view, floor, column: sourceColumn });
    return condition === undefined ? "" : `\nPREWHERE ${condition}`;
  }

  /**
   * The in-tuple grain a keyed floor hashes, the tenant first when the source key holds it: a
   * derived view's grain leaves the tenant out, as the row policy scopes it, but the hash needs it.
   */
  private tenantQualifiedGrain({
    view,
    grain,
  }: {
    view: LangWatchQLViewDefinition;
    /** The grain columns, quoted. */
    grain: readonly string[];
  }): string[] {
    const tenant = view.tenantColumn ?? TENANT_COLUMN;
    const sourceKey = view.dedup.keyColumns.map((key) => catalogShapes.physicalColumn(view, key));
    const lead = sourceKey.includes(tenant) ? [sqlText.quotedColumn(tenant)] : [];
    return [...new Set([...lead, ...grain])];
  }

  /**
   * A keyed floored twin's condition (analytics ADR-006, amendment 2026-12-11): every version of
   * each dedup key with any version from the bound, by ADR-005's 16-byte hash. The tenant
   * leads the hash, so one tenant's key never admits another's; a view without it is refused.
   */
  private keyedFloorCondition({
    view,
    relation,
    keyColumns,
    floor,
  }: {
    view: LangWatchQLViewDefinition;
    relation: string;
    /** The dedup keys (`LIMIT 1 BY` or in-tuple grain), quoted. */
    keyColumns: readonly string[];
    floor: string;
  }): string {
    const { floorColumn } = view.dedup;
    const tenant = sqlText.quotedColumn(view.tenantColumn ?? TENANT_COLUMN);
    if (floorColumn === undefined || !keyColumns.includes(tenant)) {
      throw new Error(
        `LangWatchQL view ${view.name} cannot take a keyed floor: it needs a floor column and its ` +
          `tenant column among its dedup keys, or one tenant's key set would admit another's rows`,
      );
    }
    const key = `sipHash128(${[tenant, ...keyColumns.filter((column) => column !== tenant)].join(", ")})`;
    const time = sqlText.quotedColumn(catalogShapes.physicalColumn(view, floorColumn));
    return `${key} IN (SELECT ${key} FROM ${relation} WHERE ${time} >= ${floor})`;
  }

  /**
   * A trace-ids twin's cut. By the trace when it is a `LIMIT 1 BY` key; else (`traceIdsCut`) by
   * the keys with any version on the traces, so every version of a kept key stays.
   */
  private traceIdsCondition({
    view,
    relation,
    keyColumns,
    traceIds,
  }: {
    view: LangWatchQLViewDefinition;
    relation: string;
    /** The dedup keys (`LIMIT 1 BY`), quoted. */
    keyColumns: readonly string[];
    traceIds: string;
  }): string {
    const trace = sqlText.quotedColumn(catalogShapes.physicalColumn(view, LWQL_TRACE_ID_COLUMN));
    if (keyColumns.includes(trace)) return `${trace} IN (${traceIds})`;
    const keys = `(${keyColumns.join(", ")})`;
    return `${keys} IN (SELECT ${keyColumns.join(", ")} FROM ${relation} WHERE ${trace} IN (${traceIds}))`;
  }

  /**
   * A windowed twin's cut: every version of each trace with any version between its dates, by
   * the whole dedup key, so one tenant's trace never admits another's (analytics ADR-006,
   * amendment 2026-12-23).
   */
  private windowCondition({
    view,
    relation,
    keyColumns,
    window,
  }: {
    view: LangWatchQLViewDefinition;
    relation: string;
    /** The dedup keys (`LIMIT 1 BY`), quoted. */
    keyColumns: readonly string[];
    window: LangWatchQLTwinWindow;
  }): string {
    const { floorColumn } = view.dedup;
    if (floorColumn === undefined || !hasWindowedTwin(view)) {
      throw new Error(`LangWatchQL view ${view.name} has no windowed twin`);
    }
    const time = sqlText.quotedColumn(catalogShapes.physicalColumn(view, floorColumn));
    const keys = keyColumns.join(", ");
    return (
      `(${keys}) IN (SELECT ${keys} FROM ${relation} ` +
      `WHERE ${time} >= ${window.from} AND ${time} <= ${window.to})`
    );
  }

  /**
   * The `latest-in-order` relation (analytics ADR-006): sort-key order, newest version first, one
   * row per sort key and stable column via `LIMIT 1 BY` over the read-in-order merge. A floored
   * twin reads only versions from its bound: the caller's `WHERE` can't reach through `LIMIT 1 BY`.
   */
  private latestInOrderRelation({
    view,
    relation,
    floor,
    traceIds,
    window,
  }: {
    view: LangWatchQLViewDefinition;
    relation: string;
    /** The floored twin's lower bound on the floor column; absent, every version is read. */
    floor?: string;
    /** The trace-ids twin's traces; absent, every trace is read. */
    traceIds?: string;
    /** The windowed twin's dates; absent, every trace is read. */
    window?: LangWatchQLTwinWindow;
  }): string {
    const { versionColumn, tieBreakColumns = [], stableColumns = [] } = view.dedup;
    if (!versionColumn || view.dedup.aggregating || view.join) {
      throw new Error(
        `LangWatchQL view ${view.name} cannot use latest-in-order: it needs a version column, ` +
          `a source whose versions supersede each other, and no join`,
      );
    }
    const keyColumns = [
      ...new Set([
        ...view.dedup.keyColumns.map((key) => catalogShapes.physicalColumn(view, key)),
        ...stableColumns,
      ]),
    ].map((column) => sqlText.quotedColumn(column));
    const columns = [
      ...new Set([
        ...keyColumns,
        ...catalogShapes.viewSourceColumns(view).map((column) => sqlText.quotedColumn(column)),
      ]),
    ];
    const newest = [versionColumn, ...tieBreakColumns].map((name) => sqlText.quotedColumn(name));
    const newestFirst = newest.map((column) => `${column} DESC`);
    // A keyed twin's kept keys hold their whole history, too many parts to merge in order.
    if (floor !== undefined && view.dedup.floorKind === "keyed" && traceIds === undefined) {
      const keyed = this.keyedFloorCondition({ view, relation, keyColumns, floor });
      return this.newestOfKeyedRelation({ relation, columns, keyColumns, newest, keyed });
    }
    const traceCondition =
      traceIds === undefined
        ? undefined
        : this.traceIdsCondition({ view, relation, keyColumns, traceIds });
    const windowCondition =
      window === undefined
        ? undefined
        : this.windowCondition({ view, relation, keyColumns, window });
    const floorCondition = this.floorCondition({ view, floor });
    const conditions = [floorCondition, traceCondition, windowCondition].filter(
      (condition) => condition !== undefined,
    );
    const where = conditions.length === 0 ? "" : `  WHERE ${conditions.join(" AND ")}\n`;
    return (
      `(\n  SELECT ${columns.join(", ")}\n` +
      `  FROM ${relation}\n` +
      where +
      `  ORDER BY ${[...keyColumns, ...newestFirst].join(", ")}\n` +
      `  LIMIT 1 BY ${keyColumns.join(", ")}\n` +
      `) AS ${LWQL_SOURCE_ALIAS}`
    );
  }

  /**
   * A keyed twin by set, unsorted (readonly = 1 refuses SETTINGS): each kept key's newest version
   * and tie-break, then its rows at them, one whole row per key. The tuple leads with the keys,
   * the sort key, so the set prunes granules; memory follows the kept keys, not parts.
   */
  private newestOfKeyedRelation({
    relation,
    columns,
    keyColumns,
    newest,
    keyed,
  }: {
    relation: string;
    columns: readonly string[];
    /** The `LIMIT 1 BY` keys, quoted, in sort-key order. */
    keyColumns: readonly string[];
    /** The version, then each tie-break column, quoted. */
    newest: readonly string[];
    keyed: string;
  }): string {
    const [version = "", ...ties] = newest;
    const order = `(${newest.join(", ")})`;
    const picked = [`max(${version})`, ...ties.map((tie) => `argMax(${tie}, ${order})`)];
    return (
      `(\n  SELECT ${columns.join(", ")}\n` +
      `  FROM ${relation}\n` +
      `  WHERE (${[...keyColumns, ...newest].join(", ")}) IN (\n` +
      `    SELECT ${[...keyColumns, ...picked].join(", ")}\n` +
      `    FROM ${relation}\n` +
      `    WHERE ${keyed}\n` +
      `    GROUP BY ${keyColumns.join(", ")}\n` +
      `  )\n` +
      `  LIMIT 1 BY ${keyColumns.join(", ")}\n` +
      `) AS ${LWQL_SOURCE_ALIAS}`
    );
  }

  /**
   * The `settled` relation (analytics ADR-007): the source columns the view reads, sign included,
   * from the floor on when the view is a floored twin. A retraction copies its row, so a version
   * and its retraction always fall on the same side of the floor.
   */
  settledRelation({
    view,
    relation,
    floor,
  }: {
    view: LangWatchQLViewDefinition;
    relation: string;
    /** The floored twin's lower bound on the floor column; absent, every row is read. */
    floor?: string;
  }): string {
    const signColumn = this.settledSign(view);
    const columns = this.settledColumns(view).map((column) => sqlText.quotedColumn(column));
    const floorCondition = this.floorCondition({ view, floor });
    const where = floorCondition === undefined ? "" : `\n  WHERE ${floorCondition}`;
    return (
      `(\n  SELECT ${[...columns, sqlText.quotedColumn(signColumn)].join(", ")}\n` +
      `  FROM ${relation}${where}\n` +
      `) AS ${LWQL_SOURCE_ALIAS}`
    );
  }

  /**
   * A row-shaped settled view's `GROUP BY`: every column it reads but the sign, version included,
   * so each version is one group and a filter on any column reaches below the aggregation.
   */
  settledGroupKeys(view: LangWatchQLViewDefinition): string[] {
    return this.settledColumns(view).map((column) => sourceColumn(column));
  }

  /**
   * A settled view's `HAVING`: a group is live while its signs sum above zero, so an orphan
   * retraction never shows as a negative count (analytics ADR-007).
   */
  settledHaving(view: LangWatchQLViewDefinition): string {
    return `sum(${sourceColumn(this.settledSign(view))}) > 0`;
  }

  /** The sign column, refused where a settled view lacks what the form reads. */
  private settledSign(view: LangWatchQLViewDefinition): string {
    const { signColumn, versionColumn, aggregating } = view.dedup;
    if (!signColumn || (!versionColumn && !aggregating) || view.join) {
      throw new Error(
        `LangWatchQL view ${view.name} cannot use settled: it needs a sign column, a version ` +
          `column unless it aggregates, and no join`,
      );
    }
    return signColumn;
  }

  /** Every source column a settled view reads but the sign: key, version, then the rest. */
  private settledColumns(view: LangWatchQLViewDefinition): string[] {
    const { keyColumns, versionColumn, signColumn } = view.dedup;
    return [
      ...new Set([
        ...keyColumns.map((key) => catalogShapes.physicalColumn(view, key)),
        ...(versionColumn ? [versionColumn] : []),
        ...catalogShapes.viewSourceColumns(view),
      ]),
    ].filter((column) => column !== signColumn);
  }

  /** The view's FROM relation: its table read with the strategy's engine-level dedup, if any. */
  relation({
    view,
    relation,
    strategy,
    engineDedup,
    floor,
    traceIds,
    window,
  }: {
    view: LangWatchQLViewDefinition;
    relation: string;
    strategy: LangWatchQLDedupStrategy;
    engineDedup: boolean;
    /** The floored twin's lower bound, read by the strategies that take one. */
    floor?: string;
    /** The trace-ids twin's traces, read by `latest-in-order` alone. */
    traceIds?: string;
    /** The windowed twin's dates, read by `latest-in-order` alone. */
    window?: LangWatchQLTwinWindow;
  }): string {
    const aliased = `${relation} AS ${LWQL_SOURCE_ALIAS}`;
    const isCut = traceIds !== undefined || window !== undefined;
    if (isCut && (!engineDedup || strategy !== "latest-in-order")) {
      throw new Error(
        `LangWatchQL view ${view.name} has no trace-ids or windowed twin: it is not latest-in-order`,
      );
    }
    if (!engineDedup) return aliased;
    if (strategy === "final") return `${aliased} FINAL`;
    if (strategy === "latest-in-order") {
      return this.latestInOrderRelation({
        view,
        relation,
        ...(floor === undefined ? {} : { floor }),
        ...(traceIds === undefined ? {} : { traceIds }),
        ...(window === undefined ? {} : { window }),
      });
    }
    return aliased;
  }
}
