/**
 * Metric Translator - Converts ES metric definitions to ClickHouse SQL
 * expressions.
 */

import type {
  AggregationTypes,
  PercentileAggregationTypes,
  PipelineAggregationTypes,
} from "@langwatch/analytics-contract";
import { ValidationError } from "@langwatch/handled-error";

import {
  type CHTable,
  fieldMappings,
  JOINED_SPAN_ATTRIBUTES,
  pickFieldMapping,
  qualifiedColumn,
  tableAliases,
} from "./clickhouse.field-mappings.mapper.ts";

/**
 * The metric keys each category translator below has an expression for.
 */
const METADATA_METRIC_KEYS = [
  "metadata.trace_id",
  "metadata.user_id",
  "metadata.thread_id",
  "metadata.span_type",
] as const;

const PERFORMANCE_METRIC_KEYS = [
  "performance.completion_time",
  "performance.first_token",
  "performance.total_cost",
  "performance.cost_billed",
  "performance.cost_non_billed",
  "performance.prompt_tokens",
  "performance.completion_tokens",
  "performance.total_tokens",
  "performance.cache_read_tokens",
  "performance.cache_write_tokens",
  "performance.reasoning_tokens",
  "performance.total_processed_tokens",
  "performance.tokens_per_second",
  "spans.metrics.prompt_tokens",
  "spans.metrics.completion_tokens",
] as const;

const EVALUATION_METRIC_KEYS = [
  "evaluations.evaluation_score",
  "evaluations.evaluation_pass_rate",
  "evaluations.evaluation_runs",
] as const;

const EVENT_METRIC_KEYS = [
  "events.event_type",
  "events.event_score",
  "events.event_details",
] as const;

const SENTIMENT_METRIC_KEYS = ["sentiment.thumbs_up_down"] as const;

const THREADS_METRIC_KEYS = ["threads.average_duration_per_thread"] as const;

type MetadataMetricKey = (typeof METADATA_METRIC_KEYS)[number];
type PerformanceMetricKey = (typeof PERFORMANCE_METRIC_KEYS)[number];
type EvaluationMetricKey = (typeof EVALUATION_METRIC_KEYS)[number];
type EventMetricKey = (typeof EVENT_METRIC_KEYS)[number];
type SentimentMetricKey = (typeof SENTIMENT_METRIC_KEYS)[number];
type ThreadsMetricKey = (typeof THREADS_METRIC_KEYS)[number];

function memberOf<T extends string>(keys: readonly T[]): (metric: string) => metric is T {
  const set: ReadonlySet<string> = new Set<string>(keys);
  return (metric: string): metric is T => set.has(metric);
}

const isMetadataMetricKey = memberOf(METADATA_METRIC_KEYS);
const isPerformanceMetricKey = memberOf(PERFORMANCE_METRIC_KEYS);
const isEvaluationMetricKey = memberOf(EVALUATION_METRIC_KEYS);
const isEventMetricKey = memberOf(EVENT_METRIC_KEYS);
const isSentimentMetricKey = memberOf(SENTIMENT_METRIC_KEYS);
const isThreadsMetricKey = memberOf(THREADS_METRIC_KEYS);

/**
 * Every metric key the translator can compile: the six category enumerations
 * above plus the directly mapped fields. A key outside this set has no
 * expression, so it is refused rather than compiled into SQL.
 */
export const KNOWN_METRIC_KEYS: ReadonlySet<string> = new Set<string>([
  ...METADATA_METRIC_KEYS,
  ...PERFORMANCE_METRIC_KEYS,
  ...EVALUATION_METRIC_KEYS,
  ...EVENT_METRIC_KEYS,
  ...SENTIMENT_METRIC_KEYS,
  ...THREADS_METRIC_KEYS,
  ...Object.keys(fieldMappings),
]);

function isKnownMetricKey(metric: string): boolean {
  return KNOWN_METRIC_KEYS.has(metric);
}

/**
 * Refuse a metric the translator has no expression for, naming the series the
 * caller sent it in. The rejected text is never echoed back or compiled.
 */
function unknownMetricError(index: number): ValidationError {
  return new ValidationError("Unknown analytics metric", {
    meta: {
      fieldErrors: {
        [`series.${index}.metric`]: ["This metric is not one of the supported analytics metrics."],
      },
    },
  });
}

/**
 * Maximum thread session duration in milliseconds (3 hours).
 */
const MAX_THREAD_SESSION_DURATION_MS = 3 * 60 * 60 * 1000; // 10800000ms = 3 hours

/**
 * SQL for a trace's bundled (non-billed) cost. Prefers the fold-time per-span
 * NonBilledCost column; rows folded before it existed (NULL) fall back to the
 * legacy all-or-nothing langwatch.cost.non_billable boolean. Always non-null.
 */
