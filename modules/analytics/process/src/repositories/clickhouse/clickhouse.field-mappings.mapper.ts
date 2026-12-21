/**
 * Field mappings from Elasticsearch field paths to ClickHouse table and column
 * access.
 */

import { tenantSet } from "@langwatch/clickhouse-client";
import type { SpanAnalyticsSource } from "@langwatch/trace-contract";

import { latestVersionKey } from "./clickhouse.latest-version-dedup.mapper.ts";

/**
 * The name the stored_spans join exposes `SpanAttributes` under, whole or narrowed: no alias may
 * take a name the fence reads (ADR-201 §3), so an outer read writes `ss.JoinedSpanAttributes[…]`.
 */
export const JOINED_SPAN_ATTRIBUTES = "JoinedSpanAttributes";

/** Reads of the joined span map counted as reads of `SpanAttributes`, for column detection. */
const asSpanAttributes = (expressions: readonly string[]): string[] =>
  expressions.map((expression) => expression.replaceAll(JOINED_SPAN_ATTRIBUTES, "SpanAttributes"));

/**
 * Identity columns always included in trace_summaries dedup subqueries.
 * These are required for deduplication (TraceId, UpdatedAt),
 * tenant isolation (TenantId), and time filtering (OccurredAt).
 */
export const TRACE_IDENTITY_COLUMNS = ["TenantId", "TraceId", "OccurredAt", "UpdatedAt"] as const;

/**
 * All trace_summaries columns that analytics queries may reference.
 * Excludes wide payload columns (ComputedInput, ComputedOutput) that
 * are never needed by analytics aggregations.
 */
export const TRACE_ANALYTICS_COLUMNS = [
  ...TRACE_IDENTITY_COLUMNS,
  "CreatedAt",
  "TotalCost",
  "NonBilledCost",
  "TotalDurationMs",
  "TimeToFirstTokenMs",
  "TotalPromptTokenCount",
  "TotalCompletionTokenCount",
  "TokensPerSecond",
  "SpanCount",
  "TraceName",
  "ContainsErrorStatus",
  "ErrorMessage",
  "TopicId",
  "SubTopicId",
  "AnnotationIds",
  "HasAnnotation",
  "Models",
  "Attributes",
] as const;

/**
 * Identity columns always included in evaluation_runs subqueries.
 * Required for deduplication, tenant isolation, and JOIN keys.
 */
const EVALUATION_IDENTITY_COLUMNS = ["TenantId", "TraceId", "EvaluationId", "UpdatedAt"] as const;

/**
 * All evaluation_runs columns that analytics queries may reference.
 */
const EVALUATION_ANALYTICS_COLUMNS = [
  ...EVALUATION_IDENTITY_COLUMNS,
  "EvaluatorId",
  "EvaluatorName",
  "EvaluatorType",
  "Score",
  "Passed",
  "Label",
  "Status",
  "IsGuardrail",
] as const;

/**
 * Identity columns always included in stored_spans subqueries.
 */
const SPAN_IDENTITY_COLUMNS = ["TenantId", "TraceId", "SpanId"] as const;

/**
 * All stored_spans columns that analytics queries may reference.
 * Excludes wide columns like Input, Output, and the full SpanAttributes map
 * when only specific attribute keys are needed.
 */
const SPAN_ANALYTICS_COLUMNS = [
  ...SPAN_IDENTITY_COLUMNS,
  "SpanAttributes",
  "StartTime",
  "EndTime",
  "DurationMs",
  "StatusCode",
  `"Events.Name"`,
  `"Events.Timestamp"`,
  `"Events.Attributes"`,
] as const;

/**
 * The ClickHouse table that contains the data for a field
 */
export type CHTable = "trace_summaries" | "stored_spans" | "evaluation_runs";

/**
 * Field mapping configuration for the legacy `trace_summaries` SQL builder
 * (`aggregation-builder.ts`). ADR-034 routing metadata (`availableOn`) has
 * moved to `../routing/field-availability.ts`, consumed there directly.
 */
