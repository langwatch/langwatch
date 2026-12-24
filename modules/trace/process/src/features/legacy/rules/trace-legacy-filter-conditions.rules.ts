import {
  analyticsFilterValueSchema,
  type AnalyticsFilterValue as FilterParam,
  type FilterField,
} from "@langwatch/analytics-contract";
import { tenantSet } from "@langwatch/clickhouse-markers";
import {
  customMetadataKeyCondition,
  customMetadataValueCondition,
  type SpanAnalyticsFloor,
  type SpanAnalyticsSource,
  spanAnalyticsSourceOf,
  STORED_SPANS_SOURCE,
} from "@langwatch/trace-contract";
import { z } from "zod";

/** One filter field's WHERE fragment and the parameters it binds. */
type FilterConditionResult = {
  sql: string;
  params: Record<string, unknown>;
};

/** Cross-cutting options threaded to every condition builder. */
type FilterConditionOptions = {
  /** Bounds `sp.StartTime` to the window in `stored_spans` EXISTS subqueries; empty without one. */
  spanTimeBound?: string;
  /** The same bound on `sa.StartTime`, for `span_analytics` EXISTS subqueries. */
  lightSpanTimeBound?: string;
  /** Where a span type is read; `stored_spans` unless a floor was given. */
  spanAnalytics?: SpanAnalyticsSource;
  /** Whether the statement reads through a proof's fence instead of naming its own tenant. */
  fenced?: boolean;
};

/**
 * How an EXISTS subquery over a side table names its tenant. Fenced (ADR-177), it takes the
 * proof's tenant set and the outer trace's own tenant, so a trace id two members share never
 * matches the other member's row; otherwise the one project the statement binds.
 */
function sideTenantPredicate(alias: string, options?: FilterConditionOptions): string {
  return options?.fenced
    ? `${tenantSet()} AND ${alias}.TenantId = ts.TenantId`
    : `${alias}.TenantId = {tenantId:String}`;
}

/** Traces holding any of the values as a current platform label (specs/trace-labels.feature). */
function platformLabelMembership({
  paramId,
  options,
}: {
  paramId: string;
  options?: FilterConditionOptions;
}): string {
  const tenant = options?.fenced ? tenantSet() : "TenantId = {tenantId:String}";
  return `(ts.TenantId, ts.TraceId) IN (SELECT TenantId, TraceId FROM trace_labels WHERE ${tenant} AND Label IN ({${paramId}_values:Array(String)}) GROUP BY TenantId, TraceId, Label, Source HAVING argMax(Removed, UpdatedAt) = 0)`;
}

/** Builds one field's parameterized condition; `paramId` keeps combined filters' names apart. */
type FilterConditionBuilder = (input: {
  values: string[];
  paramId: string;
  key?: string;
  subkey?: string;
  options?: FilterConditionOptions;
}) => FilterConditionResult;

/** The conditions a whole legacy `filters` document narrows a trace read by. */
export type GenerateFilterConditionsResult = {
  conditions: string[];
  params: Record<string, unknown>;
  hasUnsupportedFilters: boolean;
};

/** Label values that represent pass/fail status rather than classification labels. */
const STATUS_LABEL_VALUES = ["succeeded", "failed"] as const;

/**
 * Factory for evaluator_id EXISTS condition builders. All 5 variants share the same EXISTS
 * subquery template, differing only in the additional WHERE clause. NOTE:
 * evaluation_runs.TraceId is Nullable(String) while trace_summaries.TraceId is String.
 */
function buildEvaluatorExistsCondition(additionalWhere: string): FilterConditionBuilder {
  return ({ values, paramId, options }) => ({
    sql: `EXISTS (
      SELECT 1 FROM evaluation_runs es
      WHERE ${sideTenantPredicate("es", options)}
        AND es.TraceId IS NOT NULL
        AND assumeNotNull(es.TraceId) = ts.TraceId
        AND es.EvaluatorId IN ({${paramId}_values:Array(String)})
        ${additionalWhere}
    )`,
    params: { [`${paramId}_values`]: values },
  });
}