export function nonBilledCostExpression(ts: string): string {
  return `coalesce(${ts}.NonBilledCost, if(${ts}.Attributes['langwatch.cost.non_billable'] = 'true', ${ts}.TotalCost, 0), 0)`;
}

let metricParamSequence = 0;

/** A parameter name unique in this process; the `m_` prefix keeps it clear of filter params. */
function genMetricParamName(prefix: string): string {
  metricParamSequence += 1;
  return `m_${prefix}_${metricParamSequence.toString(36)}`;
}

/**
 * Result of translating an ES metric to CH SQL
 */
export interface MetricTranslation {
  /** The SELECT expression (e.g., "avg(TotalDurationMs)") */
  selectExpression: string;
  /** Alias for the result column */
  alias: string;
  /** Tables that need to be JOINed */
  requiredJoins: CHTable[];
  /** Parameter values for parameterized queries */
  params: Record<string, unknown>;
  /** Additional GROUP BY expressions if needed */
  groupByExpression?: string;
  /** Whether this metric requires a subquery (e.g., pipeline aggregations) */
  requiresSubquery?: boolean;
  /** Subquery definition if required */
  subquery?: {
    innerSelect: string;
    innerGroupBy: string;
    outerAggregation: string;
    /** For 3-level aggregations (e.g., avg thread duration per user) */
    nestedSubquery?: {
      select: string;
      groupBy: string;
      having?: string;
    };
  };
}

/**
 * Percentile values for aggregation types
 */
export const percentileToPercent: Record<PercentileAggregationTypes, number> = {
  median: 0.5,
  p99: 0.99,
  p95: 0.95,
  p90: 0.9,
};

/**
 * Per-metric opt-in for which percentile aggregate to compile to.
 */
type PercentileMode = "exact" | "tdigest";

function percentileFunctionName(
  mode: PercentileMode,
  shape: "scalar" | "array" | "conditional",
): string {
  switch (shape) {
    case "scalar":
      return mode === "tdigest" ? "quantileTDigest" : "quantileExact";
    case "array":
      return mode === "tdigest" ? "quantileTDigestArray" : "quantileExactArray";
    case "conditional":
      return mode === "tdigest" ? "quantileTDigestIf" : "quantileExactIf";
  }
}

/**
 * Check if aggregation type is a percentile
 */
export function isPercentileAggregation(agg: AggregationTypes): agg is PercentileAggregationTypes {
  return ["median", "p99", "p95", "p90"].includes(agg);
}

/**
 * Get the ClickHouse conditional aggregation function name. Maps ES
 * aggregation names to their CH "*If" counterparts. Special cases:
 */
function getConditionalAggregation(aggregation: AggregationTypes): string {
  switch (aggregation) {
    case "cardinality":
    case "terms":
      return "uniqIf";
    default:
      return `${aggregation}If`;
  }
}

/**
 * Translate a simple numeric aggregation (avg, sum, min, max)
 */
function translateSimpleAggregation({
  columnExpr,
  aggregation,
  alias,
  percentileMode = "exact",
}: {
  columnExpr: string;
  aggregation: AggregationTypes;
  alias: string;
  percentileMode?: PercentileMode;
}): string {
  switch (aggregation) {
    case "avg":
      return `avg(${columnExpr}) AS ${alias}`;
    case "sum":
      // Use COALESCE to return 0 instead of null to match ES behavior
      return `coalesce(sum(${columnExpr}), 0) AS ${alias}`;
    case "min":
      return `min(${columnExpr}) AS ${alias}`;
    case "max":
      return `max(${columnExpr}) AS ${alias}`;
    case "cardinality":
      return `uniq(${columnExpr}) AS ${alias}`;
    case "terms":
      // Terms aggregation in ES counts unique values - use uniq in CH
      return `uniq(${columnExpr}) AS ${alias}`;
    default:
      if (isPercentileAggregation(aggregation)) {
        const percentile = percentileToPercent[aggregation];
        const fn = percentileFunctionName(percentileMode, "scalar");
        return `${fn}(${percentile})(${columnExpr}) AS ${alias}`;
      }
      return `count(${columnExpr}) AS ${alias}`;
  }
}

/**
 * Translate aggregation for array expressions.
 * Uses ClickHouse array functions (arraySum, arrayAvg, etc.)
 * to aggregate values extracted from arrays.
 */
