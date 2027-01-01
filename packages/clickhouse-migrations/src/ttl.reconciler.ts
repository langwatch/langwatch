import { createClient } from "@clickhouse/client";
import { createLogger } from "@langwatch/observability";

import { type BusyWait, busyRetryingClient } from "./busy-retry.ts";
import { parseConnectionUrl } from "./goose.migration-runner.ts";
import { setManagedTableSettings } from "./managed-server.table-settings.ts";

const logger = createLogger("langwatch:clickhouse:ttl-reconciler");

/** Sentinel date treated as "never expire" — UInt32 epoch limit ~2106. */
const INDEFINITE_RETENTION_SENTINEL_DATE = "2106-01-01";

export interface TableTTLEntry {
  table: string;
  ttlColumn: string;
  /** Override the `toDateTime(ttlColumn)` expression for non-DateTime columns (e.g. epoch ms). */
  ttlColumnExpression?: string;
  envVar: string;
  hardcodedDefault: number;
  /** Immutable timestamp column for retention TTL (may differ from the cold-storage anchor). */
  retentionTTLColumn?: string;
  /** Override for the retention TTL column expression (e.g. for UInt64 epoch ms). */
  retentionTTLColumnExpression?: string;
  /** Fixed platform DELETE on the cold-storage anchor, for tables outside customer retention. */
  deleteAfterMonths?: number;
}

/**
 * Single source of truth for table TTL configuration. Resolution order: per-table
 * env var > CLICKHOUSE_COLD_STORAGE_DEFAULT_TTL_DAYS > hardcodedDefault.
 */