/**
 * A trace with a span of one of these types. The type comes from span_analytics' plain
 * `SpanType` where it is complete, and from the stored_spans map (which a read decompresses
 * whole) before its floor. See specs/analytics/span-type-light-reads.feature.
 */
const spanTypeCondition: FilterConditionBuilder = ({ values, paramId, options }) => {
  const source = options?.spanAnalytics ?? STORED_SPANS_SOURCE;
  const valuesParam = `{${paramId}_values:Array(String)}`;
  const stored = (bound: string) => `EXISTS (
      SELECT 1 FROM stored_spans sp
      WHERE ${sideTenantPredicate("sp", options)}
        AND sp.TraceId = ts.TraceId${options?.spanTimeBound ?? ""}${bound}
        AND sp.SpanAttributes['langwatch.span.type'] IN (${valuesParam})
    )`;
  const light = (bound: string) => `EXISTS (
      SELECT 1 FROM span_analytics sa
      WHERE ${sideTenantPredicate("sa", options)}
        AND sa.TraceId = ts.TraceId${options?.lightSpanTimeBound ?? ""}${bound}
        AND sa.SpanType IN (${valuesParam})
    )`;
  const params: Record<string, unknown> = { [`${paramId}_values`]: values };
  if (source.kind === "stored_spans") return { sql: stored(""), params };
  if (source.kind === "span_analytics") return { sql: light(""), params };
  params[`${paramId}_from`] = source.fromMs;
  const from = `fromUnixTimestamp64Milli({${paramId}_from:Int64})`;
  return {
    sql: `(${light(` AND sa.StartTime >= ${from}`)} OR ${stored(` AND sp.StartTime < ${from}`)})`,
    params,
  };
};

/** Absent, an empty list, or an empty object: none of them narrow anything. */
function isEmptyFilterParams(filterParams: unknown): boolean {
  if (!filterParams) return true;
  if (Array.isArray(filterParams)) return filterParams.length === 0;
  if (typeof filterParams !== "object") return false;

  return Object.keys(filterParams).length === 0;
}

/**
 * ClickHouse WHERE clause builders for filtering traces.
 * Returns null if the filter is not supported in ClickHouse.
 * All builders use parameterized queries for SQL injection safety.
 */