function translateArrayAggregation({
  arrayExpr,
  aggregation,
  alias,
  percentileMode = "exact",
}: {
  arrayExpr: string;
  aggregation: AggregationTypes;
  alias: string;
  percentileMode?: PercentileMode;
}): string {
  switch (aggregation) {
    case "avg":
      // Flatten arrays across rows and compute average
      return `avgArray(${arrayExpr}) AS ${alias}`;
    case "sum":
      // Sum all values from arrays across rows
      return `coalesce(sumArray(${arrayExpr}), 0) AS ${alias}`;
    case "min":
      return `minArray(${arrayExpr}) AS ${alias}`;
    case "max":
      return `maxArray(${arrayExpr}) AS ${alias}`;
    case "cardinality":
      // Count distinct values across all arrays
      return `uniqArray(${arrayExpr}) AS ${alias}`;
    case "terms":
      return `uniqArray(${arrayExpr}) AS ${alias}`;
    default:
      if (isPercentileAggregation(aggregation)) {
        const percentile = percentileToPercent[aggregation];
        const fn = percentileFunctionName(percentileMode, "array");
        return `${fn}(${percentile})(${arrayExpr}) AS ${alias}`;
      }
      // Default to counting array elements
      return `sum(length(${arrayExpr})) AS ${alias}`;
  }
}

/**
 * A thread, user or customer id keyed by its member project. A group project reads several
 * members, and two of them can hold the same id (ADR-177), so a count or a per-entity pipeline
 * keyed on the bare id merged them. Stays `''` when the id is, so the empty-id filters still hold.
 */
export function memberScopedId({
  tenantColumn,
  idColumn,
}: {
  tenantColumn: string;
  idColumn: string;
}): string {
  return `if(${idColumn} = '', '', concat(${tenantColumn}, '/', ${idColumn}))`;
}

/** {@link memberScopedId} over a `trace_summaries` Attributes read. */
export function memberScopedTraceAttribute(attributeKey: string): string {
  const ts = tableAliases.trace_summaries;
  return memberScopedId({
    tenantColumn: `${ts}.TenantId`,
    idColumn: `${ts}.Attributes['${attributeKey}']`,
  });
}

/** Reduce a caller-supplied alias part to characters legal in an identifier. */
function sanitizeAliasPart(value: string): string {
  return value.replace(/[^a-zA-Z0-9]/g, "_");
}

/**
 * Build alias for a metric aggregation.
 */
export function buildMetricAlias({
  index,
  metric,
  aggregation,
  key,
  subkey,
}: {
  index: number;
  metric: string;
  aggregation: AggregationTypes;
  key?: string;
  subkey?: string;
}): string {
  const parts = [index.toString(), sanitizeAliasPart(metric), aggregation];
  if (key) parts.push(sanitizeAliasPart(key));
  if (subkey) parts.push(sanitizeAliasPart(subkey));
  return parts.join("__");
}

/**
 * Translate a metric definition to ClickHouse SQL.
 */
export function translateMetric({
  metric,
  aggregation,
  index,
  key,
  subkey,
  evaluationRows,
}: {
  metric: string;
  aggregation: AggregationTypes;
  index: number;
  key?: string;
  subkey?: string;
  /** A predicate on the joined evaluation row that every evaluation metric also requires. */
  evaluationRows?: string;
}): MetricTranslation {
  if (!isKnownMetricKey(metric)) {
    throw unknownMetricError(index);
  }

  const alias = buildMetricAlias({ index, metric, aggregation, key, subkey });
  const requiredJoins: CHTable[] = [];

  // Handle specific metric categories
  const isMetadataMetric = metric.startsWith("metadata.") && isMetadataMetricKey(metric);
  if (isMetadataMetric) {
    return translateMetadataMetric({ metric, aggregation, alias, requiredJoins });
  }

  const isPerformanceMetric = metric.startsWith("performance.") && isPerformanceMetricKey(metric);
  if (isPerformanceMetric) {
    return translatePerformanceMetric({ metric, aggregation, alias, requiredJoins });
  }

  const isEvaluationMetric = metric.startsWith("evaluations.") && isEvaluationMetricKey(metric);
  if (isEvaluationMetric) {
    return translateEvaluationMetric({
      metric,
      aggregation,
      alias,
      requiredJoins,
      evaluatorId: key,
      evaluationRows,
    });
  }

  const isEventMetric = metric.startsWith("events.") && isEventMetricKey(metric);
  if (isEventMetric) {
    return translateEventMetric({
      metric,
      aggregation,
      alias,
      requiredJoins,
      eventType: key,
      metricKey: subkey,
    });
  }

  const isSentimentMetric = metric.startsWith("sentiment.") && isSentimentMetricKey(metric);
  if (isSentimentMetric) {
    return translateSentimentMetric({ metric, aggregation, alias, requiredJoins });
  }

  const isThreadsMetric = metric.startsWith("threads.") && isThreadsMetricKey(metric);
  if (isThreadsMetric) {
    return translateThreadsMetric({ metric, aggregation, alias, requiredJoins });
  }

  const mapped = translateMappedMetric({ aggregation, alias, metric, requiredJoins });
  if (mapped) return mapped;

  throw unknownMetricError(index);
}

