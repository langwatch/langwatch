/**
 * LangWatchQL ceilings, pinned in one place: input shape (`MAX_LWQL_LENGTH`, shared so every
 * surface agrees what's submittable) and server-side resource limits, read by provisioning's DDL
 * and by the executor's timeout so runtime need not depend on deploy-time provisioning.
 */

/**
 * Longest statement any surface accepts -- a shape ceiling, not a cost one, refusing pathological
 * input before it reaches a parser. One constant, not one per surface: they are not independent,
 * so disagreement lets a statement run but fail to save -- read by a member as losing their work.
 */
export const MAX_LWQL_LENGTH = 50_000;

/**
 * The row cap, in one place: the validator refuses a top-level `LIMIT` above it
 * (`LIMIT_TOO_HIGH`), the service appends it to a statement naming none, and the settings
 * profile pins it server-side as `max_result_rows`.
 */
export const LWQL_MAX_RESULT_ROWS = 10_000;

/**
 * The most projects one run may name, and the most one tenant capability may carry. The set rides
 * in the request URI as a query setting, 65 bytes a project, so this sits well under ClickHouse's
 * 1 MiB URI ceiling. The capability service takes its ceiling from here, so the two never drift.
 */
export const LWQL_MAX_NAMED_PROJECTS = 10_000;

/**
 * The most projects a member's run or a stored widget query may name. A member's list is proven
 * readable one project at a time, so it stays far below the key door's ceiling; 100 is more
 * than an editor's picker can sensibly show.
 */
export const LWQL_MAX_MEMBER_PROJECTS = 100;

/** The byte ceiling a finished result may not exceed, pinned server-side as `max_result_bytes`. */
export const LWQL_MAX_RESULT_BYTES = 8_000_000;

/**
 * Ceilings pinned `CONST` by the profile -- belt and braces, not the load-bearing control:
 * `readonly = 1` already rejects almost every setting change. The `CONST` pins survive any
 * future relaxation of `readonly`.
 */
export interface LangWatchQLResourceLimits {
  maxExecutionTimeSeconds: number;
  maxMemoryUsageBytes: number;
  /** Per-query thread ceiling, so one LangWatchQL query cannot saturate the server's cores. */
  maxThreads: number;
  /**
   * How many LangWatchQL queries the shared restricted identity may run at once -- the only
   * ceiling here that is not per-query, since every other bound constrains one statement, not N
   * arriving together. The N+1th concurrent query is refused rather than admitted.
   */
  maxConcurrentQueriesForUser: number;
  /**
   * Scan ceilings, enforced with `read_overflow_mode = 'throw'`: a query that would exceed
   * either bound fails outright rather than returning a silently partial result, the worse
   * failure for an analytics caller. Reaches the caller as `query_scan_limit_exceeded`.
   */
  maxRowsToRead: number;
  maxBytesToRead: number;
  /**
   * Output ceilings, enforced with `result_overflow_mode = 'throw'`: the server-side backstop
   * for the row cap, catching a `LIMIT {n:UInt64}` bound parameter the static validator cannot
   * read. Reaches the caller as `lwql_result_too_large` (TOO_MANY_ROWS_OR_BYTES, 396).
   */
  maxResultRows: number;
  maxResultBytes: number;
  /**
   * Spill thresholds: a GROUP BY or ORDER BY past these bytes moves to disk rather than failing
   * at `maxMemoryUsageBytes` (code 241). Half the memory cap, so the spilled merge has room.
   */
  maxBytesBeforeExternalGroupBy: number;
  maxBytesBeforeExternalSort: number;
  /**
   * Join algorithms, first that fits: a grace hash join spills its right side to disk. `hash`
   * last, for the joins the validator accepts that neither hash join can run (OR'd keys, ON
   * without an equality); those hold their right side in memory.
   */
  joinAlgorithm: string;
  /** Right-side bytes a grace hash join holds in memory before it splits into more buckets. */
  maxBytesInJoin: number;
}

/**
 * The shipped ceilings. `maxMemoryUsageBytes` was measured on `clickhouse-server:25.10.2.65`;
 * 60 s is the owner's cap for a slow widget, which the UI marks as slow (2026-11-11). The rest
 * refuse a runaway query, guesses proven accepted by the integration suites. Bytes: ADR-008.
 */
export const DEFAULT_LWQL_RESOURCE_LIMITS: LangWatchQLResourceLimits = {
  maxExecutionTimeSeconds: 60,
  // Raising it: "Memory limit hits" in dev/docs/runbooks/lwql-dashboards-telemetry.md.
  maxMemoryUsageBytes: 1_000_000_000,
  maxThreads: 4,
  maxConcurrentQueriesForUser: 10,
  maxRowsToRead: 1_000_000_000,
  maxBytesToRead: 30_000_000_000,
  maxResultRows: LWQL_MAX_RESULT_ROWS,
  maxResultBytes: LWQL_MAX_RESULT_BYTES,
  maxBytesBeforeExternalGroupBy: 500_000_000,
  maxBytesBeforeExternalSort: 500_000_000,
  joinAlgorithm: "grace_hash,parallel_hash,hash",
  maxBytesInJoin: 200_000_000,
};

/**
 * A run whose database time passed this many milliseconds answers with a `SLOW_QUERY` note, and a
 * widget still loading past it says so (`use-slow-loading.ts` reads the same constant).
 */
export const LWQL_SLOW_QUERY_MS = 5_000;

/**
 * A run that read this share of the row or byte ceiling answers with a `SLOW_QUERY` note even when
 * it was quick: the same query over a busier period is the one that gets refused.
 */
export const LWQL_HEAVY_READ_SHARE = 1 / 3;

/** When a finished run earns the `SLOW_QUERY` note; a test lowers them to judge a real run. */
export interface LangWatchQLSlowQueryThresholds {
  readonly slowQueryMs: number;
  readonly heavyReadShare: number;
}

export const DEFAULT_LWQL_SLOW_QUERY_THRESHOLDS: LangWatchQLSlowQueryThresholds = {
  slowQueryMs: LWQL_SLOW_QUERY_MS,
  heavyReadShare: LWQL_HEAVY_READ_SHARE,
};

/** A widget holds at most this many queries, each naming its own projects. */
export const LWQL_MAX_QUERIES_PER_WIDGET = 8;

/** The ids one widget write may name across all its queries: a member list per query. */
export const LWQL_MAX_WIDGET_PROJECTS = LWQL_MAX_MEMBER_PROJECTS * LWQL_MAX_QUERIES_PER_WIDGET;