interface FieldMapping {
  /** The ClickHouse table containing this field */
  table: CHTable;
  /** The ClickHouse column expression (may include map access) */
  column: string;
  /** Optional description for documentation */
  description?: string;
  /** Whether this field requires array handling */
  isArray?: boolean;
  /** For Map fields, the type of value extraction needed */
  mapValueType?: "string" | "json_array" | "number";
}

/**
 * ES field path to CH field mapping.
 */
export const fieldMappings: Record<string, FieldMapping> = {
  // ===== Trace Identity Fields =====
  trace_id: {
    table: "trace_summaries",
    column: "TraceId",
    description: "Unique trace identifier",
  },
  project_id: {
    table: "trace_summaries",
    column: "TenantId",
    description: "Project/tenant identifier",
  },

  // ===== Trace Name =====
  trace_name: {
    table: "trace_summaries",
    column: "TraceName",
    description: "Name of the root span (trace name)",
  },

  // ===== Timestamp Fields =====
  "timestamps.started_at": {
    table: "trace_summaries",
    column: "OccurredAt",
    description: "When the trace started (event time)",
  },
  "timestamps.occurred_at": {
    table: "trace_summaries",
    column: "OccurredAt",
    description: "When the trace occurred (event time)",
  },
  "timestamps.inserted_at": {
    table: "trace_summaries",
    column: "CreatedAt",
    description: "When the record was inserted",
  },
  "timestamps.updated_at": {
    table: "trace_summaries",
    column: "UpdatedAt",
    description: "When the record was last updated",
  },

  // ===== Metadata Fields (stored in Attributes Map) =====
  "metadata.user_id": {
    table: "trace_summaries",
    column: "Attributes['langwatch.user_id']",
    description: "User identifier",
    mapValueType: "string",
  },
  "metadata.thread_id": {
    table: "trace_summaries",
    column: "Attributes['gen_ai.conversation.id']",
    description: "Thread/conversation identifier",
    mapValueType: "string",
  },
  "metadata.customer_id": {
    table: "trace_summaries",
    column: "Attributes['langwatch.customer_id']",
    description: "Customer identifier",
    mapValueType: "string",
  },
  "metadata.labels": {
    table: "trace_summaries",
    column: "Attributes['langwatch.labels']",
    description: "Labels array (stored as JSON string)",
    mapValueType: "json_array",
  },
  "metadata.topic_id": {
    table: "trace_summaries",
    column: "TopicId",
    description: "Topic identifier",
  },
  "metadata.subtopic_id": {
    table: "trace_summaries",
    column: "SubTopicId",
    description: "Subtopic identifier",
  },
  "metadata.prompt_ids": {
    table: "trace_summaries",
    column: "Attributes['langwatch.prompt_ids']",
    description: "Prompt IDs array (stored as JSON string)",
    mapValueType: "json_array",
  },

  // ===== Performance Metrics =====
  "metrics.total_time_ms": {
    table: "trace_summaries",
    column: "TotalDurationMs",
    description: "Total trace duration in milliseconds",
  },
  "metrics.first_token_ms": {
    table: "trace_summaries",
    column: "TimeToFirstTokenMs",
    description: "Time to first token in milliseconds",
  },
  "metrics.total_cost": {
    table: "trace_summaries",
    column: "TotalCost",
    description: "Total cost of the trace",
  },
  "metrics.prompt_tokens": {
    table: "trace_summaries",
    column: "TotalPromptTokenCount",
    description: "Total prompt token count",
  },
  "metrics.completion_tokens": {
    table: "trace_summaries",
    column: "TotalCompletionTokenCount",
    description: "Total completion token count",
  },
  tokens_per_second: {
    table: "trace_summaries",
    column: "TokensPerSecond",
    description: "Pre-computed tokens per second",
  },

  // ===== Error Fields =====
  "error.has_error": {
    table: "trace_summaries",
    column: "ContainsErrorStatus",
    description: "Whether trace contains any errors",
  },
  "error.message": {
    table: "trace_summaries",
    column: "ErrorMessage",
    description: "Error message if any",
  },

  // ===== Span Fields (requires JOIN with stored_spans) =====
  "spans.span_id": {
    table: "stored_spans",
    column: "SpanId",
    description: "Span identifier",
  },
  "spans.type": {
    table: "stored_spans",
    column: "SpanAttributes['langwatch.span.type']",
    description: "Span type (llm, agent, tool, etc.)",
    mapValueType: "string",
  },
  "spans.model": {
    table: "stored_spans",
    column: "SpanAttributes['gen_ai.request.model']",
    description: "Model name used in the span",
    mapValueType: "string",
  },
  "spans.timestamps.started_at": {
    table: "stored_spans",
    column: "StartTime",
    description: "Span start time",
  },
  "spans.timestamps.finished_at": {
    table: "stored_spans",
    column: "EndTime",
    description: "Span end time",
  },
  "spans.timestamps.first_token_at": {
    table: "stored_spans",
    column: "SpanAttributes['langwatch.first_token_at']",
    description: "First token timestamp for the span",
    mapValueType: "string",
  },
  "spans.metrics.completion_tokens": {
    table: "stored_spans",
    column: "SpanAttributes['gen_ai.usage.output_tokens']",
    description: "Completion/output tokens for the span (canonical OTel name)",
    mapValueType: "number",
  },
  "spans.metrics.prompt_tokens": {
    table: "stored_spans",
    column: "SpanAttributes['gen_ai.usage.input_tokens']",
    description: "Prompt/input tokens for the span (canonical OTel name)",
    mapValueType: "number",
  },
  "spans.contexts.document_id": {
    table: "stored_spans",
    column: "SpanAttributes['langwatch.rag.contexts']",
    description: "RAG document IDs (extracted via JSON from contexts)",
    mapValueType: "json_array",
    isArray: true,
  },
  "spans.contexts.content": {
    table: "stored_spans",
    column: "SpanAttributes['langwatch.rag.contexts']",
    description: "RAG document content (extracted via JSON from contexts)",
    mapValueType: "json_array",
    isArray: true,
  },

  // ===== Evaluation Fields (requires JOIN with evaluation_runs) =====
  "evaluations.evaluator_id": {
    table: "evaluation_runs",
    column: "EvaluatorId",
    description: "Evaluator identifier",
  },
  "evaluations.evaluation_id": {
    table: "evaluation_runs",
    column: "EvaluationId",
    description: "Evaluation instance identifier",
  },
  "evaluations.name": {
    table: "evaluation_runs",
    column: "EvaluatorName",
    description: "Evaluator name",
  },
  "evaluations.type": {
    table: "evaluation_runs",
    column: "EvaluatorType",
    description: "Evaluator type",
  },
  "evaluations.score": {
    table: "evaluation_runs",
    column: "Score",
    description: "Evaluation score",
  },
  "evaluations.passed": {
    table: "evaluation_runs",
    column: "Passed",
    description: "Whether evaluation passed (0/1)",
  },
  "evaluations.label": {
    table: "evaluation_runs",
    column: "Label",
    description: "Evaluation label",
  },
  "evaluations.status": {
    table: "evaluation_runs",
    column: "Status",
    description: "Evaluation processing status",
  },
  "evaluations.is_guardrail": {
    table: "evaluation_runs",
    column: "IsGuardrail",
    description: "Whether this is a guardrail evaluation",
  },

  // ===== Event Fields (stored in stored_spans.Events arrays) =====
  "events.event_type": {
    table: "stored_spans",
    column: "Events.Name",
    description: "Event type/name",
    isArray: true,
  },
  "events.event_id": {
    table: "stored_spans",
    column: "SpanId", // Events don't have separate IDs, use parent span
    description: "Event identifier (uses span ID)",
  },
  "events.timestamps.started_at": {
    table: "stored_spans",
    column: "Events.Timestamp",
    description: "Event timestamp",
    isArray: true,
  },
  "events.metrics.key": {
    table: "stored_spans",
    column: "Events.Attributes",
    description: "Event metrics (stored in attributes map)",
    isArray: true,
  },
  "events.metrics.value": {
    table: "stored_spans",
    column: "Events.Attributes",
    description: "Event metric values",
    isArray: true,
  },
  "events.event_details.key": {
    table: "stored_spans",
    column: "Events.Attributes",
    description: "Event detail keys",
    isArray: true,
  },
  "events.event_details.value": {
    table: "stored_spans",
    column: "Events.Attributes",
    description: "Event detail values",
    isArray: true,
  },

  // ===== Annotation Fields =====
  annotations: {
    table: "trace_summaries",
    column: "AnnotationIds",
    description: "Annotation IDs on trace",
  },

  // ===== Model Fields (for grouping) =====
  models: {
    table: "trace_summaries",
    column: "Models",
    description: "Array of models used in trace",
    isArray: true,
  },
};