/** The generic path: a metric the field-mapping table already knows a column for. */
function translateMappedMetric({
  aggregation,
  alias,
  metric,
  requiredJoins,
}: {
  aggregation: AggregationTypes;
  alias: string;
  metric: string;
  requiredJoins: CHTable[];
}): MetricTranslation | null {
  const mapping = pickFieldMapping(metric);
  if (!mapping) return null;

  const column = qualifiedColumn(metric);
  if (mapping.table !== "trace_summaries") {
    requiredJoins.push(mapping.table);
  }

  return {
    selectExpression: translateSimpleAggregation({ columnExpr: column, aggregation, alias }),
    alias,
    requiredJoins,
    params: {},
  };
}

/**
 * Translate metadata metrics (trace_id, user_id, thread_id, span_type)
 */
function translateMetadataMetric({
  metric,
  aggregation,
  alias,
  requiredJoins,
}: {
  metric: MetadataMetricKey;
  aggregation: AggregationTypes;
  alias: string;
  requiredJoins: CHTable[];
}): MetricTranslation {
  const ts = tableAliases.trace_summaries;

  switch (metric) {
    case "metadata.trace_id":
      return {
        selectExpression: translateSimpleAggregation({
          columnExpr: `${ts}.TraceId`,
          aggregation,
          alias,
        }),
        alias,
        requiredJoins,
        params: {},
      };

    case "metadata.user_id":
      // For cardinality, filter out empty/null user_ids to match ES terms aggregation behavior
      // and key each id by its member, so a group project counts each member's own
      if (aggregation === "cardinality") {
        return {
          selectExpression: `uniqIf(${memberScopedTraceAttribute("langwatch.user_id")}, ${memberScopedTraceAttribute("langwatch.user_id")} != '') AS ${alias}`,
          alias,
          requiredJoins,
          params: {},
        };
      }
      return {
        selectExpression: translateSimpleAggregation({
          columnExpr: `${ts}.Attributes['langwatch.user_id']`,
          aggregation,
          alias,
        }),
        alias,
        requiredJoins,
        params: {},
      };

    case "metadata.thread_id":
      // For cardinality, filter out empty/null thread_ids to match ES terms aggregation behavior
      // and key each id by its member, so a group project counts each member's own
      if (aggregation === "cardinality") {
        return {
          selectExpression: `uniqIf(${memberScopedTraceAttribute("gen_ai.conversation.id")}, ${memberScopedTraceAttribute("gen_ai.conversation.id")} != '') AS ${alias}`,
          alias,
          requiredJoins,
          params: {},
        };
      }
      return {
        selectExpression: translateSimpleAggregation({
          columnExpr: `${ts}.Attributes['gen_ai.conversation.id']`,
          aggregation,
          alias,
        }),
        alias,
        requiredJoins,
        params: {},
      };

    case "metadata.span_type":
      // Cardinality aggregation translates to uniq(ts.TraceId) which only needs
      // trace_summaries. Joining stored_spans would fan out rows and inflate
      // trace-level SUM metrics (TotalCost, TotalTokens) when combined in the same
      // query. Non-cardinality aggregations (e.g. groupBy) need the JOIN to access
      // span-level SpanType data.
      if (aggregation !== "cardinality") {
        requiredJoins.push("stored_spans");
      }
      return {
        selectExpression: translateSimpleAggregation({
          columnExpr: `${ts}.TraceId`,
          aggregation,
          alias,
        }),
        alias,
        requiredJoins,
        params: {},
      };
  }
}

/**
 * Translate performance metrics
 */