export const clickHouseFilterConditions: Record<FilterField, FilterConditionBuilder | null> = {
  // Topics
  "topics.topics": ({ values, paramId }) => ({
    sql: `ts.TopicId IN ({${paramId}_values:Array(String)})`,
    params: { [`${paramId}_values`]: values },
  }),
  "topics.subtopics": ({ values, paramId }) => ({
    sql: `ts.SubTopicId IN ({${paramId}_values:Array(String)})`,
    params: { [`${paramId}_values`]: values },
  }),

  // Metadata
  "metadata.user_id": ({ values, paramId }) => ({
    sql: `ts.Attributes['langwatch.user_id'] IN ({${paramId}_values:Array(String)})`,
    params: { [`${paramId}_values`]: values },
  }),
  "metadata.thread_id": ({ values, paramId }) => ({
    sql: `ts.Attributes['gen_ai.conversation.id'] IN ({${paramId}_values:Array(String)})`,
    params: { [`${paramId}_values`]: values },
  }),
  "metadata.customer_id": ({ values, paramId }) => ({
    sql: `ts.Attributes['langwatch.customer_id'] IN ({${paramId}_values:Array(String)})`,
    params: { [`${paramId}_values`]: values },
  }),
  "metadata.labels": ({ values, paramId, options }) => ({
    sql: `(hasAny(JSONExtractArrayRaw(ts.Attributes['langwatch.labels']), arrayMap(x -> concat('"', x, '"'), {${paramId}_values:Array(String)})) OR ${platformLabelMembership({ paramId, options })})`,
    params: { [`${paramId}_values`]: values },
  }),
  "metadata.key": ({ values, paramId }) =>
    customMetadataKeyCondition({ values, paramId, alias: "ts" }),
  "metadata.value": ({ values, paramId, key }) =>
    customMetadataValueCondition({ values, paramId, key, alias: "ts" }),
  "metadata.prompt_ids": ({ values, paramId }) => ({
    sql: `hasAny(JSONExtractArrayRaw(ts.Attributes['langwatch.prompt_ids']), arrayMap(x -> concat('"', x, '"'), {${paramId}_values:Array(String)}))`,
    params: { [`${paramId}_values`]: values },
  }),

  // Traces
  // The dropdown maps empty/NULL origin to "application" via ifNull().
  // Apply the same mapping here so the condition matches what the dropdown counted.
  "traces.origin": ({ values, paramId }) => {
    if (values.length === 0) {
      return { sql: "1=0", params: {} };
    }

    return {
      sql: `if(ifNull(ts.Attributes['langwatch.origin'], '') = '', 'application', ts.Attributes['langwatch.origin']) IN ({${paramId}_values:Array(String)})`,
      params: { [`${paramId}_values`]: values },
    };
  },

  "traces.error": ({ values }) => {
    const hasTrue = values.includes("true");
    const hasFalse = values.includes("false");
    if (hasTrue && hasFalse) return { sql: "1=1", params: {} };
    if (hasTrue) return { sql: "ts.ContainsErrorStatus = true", params: {} };
    if (hasFalse) return { sql: "ts.ContainsErrorStatus = false", params: {} };
    return { sql: "1=0", params: {} };
  },
  "traces.name": ({ values, paramId }) => ({
    sql: `ts.TraceName IN ({${paramId}_values:Array(String)})`,
    params: { [`${paramId}_values`]: values },
  }),

  // Spans
  "spans.type": spanTypeCondition,
  "spans.model": ({ values, paramId }) => ({
    sql: `hasAny(ts.Models, {${paramId}_values:Array(String)})`,
    params: { [`${paramId}_values`]: values },
  }),

  // Annotations
  "annotations.hasAnnotation": ({ values }) => {
    const hasTrue = values.includes("true");
    const hasFalse = values.includes("false");
    if (hasTrue && hasFalse) return { sql: "1=1", params: {} };
    if (hasTrue) return { sql: "ts.HasAnnotation = true", params: {} };
    if (hasFalse)
      return {
        sql: "(ts.HasAnnotation = false OR ts.HasAnnotation IS NULL)",
        params: {},
      };
    return { sql: "1=0", params: {} };
  },

  // Evaluations - using evaluation_runs table with EXISTS subquery
  "evaluations.evaluator_id": buildEvaluatorExistsCondition(""),

  "evaluations.evaluator_id.guardrails_only":
    buildEvaluatorExistsCondition("AND es.IsGuardrail = 1"),

  "evaluations.evaluator_id.has_passed": buildEvaluatorExistsCondition("AND es.Passed IS NOT NULL"),

  "evaluations.evaluator_id.has_score": buildEvaluatorExistsCondition("AND es.Score IS NOT NULL"),

  "evaluations.evaluator_id.has_label": buildEvaluatorExistsCondition(
    `AND es.Label IS NOT NULL AND es.Label != '' AND es.Label NOT IN ('${STATUS_LABEL_VALUES.join("', '")}')`,
  ),

  "evaluations.passed": ({ values, paramId, key, options }) => {
    if (!key) return { sql: "1=0", params: {} };
    const passedValues = values.map((v) => (v === "true" || v === "1" ? 1 : 0));
    return {
      sql: `EXISTS (
        SELECT 1 FROM evaluation_runs es
        WHERE ${sideTenantPredicate("es", options)}
          AND es.TraceId IS NOT NULL
          AND assumeNotNull(es.TraceId) = ts.TraceId
          AND es.EvaluatorId = {${paramId}_key:String}
          AND es.Passed IN ({${paramId}_values:Array(UInt8)})
      )`,
      params: {
        [`${paramId}_key`]: key,
        [`${paramId}_values`]: passedValues,
      },
    };
  },

  "evaluations.score": ({ values, paramId, key, options }) => {
    if (!key || values.length < 2) return { sql: "1=0", params: {} };
    const minScore = parseFloat(values[0] ?? "");
    const maxScore = parseFloat(values[1] ?? "");
    // Reject invalid ranges: NaN values or min > max
    const isFiniteRange = Number.isFinite(minScore) && Number.isFinite(maxScore);
    if (!isFiniteRange) {
      return { sql: "1=0", params: {} };
    }
    if (minScore > maxScore) {
      return { sql: "1=0", params: {} };
    }
    return {
      sql: `EXISTS (
        SELECT 1 FROM evaluation_runs es
        WHERE ${sideTenantPredicate("es", options)}
          AND es.TraceId IS NOT NULL
          AND assumeNotNull(es.TraceId) = ts.TraceId
          AND es.EvaluatorId = {${paramId}_key:String}
          AND es.Score >= {${paramId}_min:Float64}
          AND es.Score <= {${paramId}_max:Float64}
      )`,
      params: {
        [`${paramId}_key`]: key,
        [`${paramId}_min`]: minScore,
        [`${paramId}_max`]: maxScore,
      },
    };
  },

  "evaluations.state": ({ values, paramId, key, options }) => {
    if (!key) return { sql: "1=0", params: {} };
    return {
      sql: `EXISTS (
        SELECT 1 FROM evaluation_runs es
        WHERE ${sideTenantPredicate("es", options)}
          AND es.TraceId IS NOT NULL
          AND assumeNotNull(es.TraceId) = ts.TraceId
          AND es.EvaluatorId = {${paramId}_key:String}
          AND es.Status IN ({${paramId}_values:Array(String)})
      )`,
      params: {
        [`${paramId}_key`]: key,
        [`${paramId}_values`]: values,
      },
    };
  },

  "evaluations.label": ({ values, paramId, key, options }) => {
    if (!key) return { sql: "1=0", params: {} };
    return {
      sql: `EXISTS (
        SELECT 1 FROM evaluation_runs es
        WHERE ${sideTenantPredicate("es", options)}
          AND es.TraceId IS NOT NULL
          AND assumeNotNull(es.TraceId) = ts.TraceId
          AND es.EvaluatorId = {${paramId}_key:String}
          AND es.Label IN ({${paramId}_values:Array(String)})
      )`,
      params: {
        [`${paramId}_key`]: key,
        [`${paramId}_values`]: values,
      },
    };
  },

  // Events - using stored_spans table with span attributes
  "events.event_type": ({ values, paramId, options }) => ({
    sql: `EXISTS (
      SELECT 1 FROM stored_spans sp
      WHERE ${sideTenantPredicate("sp", options)}
        AND sp.TraceId = ts.TraceId${options?.spanTimeBound ?? ""}
        AND sp.SpanAttributes['event.type'] IN ({${paramId}_values:Array(String)})
    )`,
    params: { [`${paramId}_values`]: values },
  }),

  "events.metrics.key": ({ values, paramId, key, options }) => {
    if (!key) return { sql: "1=0", params: {} };
    // Build OR conditions for each metric key - these are attribute names, not values
    // Since attribute names are controlled internally, we use them directly
    const metricConditions = values.map(
      (_v, i) => `sp.SpanAttributes[{${paramId}_attrkey_${i}:String}] != ''`,
    );
    const params: Record<string, unknown> = {
      [`${paramId}_key`]: key,
    };
    values.forEach((v, i) => {
      params[`${paramId}_attrkey_${i}`] = `event.metrics.${v}`;
    });
    return {
      sql: `EXISTS (
        SELECT 1 FROM stored_spans sp
        WHERE ${sideTenantPredicate("sp", options)}
          AND sp.TraceId = ts.TraceId${options?.spanTimeBound ?? ""}
          AND sp.SpanAttributes['event.type'] = {${paramId}_key:String}
          AND (${metricConditions.join(" OR ")})
      )`,
      params,
    };
  },

  "events.metrics.value": ({ values, paramId, key, subkey, options }) => {
    if (!key || !subkey || values.length < 2) return { sql: "1=0", params: {} };
    const minValue = parseFloat(values[0] ?? "");
    const maxValue = parseFloat(values[1] ?? "");
    // Reject invalid ranges: NaN values or min > max
    const isFiniteRange = Number.isFinite(minValue) && Number.isFinite(maxValue);
    if (!isFiniteRange) {
      return { sql: "1=0", params: {} };
    }
    if (minValue > maxValue) {
      return { sql: "1=0", params: {} };
    }
    return {
      sql: `EXISTS (
        SELECT 1 FROM stored_spans sp
        WHERE ${sideTenantPredicate("sp", options)}
          AND sp.TraceId = ts.TraceId${options?.spanTimeBound ?? ""}
          AND sp.SpanAttributes['event.type'] = {${paramId}_key:String}
          AND toFloat64OrNull(sp.SpanAttributes[{${paramId}_attrkey:String}]) >= {${paramId}_min:Float64}
          AND toFloat64OrNull(sp.SpanAttributes[{${paramId}_attrkey:String}]) <= {${paramId}_max:Float64}
      )`,
      params: {
        [`${paramId}_key`]: key,
        [`${paramId}_attrkey`]: `event.metrics.${subkey}`,
        [`${paramId}_min`]: minValue,
        [`${paramId}_max`]: maxValue,
      },
    };
  },

  "events.event_details.key": ({ values, paramId, key, options }) => {
    if (!key) return { sql: "1=0", params: {} };
    // Build OR conditions for each detail key
    const detailConditions = values.map(
      (_v, i) => `sp.SpanAttributes[{${paramId}_attrkey_${i}:String}] != ''`,
    );
    const params: Record<string, unknown> = {
      [`${paramId}_key`]: key,
    };
    values.forEach((v, i) => {
      params[`${paramId}_attrkey_${i}`] = `event.details.${v}`;
    });
    return {
      sql: `EXISTS (
        SELECT 1 FROM stored_spans sp
        WHERE ${sideTenantPredicate("sp", options)}
          AND sp.TraceId = ts.TraceId${options?.spanTimeBound ?? ""}
          AND sp.SpanAttributes['event.type'] = {${paramId}_key:String}
          AND (${detailConditions.join(" OR ")})
      )`,
      params,
    };
  },
};