/**
 * The CH field mapping for an ES field path, from the fixed table
 */
export function pickFieldMapping(esField: string): FieldMapping | undefined {
  return fieldMappings[esField];
}

/**
 * Determine which table is needed for a given ES field
 */
export function getTableForField(esField: string): CHTable {
  const mapping = fieldMappings[esField];
  return mapping?.table ?? "trace_summaries";
}

/**
 * Get the CH column expression for an ES field
 */
export function getColumnExpression(esField: string): string {
  const mapping = fieldMappings[esField];
  if (!mapping) {
    // Fallback: try to construct a reasonable column name
    // Replace dots with underscores and capitalize
    return esField.replace(/\./g, "_");
  }
  return mapping.column;
}

/**
 * Check if a field requires a JOIN to a different table
 */
export function detectRequiredJoin(esField: string): CHTable | null {
  const table = getTableForField(esField);
  return table !== "trace_summaries" ? table : null;
}

/**
 * Get all fields that require a specific table JOIN
 */
export function getFieldsRequiringTable(table: CHTable): string[] {
  return Object.entries(fieldMappings)
    .filter(([, mapping]) => mapping.table === table)
    .map(([field]) => field);
}

/**
 * Table alias conventions for JOINs
 */
export const tableAliases: Record<CHTable, string> = {
  trace_summaries: "ts",
  stored_spans: "ss",
  evaluation_runs: "es",
};