function translatePerformanceMetric({
  metric,
  aggregation,
  alias,
  requiredJoins,
}: {
  metric: PerformanceMetricKey;
  aggregation: AggregationTypes;
  alias: string;
  requiredJoins: CHTable[];
}): MetricTranslation {
  const ts = tableAliases.trace_summaries;
  const ss = tableAliases.stored_spans;
  const perfAgg = (col: string): string =>
    translateSimpleAggregation({ columnExpr: col, aggregation, alias, percentileMode: "tdigest" });

  switch (metric) {
    case "performance.completion_time":
      return {
        selectExpression: perfAgg(`${ts}.TotalDurationMs`),
        alias,
        requiredJoins,
        params: {},
      };

    case "performance.first_token":
      return {
        selectExpression: perfAgg(`${ts}.TimeToFirstTokenMs`),
        alias,
        requiredJoins,
        params: {},
      };

    case "performance.total_cost":
      return {
        selectExpression: perfAgg(`${ts}.TotalCost`),
        alias,
        requiredJoins,
        params: {},
      };

    // Cost actually billed per token: the whole list-price cost minus the
    // bundled (non-billed) portion. NonBilledCost is the fold-time per-span
    // sum; rows folded before that column existed (NULL) fall back to the
    // legacy all-or-nothing langwatch.cost.non_billable boolean.
    case "performance.cost_billed":
      return {
        selectExpression: perfAgg(
          `(coalesce(${ts}.TotalCost, 0) - ${nonBilledCostExpression(ts)})`,
        ),
        alias,
        requiredJoins,
        params: {},
      };

    // Bundled / theoretical cost not billed per token (the list-price value of
    // bundled-subscription usage). The grand total is performance.total_cost.
    case "performance.cost_non_billed":
      return {
        selectExpression: perfAgg(nonBilledCostExpression(ts)),
        alias,
        requiredJoins,
        params: {},
      };

    case "performance.prompt_tokens":
      return {
        selectExpression: perfAgg(`${ts}.TotalPromptTokenCount`),
        alias,
        requiredJoins,
        params: {},
      };

    case "performance.completion_tokens":
      return {
        selectExpression: perfAgg(`${ts}.TotalCompletionTokenCount`),
        alias,
        requiredJoins,
        params: {},
      };

    // Cache + reasoning sums are parked on reserved attribute keys by the fold
    // (they never reach a dedicated column), so read them from the Attributes
    // map at query time — no migration, works on every historical trace. The
    // values are stored as strings; toUInt64OrZero handles missing/empty → 0.
    case "performance.cache_read_tokens":
      return {
        selectExpression: perfAgg(
          `toUInt64OrZero(${ts}.Attributes['langwatch.reserved.cache_read_tokens'])`,
        ),
        alias,
        requiredJoins,
        params: {},
      };

    case "performance.cache_write_tokens":
      return {
        selectExpression: perfAgg(
          `toUInt64OrZero(${ts}.Attributes['langwatch.reserved.cache_creation_tokens'])`,
        ),
        alias,
        requiredJoins,
        params: {},
      };

    case "performance.reasoning_tokens":
      return {
        selectExpression: perfAgg(
          `toUInt64OrZero(${ts}.Attributes['langwatch.reserved.reasoning_tokens'])`,
        ),
        alias,
        requiredJoins,
        params: {},
      };

    // Total tokens the model actually processed = input + output + cache read +
    // cache write. Reasoning is a subset of completion, so it is NOT added again.
    case "performance.total_tokens":
    case "performance.total_processed_tokens":
      return {
        selectExpression: perfAgg(
          `(coalesce(${ts}.TotalPromptTokenCount, 0) + coalesce(${ts}.TotalCompletionTokenCount, 0) + toUInt64OrZero(${ts}.Attributes['langwatch.reserved.cache_read_tokens']) + toUInt64OrZero(${ts}.Attributes['langwatch.reserved.cache_creation_tokens']))`,
        ),
        alias,
        requiredJoins,
        params: {},
      };

    case "performance.tokens_per_second":
      // Uses pre-aggregated TokensPerSecond from trace_summaries.
      // Avoids joining stored_spans and reading SpanAttributes (a Map column
      // that includes large LLM prompt/completion text), which caused OOM.
      return {
        selectExpression: perfAgg(`${ts}.TokensPerSecond`),
        alias,
        requiredJoins,
        params: {},
      };

    case "spans.metrics.prompt_tokens":
      // Span-level prompt tokens (for grouping by span-level attributes like model)
      // Uses canonical OTel name: gen_ai.usage.input_tokens
      requiredJoins.push("stored_spans");
      return {
        selectExpression: perfAgg(
          `toFloat64OrNull(${ss}.${JOINED_SPAN_ATTRIBUTES}['gen_ai.usage.input_tokens'])`,
        ),
        alias,
        requiredJoins,
        params: {},
      };

    case "spans.metrics.completion_tokens":
      // Span-level completion tokens (for grouping by span-level attributes like model)
      // Uses canonical OTel name: gen_ai.usage.output_tokens
      requiredJoins.push("stored_spans");
      return {
        selectExpression: perfAgg(
          `toFloat64OrNull(${ss}.${JOINED_SPAN_ATTRIBUTES}['gen_ai.usage.output_tokens'])`,
        ),
        alias,
        requiredJoins,
        params: {},
      };
  }
}

/**
 * Translate evaluation metrics
 */