export const TABLE_TTL_CONFIG: readonly TableTTLEntry[] = [
  {
    table: "billable_events",
    ttlColumn: "EventTimestamp",
    envVar: "CLICKHOUSE_COLD_STORAGE_BILLABLE_EVENTS_TTL_DAYS",
    hardcodedDefault: 49,
    // The usage meter reads only the current and previous billing month (migration 00134).
    deleteAfterMonths: 13,
  },
  {
    table: "dspy_steps",
    ttlColumn: "CreatedAt",
    retentionTTLColumn: "CreatedAt",
    envVar: "CLICKHOUSE_COLD_STORAGE_DSPY_STEPS_TTL_DAYS",
    hardcodedDefault: 49,
  },
  {
    table: "evaluation_runs",
    ttlColumn: "UpdatedAt",
    // Anchors on UpdatedAt, not ScheduledAt/StartedAt: those are
    // Nullable(DateTime64), and ClickHouse rejects Nullable in TTL
    // expressions (BAD_TTL_EXPRESSION). UpdatedAt is partition-aligned, so
    // TTL drops whole weekly partitions instead of row-level mutations.
    retentionTTLColumn: "UpdatedAt",
    envVar: "CLICKHOUSE_COLD_STORAGE_EVALUATION_RUNS_TTL_DAYS",
    hardcodedDefault: 49,
  },
  {
    table: "event_log",
    ttlColumn: "EventOccurredAt",
    ttlColumnExpression: "toDateTime(EventOccurredAt / 1000)",
    retentionTTLColumn: "EventOccurredAt",
    retentionTTLColumnExpression: "toDateTime(EventOccurredAt / 1000)",
    envVar: "CLICKHOUSE_COLD_STORAGE_EVENT_LOG_TTL_DAYS",
    hardcodedDefault: 49,
  },
  {
    table: "langy_analytics_events",
    ttlColumn: "OccurredAt",
    retentionTTLColumn: "OccurredAt",
    envVar: "CLICKHOUSE_COLD_STORAGE_LANGY_ANALYTICS_EVENTS_TTL_DAYS",
    hardcodedDefault: 49,
  },
  {
    table: "experiment_run_items",
    ttlColumn: "OccurredAt",
    retentionTTLColumn: "OccurredAt",
    envVar: "CLICKHOUSE_COLD_STORAGE_EXPERIMENT_RUN_ITEMS_TTL_DAYS",
    hardcodedDefault: 49,
  },
  {
    table: "experiment_runs",
    ttlColumn: "StartedAt",
    retentionTTLColumn: "StartedAt",
    envVar: "CLICKHOUSE_COLD_STORAGE_EXPERIMENT_RUNS_TTL_DAYS",
    hardcodedDefault: 49,
  },
  {
    table: "simulation_runs",
    ttlColumn: "StartedAt",
    retentionTTLColumn: "StartedAt",
    envVar: "CLICKHOUSE_COLD_STORAGE_SIMULATION_RUNS_TTL_DAYS",
    hardcodedDefault: 49,
  },
  {
    table: "stored_log_records",
    ttlColumn: "TimeUnixMs",
    retentionTTLColumn: "TimeUnixMs",
    envVar: "CLICKHOUSE_COLD_STORAGE_LOG_RECORDS_TTL_DAYS",
    hardcodedDefault: 49,
  },
  {
    table: "log_records",
    ttlColumn: "TimeUnixMs",
    retentionTTLColumn: "TimeUnixMs",
    envVar: "CLICKHOUSE_COLD_STORAGE_CANONICAL_LOG_RECORDS_TTL_DAYS",
    hardcodedDefault: 49,
  },
  {
    table: "suite_runs",
    ttlColumn: "StartedAt",
    retentionTTLColumn: "StartedAt",
    envVar: "CLICKHOUSE_COLD_STORAGE_SUITE_RUNS_TTL_DAYS",
    hardcodedDefault: 49,
  },
  {
    table: "metric_data_points",
    ttlColumn: "TimeUnixMs",
    retentionTTLColumn: "TimeUnixMs",
    envVar: "CLICKHOUSE_COLD_STORAGE_METRIC_DATA_POINTS_TTL_DAYS",
    hardcodedDefault: 49,
  },
  {
    table: "metric_series",
    ttlColumn: "LastSeenAt",
    retentionTTLColumn: "LastSeenAt",
    envVar: "CLICKHOUSE_COLD_STORAGE_METRIC_SERIES_TTL_DAYS",
    hardcodedDefault: 49,
  },
  {
    table: "metric_time_rollups",
    ttlColumn: "BucketStart",
    retentionTTLColumn: "BucketStart",
    envVar: "CLICKHOUSE_COLD_STORAGE_METRIC_ROLLUPS_TTL_DAYS",
    hardcodedDefault: 49,
  },
  {
    table: "stored_spans",
    ttlColumn: "EndTime",
    retentionTTLColumn: "StartTime",
    envVar: "CLICKHOUSE_COLD_STORAGE_SPANS_TTL_DAYS",
    hardcodedDefault: 49,
  },
  // The span widgets' typed facts (goose 00128): aged on the span's start, like stored_spans.
  {
    table: "span_analytics",
    ttlColumn: "StartTime",
    retentionTTLColumn: "StartTime",
    envVar: "CLICKHOUSE_COLD_STORAGE_SPAN_ANALYTICS_TTL_DAYS",
    hardcodedDefault: 49,
  },
  {
    table: "trace_summaries",
    ttlColumn: "OccurredAt",
    retentionTTLColumn: "OccurredAt",
    envVar: "CLICKHOUSE_COLD_STORAGE_TRACE_SUMMARIES_TTL_DAYS",
    hardcodedDefault: 49,
  },
  // ADR-034 Phase 2: slim per-trace analytics table. Same TTL anchor + cadence
  // as trace_summaries so the slim row ages identically to the row it mirrors.
  {
    table: "trace_analytics",
    ttlColumn: "OccurredAt",
    retentionTTLColumn: "OccurredAt",
    envVar: "CLICKHOUSE_COLD_STORAGE_TRACE_ANALYTICS_TTL_DAYS",
    hardcodedDefault: 49,
  },
  // Each evaluation's outcome on its trace (goose 00129): aged on the evaluation's time.
  {
    table: "trace_evaluation_analytics",
    ttlColumn: "OccurredAt",
    retentionTTLColumn: "OccurredAt",
    envVar: "CLICKHOUSE_COLD_STORAGE_TRACE_EVALUATION_ANALYTICS_TTL_DAYS",
    hardcodedDefault: 49,
  },
  // Platform labels on a trace (goose 00145): aged on the write, its partition key.
  {
    table: "trace_labels",
    ttlColumn: "UpdatedAt",
    retentionTTLColumn: "UpdatedAt",
    envVar: "CLICKHOUSE_COLD_STORAGE_TRACE_LABELS_TTL_DAYS",
    hardcodedDefault: 49,
  },
  // ADR-034 Phase 1: per-span rollup. Anchor on BucketStart (its sort + partition
  // leaf). BucketStart is DateTime64(3), so the ttlColumnExpression wraps in
  // toDateTime — CH rejects DateTime64 directly in TTL arithmetic.
  {
    table: "trace_analytics_rollup",
    ttlColumn: "BucketStart",
    ttlColumnExpression: "toDateTime(BucketStart)",
    retentionTTLColumn: "BucketStart",
    retentionTTLColumnExpression: "toDateTime(BucketStart)",
    envVar: "CLICKHOUSE_COLD_STORAGE_TRACE_ANALYTICS_ROLLUP_TTL_DAYS",
    hardcodedDefault: 49,
  },
  // ADR-034 Phase 6: slim per-evaluation analytics table. Same TTL anchor +
  // cadence as evaluation_runs so the slim row ages identically.
  {
    table: "evaluation_analytics",
    ttlColumn: "OccurredAt",
    retentionTTLColumn: "OccurredAt",
    envVar: "CLICKHOUSE_COLD_STORAGE_EVALUATION_ANALYTICS_TTL_DAYS",
    hardcodedDefault: 49,
  },
  // ADR-034 Phase 6: per-evaluation rollup. Anchor on BucketStart (its sort +
  // partition leaf). BucketStart is DateTime64(3), so the ttlColumnExpression
  // wraps in toDateTime — CH rejects DateTime64 directly in TTL arithmetic.
  {
    table: "evaluation_analytics_rollup",
    ttlColumn: "BucketStart",
    ttlColumnExpression: "toDateTime(BucketStart)",
    retentionTTLColumn: "BucketStart",
    retentionTTLColumnExpression: "toDateTime(BucketStart)",
    envVar: "CLICKHOUSE_COLD_STORAGE_EVALUATION_ANALYTICS_ROLLUP_TTL_DAYS",
    hardcodedDefault: 49,
  },
  // ADR-128: reaches the reconciler via INDEFINITE_DEFAULT_RETENTION_TABLES,
  // not the customer retention cascade, so `_retention_days` defaults to 0
  // and nothing expires unless deliberately stamped. The 49-day cold-storage
  // `MOVE` clause below is still safe — MOVE relocates parts, deletes nothing.
  {
    table: "governance_cost_rollup_1d",
    ttlColumn: "Day",
    ttlColumnExpression: "toDateTime(Day)",
    retentionTTLColumn: "Day",
    retentionTTLColumnExpression: "toDateTime(Day)",
    envVar: "CLICKHOUSE_COLD_STORAGE_GOVERNANCE_COST_ROLLUP_TTL_DAYS",
    hardcodedDefault: 49,
  },
  {
    table: "governance_cost_rollup_charges",
    ttlColumn: "Day",
    ttlColumnExpression: "toDateTime(Day)",
    retentionTTLColumn: "Day",
    retentionTTLColumnExpression: "toDateTime(Day)",
    envVar: "CLICKHOUSE_COLD_STORAGE_GOVERNANCE_COST_ROLLUP_CHARGES_TTL_DAYS",
    hardcodedDefault: 49,
  },
  {
    table: "governance_cost_rollup_restatement_index",
    ttlColumn: "Day",
    ttlColumnExpression: "toDateTime(Day)",
    retentionTTLColumn: "Day",
    retentionTTLColumnExpression: "toDateTime(Day)",
    envVar: "CLICKHOUSE_COLD_STORAGE_GOVERNANCE_COST_ROLLUP_RESTATEMENT_INDEX_TTL_DAYS",
    hardcodedDefault: 49,
  },
  // Indefinite by default: a judgement stays unless a day count is deliberately stamped.
  {
    table: "instant_eval_judgments",
    ttlColumn: "CreatedAt",
    retentionTTLColumn: "CreatedAt",
    envVar: "CLICKHOUSE_COLD_STORAGE_INSTANT_EVAL_JUDGMENTS_TTL_DAYS",
    hardcodedDefault: 49,
  },
  // The run's own row keeps the same default, so no verdict is left unexplained.
  {
    table: "instant_eval_runs",
    ttlColumn: "CreatedAt",
    retentionTTLColumn: "CreatedAt",
    envVar: "CLICKHOUSE_COLD_STORAGE_INSTANT_EVAL_RUNS_TTL_DAYS",
    hardcodedDefault: 49,
  },
  // Every Instant Evals judgment, recalled before judging (ADR-189). Anchored on
  // the trace's time, as trace_summaries, so a result expires with its trace.
  {
    table: "eval_results",
    ttlColumn: "OccurredAt",
    retentionTTLColumn: "OccurredAt",
    envVar: "CLICKHOUSE_COLD_STORAGE_EVAL_RESULTS_TTL_DAYS",
    hardcodedDefault: 49,
  },
  // The same rows sorted by question for recall (00148), so it moves and expires with them.
  {
    table: "eval_results_by_question",
    ttlColumn: "OccurredAt",
    retentionTTLColumn: "OccurredAt",
    envVar: "CLICKHOUSE_COLD_STORAGE_EVAL_RESULTS_BY_QUESTION_TTL_DAYS",
    hardcodedDefault: 49,
  },
] as const;