/**
 * Get the alias for a table
 */
export function getTableAlias(table: CHTable): string {
  return tableAliases[table];
}

/**
 * Build JOIN clause for a table, selecting only the columns needed.
 * @param table the table to JOIN.
 * @param requiredColumns optional column subset (defaults to all analytics columns).
 * @param spanTimeFilter `stored_spans` partition bound; omitted, it cold-scans every partition.
 * @param evalTimeFilter `evaluation_runs` partition bound; omitted, it cold-scans every partition.
 * @param spanAnalytics where a span-type join reads from; a split one binds
 *   {@link spanAnalyticsJoinParams}.
 */
export function buildJoinClause({
  table,
  requiredColumns,
  spanTimeFilter,
  evalTimeFilter,
  spanAnalytics,
}: {
  table: CHTable;
  requiredColumns?: ReadonlySet<string>;
  spanTimeFilter?: string;
  evalTimeFilter?: string;
  spanAnalytics?: SpanAnalyticsSource;
}): string {
  const alias = tableAliases[table];
  const baseAlias = tableAliases.trace_summaries;

  switch (table) {
    case "stored_spans": {
      const columns = requiredColumns
        ? mergeWithIdentity(requiredColumns, SPAN_IDENTITY_COLUMNS)
        : SPAN_ANALYTICS_COLUMNS;
      const subquery = spanJoinSubquery({
        columns,
        timeBound: spanTimeFilter ? ` ${spanTimeFilter}` : "",
        spanAnalytics,
      });
      return `JOIN (${subquery}) ${alias} ON ${baseAlias}.TenantId = ${alias}.TenantId AND ${baseAlias}.TraceId = ${alias}.TraceId`;
    }
    case "evaluation_runs": {
      const columns = requiredColumns
        ? mergeWithIdentity(requiredColumns, EVALUATION_IDENTITY_COLUMNS)
        : EVALUATION_ANALYTICS_COLUMNS;
      const evalTimeBound = evalTimeFilter ? ` ${evalTimeFilter}` : "";
      return `JOIN (
        SELECT ${Array.from(columns).join(", ")} FROM evaluation_runs
        WHERE ${tenantSet()}${evalTimeBound}
          AND (TenantId, EvaluationId, UpdatedAt) IN (
            SELECT TenantId, EvaluationId, max(UpdatedAt)
            FROM evaluation_runs
            WHERE ${tenantSet()}${evalTimeBound}
            GROUP BY TenantId, EvaluationId
          )
      ) ${alias} ON ${baseAlias}.TenantId = ${alias}.TenantId AND ${baseAlias}.TraceId = ${alias}.TraceId`;
    }
    default:
      return "";
  }
}