function translateEvaluationMetric({
  metric,
  aggregation,
  alias,
  requiredJoins,
  evaluatorId,
  evaluationRows,
}: {
  metric: EvaluationMetricKey;
  aggregation: AggregationTypes;
  alias: string;
  requiredJoins: CHTable[];
  evaluatorId?: string;
  evaluationRows?: string;
}): MetricTranslation {
  requiredJoins.push("evaluation_runs");
  const es = tableAliases.evaluation_runs;

  // Build evaluator filter condition with parameterized query to prevent SQL injection
  const params: Record<string, unknown> = {};
  let evaluatorCondition = "1=1";
  if (evaluatorId) {
    const evalIdParam = genMetricParamName("evaluatorId");
    evaluatorCondition = `${es}.EvaluatorId = {${evalIdParam}:String}`;
    params[evalIdParam] = evaluatorId;
  }
  if (evaluationRows) evaluatorCondition = `${evaluatorCondition} AND ${evaluationRows}`;

  switch (metric) {
    case "evaluations.evaluation_score":
      if (isPercentileAggregation(aggregation)) {
        const percentile = percentileToPercent[aggregation];
        return {
          selectExpression: `quantileExactIf(${percentile})(${es}.Score, ${evaluatorCondition} AND ${es}.Status = 'processed') AS ${alias}`,
          alias,
          requiredJoins,
          params,
        };
      }
      return {
        selectExpression: `${getConditionalAggregation(aggregation)}(${es}.Score, ${evaluatorCondition} AND ${es}.Status = 'processed') AS ${alias}`,
        alias,
        requiredJoins,
        params,
      };

    case "evaluations.evaluation_pass_rate":
      // Calculate pass rate as average of passed (0/1)
      if (isPercentileAggregation(aggregation)) {
        const percentile = percentileToPercent[aggregation];
        return {
          selectExpression: `quantileExactIf(${percentile})(toFloat64(${es}.Passed), ${evaluatorCondition} AND ${es}.Status = 'processed') AS ${alias}`,
          alias,
          requiredJoins,
          params,
        };
      }
      return {
        selectExpression: `${getConditionalAggregation(aggregation)}(toFloat64(${es}.Passed), ${evaluatorCondition} AND ${es}.Status = 'processed') AS ${alias}`,
        alias,
        requiredJoins,
        params,
      };

    case "evaluations.evaluation_runs":
      return {
        selectExpression: `uniqIf(${es}.EvaluationId, ${evaluatorCondition}) AS ${alias}`,
        alias,
        requiredJoins,
        params,
      };
  }
}

/**
 * Translate event metrics (event_type, event_score, event_details)
 */
function translateEventMetric({
  metric,
  aggregation,
  alias,
  requiredJoins,
  eventType,
  metricKey,
}: {
  metric: EventMetricKey;
  aggregation: AggregationTypes;
  alias: string;
  requiredJoins: CHTable[];
  eventType?: string;
  metricKey?: string;
}): MetricTranslation {
  requiredJoins.push("stored_spans");
  const ss = tableAliases.stored_spans;

  switch (metric) {
    case "events.event_type": {
      // Count events of a specific type using parameterized query
      const params: Record<string, unknown> = {};
      let typeCondition: string;

      if (eventType) {
        const eventTypeParam = genMetricParamName("eventType");
        typeCondition = `has(${ss}."Events.Name", {${eventTypeParam}:String})`;
        params[eventTypeParam] = eventType;
      } else {
        typeCondition = `length(${ss}."Events.Name") > 0`;
      }

      return {
        selectExpression: `countIf(${typeCondition}) AS ${alias}`,
        alias,
        requiredJoins,
        params,
      };
    }

    case "events.event_score": {
      // Extract score values from Events.Attributes and apply aggregation
      // Events.Attributes is Array(Map(String, String))
      // Score is stored in 'event.metrics.score' key
      // Use paired arrayFilter to correlate event type with its attributes
      // Using parameterized queries to prevent SQL injection
      const params: Record<string, unknown> = {};
      const scoreKeyParam = genMetricParamName("scoreKey");
      params[scoreKeyParam] = metricKey ?? "event.metrics.score";

      let scoreExtraction: string;

      if (eventType) {
        // Filter to specific event type and extract scores at matching indices
        const eventTypeParam = genMetricParamName("eventType");
        params[eventTypeParam] = eventType;
        scoreExtraction = `arrayFilter(
          x -> x IS NOT NULL,
          arrayMap(
            (n, a) -> if(n = {${eventTypeParam}:String}, toFloat64OrNull(a[{${scoreKeyParam}:String}]), NULL),
            ${ss}."Events.Name",
            ${ss}."Events.Attributes"
          )
        )`;
      } else {
        // Extract all scores
        scoreExtraction = `arrayFilter(
          x -> x IS NOT NULL,
          arrayMap(a -> toFloat64OrNull(a[{${scoreKeyParam}:String}]), ${ss}."Events.Attributes")
        )`;
      }

      // Apply aggregation to the extracted scores array
      const aggExpr = translateArrayAggregation({ arrayExpr: scoreExtraction, aggregation, alias });
      return {
        selectExpression: aggExpr,
        alias,
        requiredJoins,
        params,
      };
    }

    case "events.event_details":
      // ES implementation requires key (event_type) and subkey (event_details.key)
      // and only supports cardinality aggregation. CH implementation not yet complete.
      throw new Error(
        `Metric events.event_details is not yet supported in ClickHouse ` +
          `(aggregation=${aggregation}, metricKey=${metricKey ?? "undefined"})`,
      );
  }
}