function parseNonNegativeInt(value: string, label: string): number {
  const num = Number(value);
  if (!Number.isInteger(num) || num < 0) {
    throw new Error(`${label} must be a non-negative integer, got: "${value}"`);
  }
  return num;
}

const DEFAULT_HOT_DAYS_VARIABLE = "CLICKHOUSE_COLD_STORAGE_DEFAULT_TTL_DAYS";

/** Every variable `resolveHotDays` reads: each table's own, then the global default. */
export const HOT_DAYS_VARIABLES: readonly string[] = [
  ...TABLE_TTL_CONFIG.map((entry) => entry.envVar),
  DEFAULT_HOT_DAYS_VARIABLE,
];

/**
 * Resolves hot-storage days for a table: per-table env var, then the global
 * default env var (`CLICKHOUSE_COLD_STORAGE_DEFAULT_TTL_DAYS`), then the
 * hardcoded default in `TABLE_TTL_CONFIG`.
 */
export function resolveHotDays(
  config: TableTTLEntry,
  overrides: Readonly<Record<string, string | undefined>> = {},
): number {
  const perTable = overrides[config.envVar];
  if (perTable !== undefined && perTable !== "") {
    return parseNonNegativeInt(perTable, config.envVar);
  }

  const globalDefault = overrides[DEFAULT_HOT_DAYS_VARIABLE];
  if (globalDefault !== undefined && globalDefault !== "") {
    return parseNonNegativeInt(globalDefault, DEFAULT_HOT_DAYS_VARIABLE);
  }

  return config.hardcodedDefault;
}

