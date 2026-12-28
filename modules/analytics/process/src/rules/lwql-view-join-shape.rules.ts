/**
 * The shape of a second table a LangWatchQL view joins, and of its filled copy.
 * @see ../services/langwatch-ql-catalog-shapes.service.ts: the view definition that carries it
 */

/**
 * A second physical table a view joins, so one view renders from two sources.
 * The tenant boundary covers both: the joined table is a source table too, so a
 * row policy is created on it. Only a ClickHouse-resident view may declare one.
 */
export interface LangWatchQLViewJoin {
  /** The joined table, in the same source database as the primary. */
  readonly table: string;
  /** Alias the view body gives the joined table, used in {@link on}. */
  readonly alias: string;
  /**
   * The `ON` predicate, as SQL over the primary alias and {@link alias}.
   * Assembled as text: reference only those two aliases and validated
   * identifiers, never a caller-supplied value.
   */
  readonly on: string;
  /** Join kind. `INNER` when absent. */
  readonly kind?: "INNER" | "LEFT" | "ASOF LEFT";
  /**
   * Set only where {@link on} is proven to match at most one joined row per primary row. With a
   * `LEFT` join the view's rows are then the same without it, so a statement that reads no joined
   * column is answered by the view's unjoined twin (analytics ADR-012, which holds the proof).
   */
  readonly matchesAtMostOneRow?: true;
  /**
   * A derived relation over {@link table} joined in its place, reading only {@link sourceColumns}.
   * Given a floored twin's bound, it may read only what primary rows from it join to, which it
   * finds in the view's own `source` table (ADR-005).
   */
  readonly select?: (input: { table: string; source: string; floor?: string }) => string;
  /**
   * Columns of {@link table} the view reads, granted on that table. Must
   * include every column {@link on} and the joined expressions read.
   */
  readonly sourceColumns: readonly string[];
  /**
   * Columns referenced only by {@link on}, split by table so each is granted
   * where it lives. `ON` reaches both tables and a bare name exists on both, so
   * the sides are named rather than parsed out of the SQL.
   */
  readonly onSourceColumns?: {
    /** Columns of the primary view's `sourceTable`. */
    readonly primary?: readonly string[];
    /** Columns of the joined {@link table}. */
    readonly joined?: readonly string[];
  };
  /**
   * The joined table's column holding the owning project, when it is not the
   * default `TenantId`, so its row policy filters the column it carries.
   */
  readonly tenantColumn?: string;
  /** A copy of {@link table} its owner fills, read in its place on a target once marked filled. */
  readonly filled?: LangWatchQLFilledJoin;
}

/**
 * Another module's copy of a joined table, which a background step fills and then marks on each
 * ClickHouse target. Granted and policed whether marked or not; read only where marked.
 */
export interface LangWatchQLFilledJoin {
  /** The copy, in the same source database as the primary. */
  readonly table: string;
  /** The `SessionId`-style key column whose value names the tenantless mark row. */
  readonly markColumn: string;
  readonly markValue: string;
  /**
   * The derived relation over the copy (`table`), given the view's own `source` table and, for a
   * floored twin, its bound.
   */
  readonly select: (input: { table: string; source: string; floor?: string }) => string;
  /** Columns of {@link table} the relation reads, granted on it. */
  readonly sourceColumns: readonly string[];
}