/**
 * Translate sentiment metrics.
 */
function translateSentimentMetric({
  metric,
  aggregation,
  alias,
  requiredJoins,
}: {
  metric: SentimentMetricKey;
  aggregation: AggregationTypes;
  alias: string;
  requiredJoins: CHTable[];
}): MetricTranslation {
  const ss = tableAliases.stored_spans;

  switch (metric) {
    case "sentiment.thumbs_up_down": {
      requiredJoins.push("stored_spans");

      const params: Record<string, unknown> = {};
      const eventTypeParam = genMetricParamName("sentimentEventType");
      params[eventTypeParam] = "thumbs_up_down";

      // For cardinality, count traces that have thumbs_up_down events
      if (aggregation === "cardinality") {
        return {
          selectExpression: `countIf(has(${ss}."Events.Name", {${eventTypeParam}:String})) AS ${alias}`,
          alias,
          requiredJoins,
          params,
        };
      }

      // For all other aggregations, extract vote values and aggregate
      const voteKeyParam = genMetricParamName("sentimentVoteKey");
      params[voteKeyParam] = "event.metrics.vote";

      // Extract vote values from Events.Attributes for thumbs_up_down events,
      // convert to float, and filter out NULLs and zeros.
      // Pattern mirrors scoreExtraction in translateEventMetric with an additional
      // zero-exclusion filter matching the ES registry's must_not: { term: { value: 0 } }.
      const voteExtraction = `arrayFilter(
          x -> x IS NOT NULL AND x != 0,
          arrayMap(
            (n, a) -> if(n = {${eventTypeParam}:String}, toFloat64OrNull(a[{${voteKeyParam}:String}]), NULL),
            ${ss}."Events.Name",
            ${ss}."Events.Attributes"
          )
        )`;

      const aggExpr = translateArrayAggregation({ arrayExpr: voteExtraction, aggregation, alias });
      return {
        selectExpression: aggExpr,
        alias,
        requiredJoins,
        params,
      };
    }
  }
}

/**
 * Translate threads metrics (average_duration_per_thread)
 */
function translateThreadsMetric({
  metric,
  alias,
  requiredJoins,
}: {
  metric: ThreadsMetricKey;
  aggregation: AggregationTypes;
  alias: string;
  requiredJoins: CHTable[];
}): MetricTranslation {
  const ts = tableAliases.trace_summaries;

  switch (metric) {
    case "threads.average_duration_per_thread":
      // This requires a subquery: first compute duration per thread, then average
      // Use trace_summaries.OccurredAt which is the trace's execution time
      // (= earliest span start time, matches ES's timestamps.started_at)
      // DateTime64 subtraction returns seconds, multiply by 1000 for milliseconds
      return {
        selectExpression: `avg(thread_duration) AS ${alias}`,
        alias,
        requiredJoins,
        params: {},
        requiresSubquery: true,
        subquery: {
          innerSelect: `${memberScopedTraceAttribute("gen_ai.conversation.id")} AS thread_id, least((max(${ts}.LatestOccurredAt) - min(${ts}.LatestOccurredAt)) * 1000, ${MAX_THREAD_SESSION_DURATION_MS}) AS thread_duration`,
          innerGroupBy: "thread_id",
          outerAggregation: `avg(thread_duration) AS ${alias}`,
        },
      };
  }
}

/**
 * Translate a pipeline aggregation (per-user, per-thread metrics)
 */