/**
 * Recursively collects ClickHouse WHERE conditions from nested filter
 * parameters, given the field, params, accumulated keys, and counters.
 * @returns Object with conditions array and unsupported filter flag
 */
function collectClickHouseConditions({
  field,
  params,
  keys,
  paramCounter,
  allParams,
  options,
}: {
  field: FilterField;
  params: string[] | Record<string, unknown>;
  keys: string[];
  paramCounter: { value: number };
  allParams: Record<string, unknown>;
  options: FilterConditionOptions;
}): { conditions: string[]; hasUnsupported: boolean } {
  const key = keys[0];
  const subkey = keys[1];
  const conditionBuilder = clickHouseFilterConditions[field];

  // BASE CASE: params is an array of values (leaf node)
  if (Array.isArray(params)) {
    if (params.length === 0) {
      return { conditions: [], hasUnsupported: false };
    }

    if (!conditionBuilder) {
      return { conditions: [], hasUnsupported: true };
    }

    const paramId = `f${paramCounter.value++}`;
    const result = conditionBuilder({ values: params, paramId, key, subkey, options });
    Object.assign(allParams, result.params);

    return { conditions: [result.sql], hasUnsupported: false };
  }

  if (typeof params !== "object" || params === null) {
    return { conditions: [], hasUnsupported: false };
  }

  const nestedConditions: string[] = [];
  let hasUnsupported = false;

  for (const [nextKey, nextValue] of Object.entries(params)) {
    const result = collectClickHouseConditions({
      field,
      params: nextValue as string[] | Record<string, unknown>,
      keys: [...keys, nextKey],
      paramCounter,
      allParams,
      options,
    });

    if (result.hasUnsupported) hasUnsupported = true;
    nestedConditions.push(...result.conditions);
  }

  if (nestedConditions.length === 0) {
    return { conditions: [], hasUnsupported };
  }

  // OR together conditions at this level
  if (nestedConditions.length === 1) {
    return { conditions: nestedConditions, hasUnsupported };
  }

  return {
    conditions: [`(${nestedConditions.join(" OR ")})`],
    hasUnsupported,
  };
}