/**
 * Parses the TTL interval days from ClickHouse's engine_full metadata string
 * (e.g. `TTL toDateTime(CreatedAt) + toIntervalDay(2) TO VOLUME 'cold'`).
 * Returns null if no TTL is set.
 */
export function parseTTLDaysFromEngineMetadata(engineFull: string): number | null {
  const match = engineFull.match(/toIntervalDay\((\d+)\)/);
  if (!match?.[1]) return null;
  return parseInt(match[1], 10);
}

/**
 * Detects a legacy per-origin retention TTL clause (the removed
 * `RetentionClass`-based DELETE policy). The day count can already match the
 * desired value while these linger, so such a table is rewritten regardless.
 */
export function hasLegacyRetentionTTL(engineFull: string): boolean {
  return /RetentionClass/i.test(engineFull);
}

/**
 * Decides whether a table's TTL needs rewriting. A rewrite is required when the
 * cold-storage day count differs from desired, OR when the current expression
 * still carries a legacy retention DELETE clause that must be stripped.
 */
export function shouldRewriteTTL({
  currentDays,
  desiredDays,
  engineFull,
}: {
  currentDays: number | null;
  desiredDays: number;
  engineFull: string;
}): boolean {
  if (hasLegacyRetentionTTL(engineFull)) return true;
  return currentDays !== desiredDays;
}

