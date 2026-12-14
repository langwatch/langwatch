/**
 * How a LangWatchQL view keeps one row per logical record: the strategy and what it reads.
 * @see ../features/provisioning/services/langwatch-ql-view-dedup.service.ts: how each renders
 */

/** How a view collapses its source's rows to one per logical record. */
export type LangWatchQLDedupStrategy =
  | "in-tuple"
  | "final"
  | "latest-in-order"
  | "settled"
  | "none";

/** The strategy a view renders with when its catalog entry pins none (`SHIPPED_LWQL_DEDUP`). */
export const LWQL_DEFAULT_DEDUP_STRATEGY: LangWatchQLDedupStrategy = "final";

/** The strategies whose view gets a floored twin when its dedup declares a floor column. */
export const FLOORED_DEDUP_STRATEGIES: ReadonlySet<LangWatchQLDedupStrategy> = new Set([
  "in-tuple",
  "latest-in-order",
  "settled",
]);

/** What identifies one row of a view, and how the source's versions collapse to it. */
export interface LangWatchQLViewDedup {
  /**
   * The source table's `ORDER BY`: the key its engine collapses on.
   */
  readonly keyColumns: readonly string[];
  /**
   * The strategy this dataset needs, when the shipped default is wrong for it.
   */
  readonly strategy?: LangWatchQLDedupStrategy;
  /**
   * The engine's version column: `argMax`/`max` over this picks the survivor.
   */
  readonly versionColumn?: string;
  /**
   * Under `latest-in-order`: columns compared after the version when two versions tie, so a
   * replay's row (a newer `Version`) wins where `FINAL` would keep the last insert (ADR-006).
   */
  readonly tieBreakColumns?: readonly string[];
  /**
   * Under `latest-in-order`: source columns no version of a row changes, kept beside the sort key
   * in the subquery's order and `LIMIT 1 BY`. A caller's range on them does not prune through
   * `LIMIT 1 BY`; only a floored twin's bound, read inside the subquery, does (ADR-006).
   */
  readonly stableColumns?: readonly string[];
  /**
   * Set when the source is an `AggregatingMergeTree`, whose rows for one key are
   * *summed together* rather than one superseding the others.
   */
  readonly aggregating?: boolean;
  /**
   * Under `settled`: the source's sign column (+1 a row, -1 its retraction). The view keeps the
   * rows whose signs sum above zero and never exposes it (analytics ADR-007).
   */
  readonly signColumn?: string;
  /**
   * A column that never falls from one version of a row to the next, so a bounded read may dedup
   * (in-tuple, latest-in-order) or join (a `select`) from that bound alone; under `settled`, any
   * column a retraction copies unchanged (analytics ADR-005 and its 2026-12-11 amendment, 006-007).
   */
  readonly floorColumn?: string;
  /**
   * How a floored twin reads its bound. `stable` (the default) keeps the versions from it, exact
   * only for the column above. `keyed`, for a time column a newer version can move earlier,
   * keeps every version of each key that has any version from it (analytics ADR-006, 2026-12-11).
   */
  readonly floorKind?: "stable" | "keyed";
  /** The release flag that opens a keyed floor; absent, `release_lwql_keyed_floor`. */
  readonly floorFlag?: LangWatchQLKeyedFloorFlag;
}

/** The release flags that open keyed floors (analytics ADR-006, amendment 2026-12-11). */
export const LWQL_KEYED_FLOOR_FLAG = "release_lwql_keyed_floor";
export const LWQL_KEYED_FLOOR_MORE_VIEWS_FLAG = "release_lwql_keyed_floor_more_views";
export type LangWatchQLKeyedFloorFlag =
  | typeof LWQL_KEYED_FLOOR_FLAG
  | typeof LWQL_KEYED_FLOOR_MORE_VIEWS_FLAG;

/**
 * The keyed floors a run reads: the flags on for every project it reads, or every keyed floor
 * (`true`, as provisioning does) or none (`false`).
 */
export type LangWatchQLKeyedFloorGate = boolean | ReadonlySet<LangWatchQLKeyedFloorFlag>;