/** The parameter a split span-type join binds its floor to. */
const SPAN_ANALYTICS_JOIN_FROM_PARAM = "spanAnalyticsJoinFrom";

/** The parameters {@link buildJoinClause} reads for this source; none unless it is split. */
export function spanAnalyticsJoinParams(
  spanAnalytics: SpanAnalyticsSource,
): Record<string, unknown> {
  return spanAnalytics.kind === "split"
    ? { [SPAN_ANALYTICS_JOIN_FROM_PARAM]: spanAnalytics.fromMs }
    : {};
}

/** The one span attribute span_analytics holds as a column. */
const SPAN_TYPE_KEY = "langwatch.span.type";

/** The stored_spans columns span_analytics carries under the same name and type. */
const SPAN_ANALYTICS_PLAIN_COLUMNS: ReadonlySet<string> = new Set([
  ...SPAN_IDENTITY_COLUMNS,
  "StartTime",
  "EndTime",
  "DurationMs",
  "StatusCode",
]);

/**
 * The span_analytics projection of a stored_spans join that reads the span type and otherwise
 * only columns span_analytics carries, under the same names; any other join keeps stored_spans.
 */
function lightSpanProjection(
  projection: readonly string[],
): { served: true; projection: string[] } | { served: false } {
  const typeRead = spanAttributesNarrowProjection([SPAN_TYPE_KEY]);
  const isServed = (column: string) =>
    column === typeRead || SPAN_ANALYTICS_PLAIN_COLUMNS.has(column);
  if (!projection.includes(typeRead) || !projection.every(isServed)) return { served: false };
  return {
    served: true,
    projection: projection.map((column) =>
      column === typeRead
        ? `map('${SPAN_TYPE_KEY}', toString(SpanType)) AS ${JOINED_SPAN_ATTRIBUTES}`
        : column,
    ),
  };
}

/** The span join's subquery: stored_spans, span_analytics, or both split at the floor. */
function spanJoinSubquery({
  columns,
  timeBound,
  spanAnalytics,
}: {
  columns: readonly string[];
  timeBound: string;
  spanAnalytics: SpanAnalyticsSource | undefined;
}): string {
  const projection = columns.map((column) =>
    column === "SpanAttributes" ? `SpanAttributes AS ${JOINED_SPAN_ATTRIBUTES}` : column,
  );
  const stored = `SELECT ${projection.join(", ")} FROM stored_spans WHERE ${tenantSet()}${timeBound}`;
  const light = lightSpanProjection(projection);
  if (!light.served || !spanAnalytics || spanAnalytics.kind === "stored_spans") return stored;
  const lightRead = `SELECT ${light.projection.join(", ")} FROM span_analytics WHERE ${tenantSet()}${timeBound}`;
  if (spanAnalytics.kind === "span_analytics") return lightRead;
  const from = `fromUnixTimestamp64Milli({${SPAN_ANALYTICS_JOIN_FROM_PARAM}:Int64})`;
  return `${lightRead} AND StartTime >= ${from} UNION ALL ${stored} AND StartTime < ${from}`;
}

/**
 * Merge required columns with identity columns, ensuring identity columns
 * are always present.
 */
function mergeWithIdentity(required: ReadonlySet<string>, identity: readonly string[]): string[] {
  const merged = new Set<string>(identity);
  for (const col of required) {
    merged.add(col);
  }
  return Array.from(merged);
}