/**
 * Builds the desired TTL SQL expression for a table.
 */
export function buildDesiredTTLExpression({
  config,
  days,
}: {
  config: TableTTLEntry;
  days: number;
}): string {
  const colExpr = config.ttlColumnExpression ?? `toDateTime(${config.ttlColumn})`;
  return `${colExpr} + INTERVAL ${days} DAY TO VOLUME 'cold'`;
}

export function buildRetentionTTLExpression(config: TableTTLEntry): string | null {
  if (!config.retentionTTLColumn) return null;
  const colExpr = config.retentionTTLColumnExpression ?? `toDateTime(${config.retentionTTLColumn})`;
  return `IF(_retention_days > 0, ${colExpr} + toIntervalDay(_retention_days), toDateTime('${INDEFINITE_RETENTION_SENTINEL_DATE}')) DELETE`;
}

export function hasRetentionTTL(engineFull: string): boolean {
  // ClickHouse normalizes a bare-DateTime TTL to an implicit DELETE and drops
  // the keyword from stored metadata, so matching on "DELETE" gives a
  // permanent false-negative. `_retention_days` is the reliable marker — it
  // only appears inside the TTL expression.
  return engineFull.includes("_retention_days");
}

function buildFixedDeleteTTLExpression(config: TableTTLEntry): string | null {
  if (config.deleteAfterMonths === undefined) return null;
  const colExpr = config.ttlColumnExpression ?? `toDateTime(${config.ttlColumn})`;
  return `${colExpr} + INTERVAL ${config.deleteAfterMonths} MONTH DELETE`;
}

/** ClickHouse stores `INTERVAL n MONTH` as `toIntervalMonth(n)` and drops the implicit DELETE. */
function hasFixedDeleteTTL({
  config,
  engineFull,
}: {
  config: TableTTLEntry;
  engineFull: string;
}): boolean {
  if (config.deleteAfterMonths === undefined) return true;
  return engineFull.includes(`toIntervalMonth(${config.deleteAfterMonths})`);
}

/** Indexes of the characters outside parentheses and string literals. */
function topLevelIndexes(text: string): number[] {
  const indexes: number[] = [];
  let depth = 0;
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === "\\") i++;
      else if (char === "'") quoted = false;
      continue;
    }
    if (char === "'") quoted = true;
    else if (char === "(") depth++;
    else if (char === ")") depth--;
    else if (depth === 0) indexes.push(i);
  }
  return indexes;
}

/**
 * Splits the table TTL out of `engine_full` into its top-level elements, e.g.
 * `["toDateTime(EndTime) + toIntervalDay(49) TO VOLUME 'cold'", "if(_retention_days > 0, ...)"]`.
 * Returns an empty list when the table has no TTL.
 */
export function parseTTLElements(engineFull: string): string[] {
  const topLevel = topLevelIndexes(engineFull);
  const ttlAt = topLevel.find((i) => engineFull.startsWith(" TTL ", i));
  if (ttlAt === undefined) return [];
  const start = ttlAt + " TTL ".length;
  const end =
    topLevel.find((i) => i > start && engineFull.startsWith(" SETTINGS ", i)) ?? engineFull.length;
  const commas = topLevel.filter((i) => i > start && i < end && engineFull[i] === ",");
  const bounds = [start - 1, ...commas, end];
  return bounds
    .slice(1)
    .map((boundary, n) => engineFull.slice(bounds[n]! + 1, boundary).trim())
    .filter((element) => element !== "");
}

/** The element with every string literal emptied, so quoted text never reads as syntax. */
function withoutStringLiterals(element: string): string {
  return element.replace(/'(?:\\.|[^'\\])*'/g, "''");
}

/** A TTL element that relocates parts (`TO VOLUME` / `TO DISK`) instead of deleting rows. */
export function isMoveTTLElement(element: string): boolean {
  return /\bTO\s+(VOLUME|DISK)\s+''$/i.test(withoutStringLiterals(element));
}

/** True when the table TTL carries a part-move clause. */
export function hasMoveTTL(engineFull: string): boolean {
  return parseTTLElements(engineFull).some(isMoveTTLElement);
}