export function translatePipelineAggregation({
  metric,
  aggregation,
  pipelineField,
  pipelineAggregation,
  index,
  key,
  subkey,
  evaluationRows,
}: {
  metric: string;
  aggregation: AggregationTypes;
  pipelineField: string;
  pipelineAggregation: PipelineAggregationTypes;
  index: number;
  key?: string;
  subkey?: string;
  evaluationRows?: string;
}): MetricTranslation {
  if (!isKnownMetricKey(metric)) {
    throw unknownMetricError(index);
  }

  const ts = tableAliases.trace_summaries;
  const alias = buildMetricAlias({ index, metric, aggregation, key, subkey });

  // Get the pipeline field expression
  // ES terms aggregation excludes null/missing values, so we just use the column directly
  // and filter out empty values via HAVING clause
  let pipelineColumn: string;
  switch (pipelineField) {
    case "trace_id":
      pipelineColumn = `${ts}.TraceId`;
      break;
    case "user_id":
      pipelineColumn = memberScopedTraceAttribute("langwatch.user_id");
      break;
    case "thread_id":
      pipelineColumn = memberScopedTraceAttribute("gen_ai.conversation.id");
      break;
    case "customer_id":
      pipelineColumn = memberScopedTraceAttribute("langwatch.customer_id");
      break;
    default:
      pipelineColumn = `${ts}.TraceId`;
  }

  // Get the inner metric translation
  const innerMetric = translateMetric({ metric, aggregation, index, key, subkey, evaluationRows });

  // Special handling for threads.average_duration_per_thread with pipeline
  // This requires a 3-level aggregation:
  // 1. Group by (user_id, thread_id), compute thread duration
  // 2. Group by user_id, compute avg thread duration per user
  // 3. Compute avg across users
  if (metric === "threads.average_duration_per_thread" && innerMetric.requiresSubquery) {
    const threadIdCol = memberScopedTraceAttribute("gen_ai.conversation.id");
    // pipelineAggregation is typed as PipelineAggregationTypes (sum/avg/min/max)
    // which matches CH function names directly
    const outerAgg = pipelineAggregation;

    // Build a nested subquery for 3-level aggregation
    // Use trace_summaries.OccurredAt which is set to the trace's execution start time
    // This matches ES's timestamps.started_at at the trace level
    return {
      selectExpression: `${outerAgg}(user_avg_duration) AS ${alias}`,
      alias,
      requiredJoins: innerMetric.requiredJoins,
      params: innerMetric.params,
      requiresSubquery: true,
      subquery: {
        // Inner: compute avg thread duration per user
        innerSelect: `
          pipeline_key,
          avg(thread_duration) AS user_avg_duration
        `,
        innerGroupBy: "pipeline_key",
        outerAggregation: `${outerAgg}(user_avg_duration) AS ${alias}`,
        // Custom nested CTE for thread duration calculation
        nestedSubquery: {
          // Use trace_summaries.OccurredAt (= trace's execution start time)
          // DateTime64 subtraction returns seconds, multiply by 1000 for milliseconds
          // Filter out empty pipeline_key values via HAVING to match ES terms aggregation behavior
          select: `${pipelineColumn} AS pipeline_key, ${threadIdCol} AS thread_id, least((max(${ts}.LatestOccurredAt) - min(${ts}.LatestOccurredAt)) * 1000, ${MAX_THREAD_SESSION_DURATION_MS}) AS thread_duration`,
          groupBy: "pipeline_key, thread_id",
          having: `thread_id IS NOT NULL AND toString(thread_id) != '' AND pipeline_key IS NOT NULL AND toString(pipeline_key) != ''`,
        },
      },
    };
  }

  // If inner metric already requires a subquery (e.g., other nested metrics),
  // we can't nest it in a pipeline aggregation. Return null as a fallback.
  if (innerMetric.requiresSubquery) {
    return {
      selectExpression: `NULL AS ${alias}`,
      alias,
      requiredJoins: innerMetric.requiredJoins,
      params: innerMetric.params,
      requiresSubquery: false, // Don't add to subquery metrics list
    };
  }

  // pipelineAggregation is typed as PipelineAggregationTypes (sum/avg/min/max)
  // which matches CH function names directly
  const outerAgg = pipelineAggregation;

  // Remove alias from selectExpression using regex anchored to end of string
  // Escape special regex characters in alias to prevent injection issues
  const escapedAlias = alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const selectWithoutAlias = innerMetric.selectExpression.replace(
    new RegExp(` AS ${escapedAlias}$`),
    "",
  );

  return {
    selectExpression: `${outerAgg}(inner_value) AS ${alias}`,
    alias,
    requiredJoins: innerMetric.requiredJoins,
    params: innerMetric.params,
    requiresSubquery: true,
    subquery: {
      // Filter out empty pipeline_key values via HAVING to match ES terms aggregation behavior
      innerSelect: `${pipelineColumn} AS pipeline_key, ${selectWithoutAlias} AS inner_value`,
      innerGroupBy: "pipeline_key",
      outerAggregation: `${outerAgg}(inner_value) AS ${alias}`,
    },
  };
}