/**
 * Non-identity columns from stored_spans that may appear in SQL expressions.
 * Used by `extractReferencedSpanColumns` to detect which columns a query needs.
 */
const SPAN_SELECTABLE_COLUMNS = [
  "SpanAttributes",
  "StartTime",
  "EndTime",
  "DurationMs",
  "StatusCode",
  `"Events.Name"`,
  `"Events.Timestamp"`,
  `"Events.Attributes"`,
] as const;

/**
 * Non-identity columns from evaluation_runs that may appear in SQL expressions.
 */
const EVALUATION_SELECTABLE_COLUMNS = [
  "EvaluatorId",
  "EvaluatorName",
  "EvaluatorType",
  "Score",
  "Passed",
  "Label",
  "Status",
  "IsGuardrail",
  // A late column (goose 00141): read only by a query naming it, never in the unpruned list.
  "Origin",
] as const;

/**
 * Characters that can appear immediately after a column name in SQL.
 * Used to prevent false-positive substring matches (e.g. "Status" matching "StatusCode").
 */
const COLUMN_BOUNDARY = /(?=[\s,)=<>![.'"]|$)/;

/**
 * Build a regex that matches a column name at a word boundary in SQL context.
 * Handles both quoted ("Events.Name") and unqualified column names,
 * optionally prefixed with a table alias (e.g. `ss.SpanAttributes`).
 */
function buildColumnPattern(col: string, alias: string): RegExp {
  const rawCol = col.replace(/"/g, "");
  // Escape special regex chars in the column name (e.g. dots in "Events.Name")
  const escaped = rawCol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Match alias.Column or an unqualified column token, but not a suffix inside
  // another identifier. The left boundary applies to the whole match (before
  // the optional alias too), so neither "Attributes" matches the tail of
  // "SpanAttributes", nor "ts." matches the tail of "Events." in
  // "Events.Attributes".
  const pattern = `(?<![\\w."])(?:${alias}\\.)?(?:"?${escaped}"?)${COLUMN_BOUNDARY.source}`;
  return new RegExp(pattern);
}

/**
 * Extract which stored_spans columns are referenced in a set of SQL
 * expressions.
 */
export function extractReferencedSpanColumns(expressions: string[]): ReadonlySet<string> {
  const joined = asSpanAttributes(expressions).join(" ");
  const columns = new Set<string>();
  const alias = tableAliases.stored_spans;

  for (const col of SPAN_SELECTABLE_COLUMNS) {
    const isReferenced = buildColumnPattern(col, alias).test(joined);
    if (isReferenced) columns.add(col);
  }

  return columns;
}

/**
 * Projection materializing only the given keys of a `Map` column as a narrow map under the
 * column's own name. Whole multi-megabyte values buffered in a JOIN or dedup subquery drove
 * MEMORY_LIMIT_EXCEEDED in prod; outer `alias.Column['key']` accesses are unchanged.
 */
function mapNarrowProjection({
  column,
  keys,
  as = column,
}: {
  column: string;
  keys: readonly string[];
  as?: string;
}): string {
  return mapOfKeyTokens({ column, keyTokens: keys.map((key) => `'${key}'`), as });
}

/** The narrow map of {@link mapNarrowProjection} over SQL key tokens: `'key'` or `{param:String}`. */
function mapOfKeyTokens({
  column,
  keyTokens,
  as = column,
}: {
  column: string;
  keyTokens: readonly string[];
  as?: string;
}): string {
  const entries = keyTokens.map((token) => `${token}, ${column}[${token}]`).join(", ");
  return `map(${entries}) AS ${as}`;
}

/** A map key a narrow projection can carry: a quoted literal or a String query parameter. */
const MAP_KEY_TOKEN = String.raw`'[^'\]\\]+'|\{[A-Za-z_][A-Za-z0-9_]*:String\}`;

/** {@link mapNarrowProjection} for stored_spans `SpanAttributes`, under the join's own name. */
export function spanAttributesNarrowProjection(keys: readonly string[]): string {
  return mapNarrowProjection({ column: "SpanAttributes", keys, as: JOINED_SPAN_ATTRIBUTES });
}

/**
 * Projection of a `Map` column: a map of the keys a query reads when every mention is a plain
 * `Column['key']` or `Column[{param:String}]` access, otherwise the bare column. A generic use
 * (`mapKeys(Column)`, `mapContains(Column, k)`, a computed key) keeps the whole map.
 */
export function narrowMapColumnProjection({
  column,
  expressions,
  as = column,
}: {
  column: string;
  expressions: readonly string[];
  as?: string;
}): string {
  const joined = expressions.join(" ");
  const escaped = column.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const allRefs = joined.match(new RegExp(`(?<!\\w)${escaped}\\b`, "g")) ?? [];
  const keyMatches = [
    ...joined.matchAll(new RegExp(`(?<!\\w)${escaped}\\[(${MAP_KEY_TOKEN})\\]`, "g")),
  ];
  if (keyMatches.length === 0 || keyMatches.length !== allRefs.length) {
    return column;
  }
  const keyTokens = [...new Set(keyMatches.map((match) => match[1]!))];
  return mapOfKeyTokens({ column, keyTokens, as });
}

/**
 * Narrow the `SpanAttributes` entry of a stored_spans column set to a map of the referenced keys,
 * when safe (see {@link narrowMapColumnProjection}); otherwise returns the set unchanged.
 */
export function narrowSpanAttributesColumns({
  columns,
  expressions,
}: {
  columns: ReadonlySet<string>;
  expressions: string[];
}): ReadonlySet<string> {
  if (!columns.has("SpanAttributes")) {
    return columns;
  }
  const projection = narrowMapColumnProjection({
    column: "SpanAttributes",
    expressions: asSpanAttributes(expressions),
    as: JOINED_SPAN_ATTRIBUTES,
  });
  if (projection === "SpanAttributes") return columns;
  const narrowed = new Set(columns);
  narrowed.delete("SpanAttributes");
  narrowed.add(projection);
  return narrowed;
}

/**
 * Extract which evaluation_runs columns are referenced in a set of SQL expressions.
 */
export function extractReferencedEvaluationColumns(expressions: string[]): ReadonlySet<string> {
  const joined = expressions.join(" ");
  const columns = new Set<string>();
  const alias = tableAliases.evaluation_runs;

  for (const col of EVALUATION_SELECTABLE_COLUMNS) {
    const isReferenced = buildColumnPattern(col, alias).test(joined);
    if (isReferenced) columns.add(col);
  }

  return columns;
}

/**
 * Extract which trace_summaries columns are referenced in a set of SQL
 * expressions.
 */
export function extractReferencedTraceColumns(expressions: string[]): ReadonlySet<string> {
  const joined = expressions.join(" ");
  const columns = new Set<string>();
  const alias = tableAliases.trace_summaries;

  for (const col of TRACE_ANALYTICS_COLUMNS) {
    const isReferenced = buildColumnPattern(col, alias).test(joined);
    if (isReferenced) columns.add(col);
  }

  return columns;
}

/**
 * Build a qualified column reference with table alias, under the name the deduped trace read or
 * the span join exposes the column as.
 */
export function qualifiedColumn(esField: string): string {
  const mapping = fieldMappings[esField];
  if (!mapping) {
    return esField;
  }

  const alias = tableAliases[mapping.table];
  const column = mapping.column;

  // If column already starts with a function or is complex, don't prefix
  const isComplex = column.includes("(") || column.includes("[");
  if (isComplex) {
    // For map access, we need to prefix the table alias
    if (column.includes("[")) {
      const parts = column.split("[");
      return `${alias}.${joinedName({ table: mapping.table, column: parts[0]! })}[${parts.slice(1).join("[")}`;
    }
    return column;
  }

  return `${alias}.${joinedName({ table: mapping.table, column })}`;
}

/** The name the deduped trace read or the span join exposes a column under. */
function joinedName({ table, column }: { table: CHTable; column: string }): string {
  if (table === "trace_summaries") return latestVersionKey(column);
  return table === "stored_spans" && column === "SpanAttributes" ? JOINED_SPAN_ATTRIBUTES : column;
}