function isGroupByTTLElement(element: string): boolean {
  return /\bGROUP\s+BY\b/i.test(withoutStringLiterals(element));
}

/**
 * The retention clauses as the table stores them, with or without a `WHERE` condition.
 * Spec: packages/clickhouse-migrations/specs/stored-retention-rule.feature
 */
function storedRetentionClauses(engineFull: string): string[] {
  return parseTTLElements(engineFull).filter(
    (element) =>
      hasRetentionTTL(element) && !isMoveTTLElement(element) && !hasLegacyRetentionTTL(element),
  );
}

/** The retention clauses to write: the stored ones, or the built one when there is none. */
function retentionClauses({
  tableConfig,
  engineFull,
  managedTables,
}: {
  tableConfig: TableTTLEntry;
  engineFull: string;
  managedTables: readonly string[];
}): string[] {
  const built = buildRetentionTTLExpression(tableConfig);
  if (built === null) return [];
  const stored = storedRetentionClauses(engineFull);
  if (stored.length > 0) return stored;
  const needsRetention = managedTables.includes(tableConfig.table) || hasRetentionTTL(engineFull);
  return needsRetention ? [built] : [];
}

/** The DELETE clauses a table must keep through every MODIFY TTL, and whether one is missing. */
function deleteClauses({
  tableConfig,
  engineFull,
  managedTables,
}: {
  tableConfig: TableTTLEntry;
  engineFull: string;
  managedTables: readonly string[];
}): { clauses: string[]; missing: boolean } {
  // A retention clause the table already carries is kept even when the caller handed no list:
  // MODIFY TTL replaces the whole expression, so leaving it out would stop row expiry.
  const retention = retentionClauses({ tableConfig, engineFull, managedTables });
  const fixedDelete = buildFixedDeleteTTLExpression(tableConfig);
  const missing =
    (retention.length > 0 && !hasRetentionTTL(engineFull)) ||
    !hasFixedDeleteTTL({ config: tableConfig, engineFull });
  return { clauses: fixedDelete === null ? retention : [...retention, fixedDelete], missing };
}

interface ReconcileOptions {
  connectionUrl?: string;
  database?: string;
  clusterName?: string;
  /** `CLICKHOUSE_COLD_STORAGE_ENABLED=true`: tiered tables get the cold-storage MOVE clause. */
  coldStorageEnabled?: boolean;
  /** The operator's hot-days overrides, keyed by the variables in `HOT_DAYS_VARIABLES`. */
  hotDayOverrides?: Readonly<Record<string, string | undefined>>;
  /** The tables that carry the retention DELETE clause; the reconciler manages exactly these. */
  managedTables?: readonly string[];
  /** A managed service runs the server, so what its configuration cannot say is set per table. */
  managed?: boolean;
  verbose?: boolean;
  /** How long each statement is sent again to a server with every query slot taken. */
  busy?: BusyWait;
}

interface TableEngineInfo {
  name: string;
  engine_full: string;
  storage_policy: string;
}

/**
 * The storage policy that has hot/cold tiered volumes.
 * Tables using this policy can have `TO VOLUME 'cold'` TTL expressions.
 * Tables using 'default' or other policies cannot — TTL is skipped for them.
 */
export const TIERED_STORAGE_POLICY = "local_primary";

/** What one managed table needs this run, and what a verbose run says about it. */
type TableTTLPlan = Readonly<{
  kind: "absent" | "skip" | "alter" | "remove";
  ttl: string;
  level: "info" | "warn" | "debug";
  message: string;
  context: Record<string, unknown>;
}>;

/** A stored element the reconciler writes itself, so a rewrite replaces it rather than keeps it. */
function isReconcilerOwnedElement({
  element,
  tableConfig,
  ownsRetention,
}: {
  element: string;
  tableConfig: TableTTLEntry;
  ownsRetention: boolean;
}): boolean {
  if (hasLegacyRetentionTTL(element)) return true;
  if (ownsRetention && hasRetentionTTL(element)) return true;
  return (
    tableConfig.deleteAfterMonths !== undefined &&
    element.includes(`toIntervalMonth(${tableConfig.deleteAfterMonths})`)
  );
}