/**
 * Spans of a trace start around the trace's `OccurredAt`, but a long-running trace can have
 * spans a little outside the dashboard window. Widen the `stored_spans` partition window by
 * this buffer so a matching span near a window edge is never pruned away.
 */
const SPAN_WINDOW_BUFFER_MS = 2 * 24 * 60 * 60 * 1000;

/**
 * Build the SQL fragment + params that bound `sp.StartTime` to the dashboard
 * window (buffered). Returned `sql` is empty when no usable window is given, so
 * callers without a time range keep the previous unbounded behaviour.
 */
function buildSpanTimeBound(timeWindow?: { startDate?: number; endDate?: number }): {
  sql: string;
  lightSql: string;
  startMs: number | undefined;
  params: Record<string, unknown>;
} {
  if (
    !timeWindow ||
    typeof timeWindow.startDate !== "number" ||
    typeof timeWindow.endDate !== "number"
  ) {
    return { sql: "", lightSql: "", startMs: undefined, params: {} };
  }
  const bound = (alias: string) =>
    ` AND ${alias}.StartTime >= fromUnixTimestamp64Milli({spanWindowStart:UInt64}) AND ${alias}.StartTime <= fromUnixTimestamp64Milli({spanWindowEnd:UInt64})`;
  const startMs = Math.max(0, timeWindow.startDate - SPAN_WINDOW_BUFFER_MS);
  return {
    sql: bound("sp"),
    lightSql: bound("sa"),
    startMs,
    params: {
      spanWindowStart: startMs,
      spanWindowEnd: timeWindow.endDate + SPAN_WINDOW_BUFFER_MS,
    },
  };
}