/** The TTL elements to write: stored ones minus moves, with owned clauses rebuilt when missing. */
function retentionOnlyElements({
  elements,
  tableConfig,
  managedTables,
  deletes,
}: {
  elements: readonly string[];
  tableConfig: TableTTLEntry;
  managedTables: readonly string[];
  deletes: { clauses: string[]; missing: boolean };
}): string[] {
  const stored = elements.filter((element) => !isMoveTTLElement(element));
  if (!deletes.missing) return stored;
  const ownsRetention =
    managedTables.includes(tableConfig.table) && tableConfig.retentionTTLColumn !== undefined;
  return [
    ...stored.filter(
      (element) => !isReconcilerOwnedElement({ element, tableConfig, ownsRetention }),
    ),
    ...deletes.clauses,
  ];
}

/**
 * TTL volume routing (`TO VOLUME 'cold'`) only works on tiered-storage tables. A table on another
 * policy, or any table while cold-storage management is off, gets its missing DELETE clauses and
 * loses any move clause (TTL moves ignore `move_factor`). Other stored elements stay as stored.
 */
function planRetentionOnlyTTL({
  tableConfig,
  tableInfo,
  managedTables,
}: {
  tableConfig: TableTTLEntry;
  tableInfo: TableEngineInfo;
  managedTables: readonly string[];
}): TableTTLPlan {
  const table = tableConfig.table;
  const deletes = deleteClauses({ tableConfig, engineFull: tableInfo.engine_full, managedTables });
  const elements = parseTTLElements(tableInfo.engine_full);

  if (!deletes.missing && !elements.some(isMoveTTLElement)) {
    return {
      kind: "skip",
      ttl: "",
      level: "debug",
      message: `Table uses '${tableInfo.storage_policy}' policy (not '${TIERED_STORAGE_POLICY}'), skipping cold-storage TTL`,
      context: { table, policy: tableInfo.storage_policy },
    };
  }
  if (elements.some(isGroupByTTLElement)) {
    return {
      kind: "skip",
      ttl: "",
      level: "warn",
      message: "Table TTL has a GROUP BY rule, leaving its TTL for an operator",
      context: { table },
    };
  }

  const ttl = retentionOnlyElements({ elements, tableConfig, managedTables, deletes });
  if (ttl.length === 0) {
    return {
      kind: "remove",
      ttl: "",
      level: "info",
      message: "Removing cold-storage TTL (cold storage disabled)",
      context: { table },
    };
  }
  return {
    kind: "alter",
    ttl: ttl.join(",\n  "),
    level: "info",
    message: deletes.missing
      ? "Applying retention-only TTL (no cold storage)"
      : "Dropping cold-storage move clause from TTL (cold storage disabled)",
    context: { table, clauses: ttl.length },
  };
}

/**
 * MODIFY TTL replaces the whole expression atomically, so a table that carries DELETE clauses
 * always re-emits them, or a hot-days bump would silently drop them.
 */
function planTieredTTL({
  tableConfig,
  engineFull,
  hotDayOverrides,
  managedTables,
}: {
  tableConfig: TableTTLEntry;
  engineFull: string;
  hotDayOverrides: ReconcileOptions["hotDayOverrides"];
  managedTables: readonly string[];
}): TableTTLPlan {
  const table = tableConfig.table;
  const desiredDays = resolveHotDays(tableConfig, hotDayOverrides);
  const currentDays = parseTTLDaysFromEngineMetadata(engineFull);
  const deletes = deleteClauses({ tableConfig, engineFull, managedTables });

  if (!shouldRewriteTTL({ currentDays, desiredDays, engineFull }) && !deletes.missing) {
    return {
      kind: "skip",
      ttl: "",
      level: "debug",
      message: "TTL already in sync",
      context: { table, days: currentDays },
    };
  }

  const coldTTLExpr = buildDesiredTTLExpression({ config: tableConfig, days: desiredDays });
  return {
    kind: "alter",
    ttl: [coldTTLExpr, ...deletes.clauses].join(",\n  "),
    level: "info",
    message: "Updating TTL",
    context: { table, from: currentDays, to: desiredDays, deleteClauses: deletes.clauses.length },
  };
}

function planTableTTL({
  tableConfig,
  tableInfo,
  coldStorageEnabled,
  hotDayOverrides,
  managedTables,
}: {
  tableConfig: TableTTLEntry;
  tableInfo: TableEngineInfo | undefined;
  coldStorageEnabled: boolean;
  hotDayOverrides: ReconcileOptions["hotDayOverrides"];
  managedTables: readonly string[];
}): TableTTLPlan {
  if (!tableInfo) {
    return {
      kind: "absent",
      ttl: "",
      level: "debug",
      message: "Table not found, skipping TTL reconciliation",
      context: { table: tableConfig.table },
    };
  }
  if (tableInfo.storage_policy !== TIERED_STORAGE_POLICY || !coldStorageEnabled) {
    return planRetentionOnlyTTL({ tableConfig, tableInfo, managedTables });
  }
  return planTieredTTL({
    tableConfig,
    engineFull: tableInfo.engine_full,
    hotDayOverrides,
    managedTables,
  });
}

/**
 * Reconciles TTL for all managed tables: compares current TTL (system.tables)
 * against desired values and issues `ALTER TABLE MODIFY TTL` only when they
 * differ, with `materialize_ttl_after_modify = 0` to keep it metadata-only.
 */
export async function reconcileTTL(options: ReconcileOptions = {}): Promise<void> {
  const connectionUrl = options.connectionUrl;
  if (!connectionUrl) {
    logger.info("CLICKHOUSE_URL not configured, skipping TTL reconciliation.");
    return;
  }

  // The cold-storage MOVE clause is operator-managed and only meaningful on
  // tiered-storage tables. The DELETE-by-_retention_days clause is the
  // platform's retention enforcement and must run on every deployment, or
  // ingestion stamps `_retention_days` but nothing ever deletes. Gate the
  // tiered-storage rewrite on the env flag; let retention TTL always reconcile.
  const coldStorageEnabled = options.coldStorageEnabled ?? false;

  const config = parseConnectionUrl(options);
  const client = busyRetryingClient({
    client: createClient({ url: config.databaseUrl }),
    ...options.busy,
  });

  try {
    // Fetch current engine metadata + storage policy for all managed tables
    const tableNames = TABLE_TTL_CONFIG.map((c) => c.table);
    const result = await client.query({
      query: `SELECT name, engine_full, storage_policy FROM system.tables WHERE database = {database:String} AND name IN {tables:Array(String)}`,
      query_params: { database: config.database, tables: tableNames },
      format: "JSONEachRow",
    });
    const rows = (await result.json()) as TableEngineInfo[];

    const tableInfoByName = new Map(rows.map((r) => [r.name, r]));

    let updatedCount = 0;
    let skippedCount = 0;

    for (const tableConfig of TABLE_TTL_CONFIG) {
      const plan = planTableTTL({
        tableConfig,
        tableInfo: tableInfoByName.get(tableConfig.table),
        coldStorageEnabled,
        hotDayOverrides: options.hotDayOverrides,
        managedTables: options.managedTables ?? [],
      });
      if (options.verbose || plan.level === "warn") logger[plan.level](plan.context, plan.message);
      if (plan.kind === "alter") {
        // No ON CLUSTER: whenever a cluster is configured the database uses the Replicated engine
        // (enforced in goose.ts), which replicates DDL itself and rejects ON CLUSTER.
        await client.command({
          query: `ALTER TABLE \`${config.database}\`.\`${tableConfig.table}\` MODIFY TTL ${plan.ttl} SETTINGS materialize_ttl_after_modify = 0`,
        });
        updatedCount++;
      }
      if (plan.kind === "remove") {
        // REMOVE TTL changes metadata only; it starts no mutation.
        await client.command({
          query: `ALTER TABLE \`${config.database}\`.\`${tableConfig.table}\` REMOVE TTL`,
        });
        updatedCount++;
      }
      if (plan.kind === "skip") skippedCount++;
    }

    if (options.managed) await setManagedTableSettings({ client, database: config.database });

    logger.info({ updated: updatedCount, skipped: skippedCount }, "TTL reconciliation complete");
  } finally {
    await client.close();
  }
}