/**
 * @param filters - The filter parameters from the request
 * @param timeWindow - Optional dashboard time window. When provided, span/event
 * @returns Object with conditions array, aggregated params, and unsupported filter flag
 */
export function generateClickHouseFilterConditions(
  filters: Partial<Record<FilterField, FilterParam>>,
  timeWindow?: { startDate?: number; endDate?: number },
  {
    fenced = false,
    spanAnalyticsFloor = null,
  }: { fenced?: boolean; spanAnalyticsFloor?: SpanAnalyticsFloor | null } = {},
): GenerateFilterConditionsResult {
  const conditions: string[] = [];
  const allParams: Record<string, unknown> = {};
  const paramCounter = { value: 0 };
  let hasUnsupportedFilters = false;

  const spanBound = buildSpanTimeBound(timeWindow);
  const options: FilterConditionOptions = {
    spanTimeBound: spanBound.sql,
    lightSpanTimeBound: spanBound.lightSql,
    spanAnalytics: spanAnalyticsSourceOf({
      floor: spanAnalyticsFloor,
      windowStartMs: spanBound.startMs,
    }),
    fenced,
  };
  Object.assign(allParams, spanBound.params);

  for (const [field, filterParams] of Object.entries(filters)) {
    if (isEmptyFilterParams(filterParams)) continue;

    const filterField = field as FilterField;
    const conditionBuilder = clickHouseFilterConditions[filterField];

    if (conditionBuilder === null) {
      // Filter not supported in ClickHouse
      hasUnsupportedFilters = true;
      continue;
    }

    // Use recursive helper to handle any nesting depth
    const result = collectClickHouseConditions({
      field: filterField,
      params: filterParams,
      keys: [],
      paramCounter,
      allParams,
      options,
    });

    if (result.hasUnsupported) hasUnsupportedFilters = true;
    conditions.push(...result.conditions);
  }

  return { conditions, params: allParams, hasUnsupportedFilters };
}

const legacyFiltersSchema = z.record(z.string(), analyticsFilterValueSchema);

/**
 * Parses a legacy `filters` document and answers the conditions it means. The
 * parse travels with the grammar, so no caller holds a second copy of the schema.
 */
export function translateLegacyFilters({
  filters,
  window,
  fenced,
  spanAnalyticsFloor,
}: {
  filters: Readonly<Record<string, unknown>>;
  window?: { startDate?: number; endDate?: number };
  fenced?: boolean;
  /** Where span_analytics is complete; absent or null, span types come from stored_spans. */
  spanAnalyticsFloor?: SpanAnalyticsFloor | null;
}): GenerateFilterConditionsResult {
  return generateClickHouseFilterConditions(legacyFiltersSchema.parse(filters), window, {
    fenced,
    spanAnalyticsFloor,
  });
}
