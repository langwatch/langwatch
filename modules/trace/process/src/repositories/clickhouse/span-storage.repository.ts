import type { Authorization } from "@langwatch/authorization";
import {
  type AuthorizedClickHouse,
  DEFAULT_PARTITION_WINDOW_MS,
  type IdBoundOptions,
  RESOLVER_RECENT_WINDOW_MS,
  type TenantScopedReader,
  tenantScope,
  tenantScopeKey,
  tenantScopeForLatestVersion,
  tenantScopeWithConditions,
  type WindowFallback,
} from "@langwatch/clickhouse-client";
import { EventUtils, SecurityError } from "@langwatch/eventing";
import type { KsuidLayout } from "@langwatch/ksuid";
import { createLogger } from "@langwatch/observability";
import { ATTR_KEYS } from "@langwatch/span-normalisation";
import { nowInstant, toDate } from "@langwatch/time";
import {
  type DerivedTraceEvent,
  type NormalizedAttributes,
  type NormalizedSpan,
  type ElasticSearchEvent,
  type Span,
  type SpanInsertData,
  type SpanResourceInfo,
  type SpanSummaryRow,
  type TraceEventRollup,
  listedTraceKey,
  type OwnedSpan,
} from "@langwatch/trace-contract";

import {
  braidedOwnerOf,
  readsOwnersSpans,
  singleSpanOwnerRead,
} from "../../features/braid/rules/braided-span-owner.rules.ts";
import { mapNormalizedSpansToSpans } from "../../features/legacy/rules/trace-legacy-span-mapping.rules.ts";
import { computeSpanCost } from "../../features/span/rules/trace-span-cost-matching.rules.ts";
import type { TraceClickHouseWriteResolver as ClickHouseClientResolver } from "./clickhouse.trace-member-client.repository.ts";
/**
 * The insert shape of a row whose epoch-millisecond fields are written as
 * `Date`s: the ClickHouse driver serialises a `Date` into a `DateTime64(3)`
 * literal, while the read shape keeps the numbers every caller works in.
 */
type DateWrite<V> = V extends number
  ? Date
  : V extends number | null
    ? Date | null
    : V extends number[]
      ? Date[]
      : V;

type WithDateWrites<T, K extends keyof T> = {
  [P in keyof T]: P extends K ? DateWrite<T[P]> : T[P];
};
import { PLATFORM_DEFAULT_RETENTION_DAYS } from "@langwatch/data-retention-contract";
import { z } from "zod";

import { spanTreeAgentMarksOf } from "../../rules/agent-call-graph.rules.ts";
import {
  AGENT_MARK_ATTRIBUTES_SELECT,
  chNumber,
  chString,
  chStringMap,
  ensureStringRecord,
  fullSpanRowsSchema,
  mapChRowToNormalized,
  serializeAttributes,
} from "./stored-span-row.mapper.ts";

const logger = createLogger("langwatch:app-layer:traces:span-storage-repository");
import {
  SpanStorageRepository,
  type LangwatchSignalBucket,
  type ModelSpanSampleRow,
  type ModelUsageStatsRow,
  type NormalizedSpanByIdParams,
  type OccurredAtHint,
  type PagedOwnedSpans,
  type SpanLangwatchSignalsRow,
  type TraceViewRead,
  type TraceEventRollupParams,
  LANGWATCH_SIGNAL_BUCKETS,
  MAX_DERIVATION_SPANS,
  MAX_EVENT_NAMES_PER_TRACE,
  MAX_LIGHT_SPAN_READ_ROWS,
  MAX_STORED_TRACE_SPAN_ROWS,
  type SingleSpanParams,
  type StoredTraceSpan,
  type TraceSpanCount,
} from "../span-storage.repository.ts";

const TABLE_NAME = "stored_spans" as const;

/**
 * Settings for every `stored_spans` insert. Async deduplication is off, as the pinned server
 * profile has it: the table replaces a repeated span by its key triple, and an insert with it
 * off may share a statement with others waiting for a slot (ADR-187).
 */
const SPAN_INSERT_SETTINGS = {
  async_insert: 1,
  wait_for_async_insert: 1,
  async_insert_deduplicate: 0,
  input_format_json_throw_on_bad_escape_sequence: 0,
} as const;

/** Where a single-trace read is bounded by the stored_spans id index (id-index plan §4). */
const STORED_SPANS_ID_BOUND = "{{idBound:stored_spans.TraceId:traceId}}";

/**
 * Full-span column projection used by every reader that returns `Span[]`. Defined
 * once so a column rename in `stored_spans` lands in one place.
 */
const FULL_SPAN_SELECT = `
  SpanId,
  TraceId,
  TenantId,
  ParentSpanId,
  ParentTraceId,
  ParentIsRemote,
  Sampled,
  toUnixTimestamp64Milli(StartTime) AS StartTimeMs,
  toUnixTimestamp64Milli(EndTime) AS EndTimeMs,
  DurationMs,
  SpanName,
  SpanKind,
  ResourceAttributes,
  SpanAttributes,
  StatusCode,
  StatusMessage,
  ScopeName,
  ScopeVersion,
  Cost,
  NonBilledCost,
  arrayMap(x -> toUnixTimestamp64Milli(x), \`Events.Timestamp\`) AS Events_Timestamp,
  \`Events.Name\` AS Events_Name,
  \`Events.Attributes\` AS Events_Attributes,
  \`Links.TraceId\` AS Links_TraceId,
  \`Links.SpanId\` AS Links_SpanId,
  \`Links.Attributes\` AS Links_Attributes
`;

/**
 * {@link FULL_SPAN_SELECT} minus the `Events.*` / `Links.*` nested columns, for
 * internal derivation consumers that read scalar span/resource attributes and
 * never touch a span's events or links.
 */
const DERIVATION_SPAN_SELECT = `
  SpanId,
  TraceId,
  TenantId,
  ParentSpanId,
  ParentTraceId,
  ParentIsRemote,
  Sampled,
  toUnixTimestamp64Milli(StartTime) AS StartTimeMs,
  toUnixTimestamp64Milli(EndTime) AS EndTimeMs,
  DurationMs,
  SpanName,
  SpanKind,
  ResourceAttributes,
  SpanAttributes,
  StatusCode,
  StatusMessage,
  ScopeName,
  ScopeVersion,
  Cost,
  NonBilledCost
`;

/**
 * Per-query memory ceiling for the single-trace full-attribute reads below.
 */
const SINGLE_TRACE_READ_MAX_MEMORY_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB
const SINGLE_TRACE_READ_SETTINGS = {
  // ClickHouse settings are string-typed over the wire.
  max_memory_usage: String(SINGLE_TRACE_READ_MAX_MEMORY_BYTES),
} as const;

/**
 * Single-span fetches read eagerly: ClickHouse 25.10's lazy `Events.Attributes` read with
 * `max_rows_to_read=1` raised ATTEMPT_TO_READ_AFTER_EOF on intact parts, and an eager read never
 * enters that reader. The tenant, trace and span key prefix keeps the eager read small.
 */
const SINGLE_SPAN_FETCH_SETTINGS = {
  ...SINGLE_TRACE_READ_SETTINGS,
  query_plan_optimize_lazy_materialization: "0",
} as const;

/**
 * Light projection for span tree shape, avoiding heavy nested columns.
 */
const SUMMARY_SPAN_SELECT = `
  SpanId,
  ParentSpanId,
  SpanName,
  DurationMs,
  StatusCode,
  coalesce(
    nullIf(SpanAttributes['langwatch.span.type'], ''),
    SpanAttributes['span.type']
  ) AS SpanType,
  coalesce(
    nullIf(SpanAttributes['gen_ai.tool.name'], ''),
    SpanAttributes['tool_name']
  ) AS ToolName,
  SpanAttributes['request_id'] AS RequestId,
  SpanAttributes['query_source'] AS QuerySource,
  coalesce(
    nullIf(SpanAttributes['tool_use_id'], ''),
    SpanAttributes['gen_ai.tool.call.id']
  ) AS ToolUseId,
  SpanAttributes['gen_ai.request.model'] AS Model,
  SpanAttributes['gen_ai.response.model'] AS ResponseModel,
  SpanAttributes['gen_ai.usage.cost'] AS Cost,
  SpanAttributes['gen_ai.usage.input_tokens'] AS InputTokens,
  SpanAttributes['gen_ai.usage.output_tokens'] AS OutputTokens,
  SpanAttributes['gen_ai.usage.cache_read.input_tokens'] AS CacheReadTokens,
  SpanAttributes['gen_ai.usage.cache_creation.input_tokens'] AS CacheCreationTokens,
  SpanAttributes['gen_ai.usage.cache_creation_1h.input_tokens'] AS CacheCreation1hTokens,
  SpanAttributes['gen_ai.usage.input_chars'] AS InputChars,
  SpanAttributes['gen_ai.usage.audio_seconds'] AS AudioSeconds,
  SpanAttributes['gen_ai.usage.input_audio_tokens'] AS InputAudioTokens,
  SpanAttributes['gen_ai.usage.output_audio_tokens'] AS OutputAudioTokens,
  SpanAttributes['gen_ai.usage.input_image_tokens'] AS InputImageTokens,
  SpanAttributes['gen_ai.usage.output_image_tokens'] AS OutputImageTokens,
  SpanAttributes['langwatch.model.inputCostPerToken'] AS CustomInputRate,
  SpanAttributes['langwatch.model.outputCostPerToken'] AS CustomOutputRate,
  SpanAttributes['langwatch.model.cacheReadCostPerToken'] AS CustomCacheReadRate,
  SpanAttributes['langwatch.model.cacheCreationCostPerToken'] AS CustomCacheCreationRate,
  SpanAttributes['langwatch.model.cacheCreation1hCostPerToken'] AS CustomCacheCreation1hRate,
  SpanAttributes['langwatch.span.cost'] AS LwSpanCost,
  ${AGENT_MARK_ATTRIBUTES_SELECT},
  toUnixTimestamp64Milli(StartTime) AS StartTimeMs,
  toUnixTimestamp64Milli(UpdatedAt) AS UpdatedAtMs
`;

/**
 * Canonical model-name expression: response model wins over request model.
 */
const MODEL_ATTR_SELECT = `coalesce(
    nullIf(SpanAttributes['gen_ai.response.model'], ''),
    SpanAttributes['gen_ai.request.model']
  )`;

/**
 * Candidate trace pool size for model-cost sample read.
 */
const SAMPLE_CANDIDATE_TRACE_POOL = 500;

const numeric = z.union([z.number(), z.string()]);

const modelSpanSampleQueryRowSchema = z.looseObject({
  TraceId: chString,
  SpanId: chString,
  LatestSpanName: chString,
  Model: chString,
  InputTokensRaw: chString,
  PromptTokensRaw: chString,
  OutputTokensRaw: chString,
  CompletionTokensRaw: chString,
  CacheReadTokensRaw: chString,
  CacheCreationTokensRaw: chString,
  CacheCreation1hTokensRaw: chString,
  StartTimeMs: numeric,
});

const modelSpanSampleQueryRowsSchema = z.array(modelSpanSampleQueryRowSchema);

type ModelSpanSampleQueryRow = z.infer<typeof modelSpanSampleQueryRowSchema>;

/** Map-subscript token values arrive as strings ('' when absent). */
function parseTokenCount(...raws: string[]): number | null {
  for (const raw of raws) {
    if (raw === "") continue;
    const num = Number(raw);
    return Number.isFinite(num) ? num : null;
  }
  return null;
}

function mapModelSpanSampleRow(row: ModelSpanSampleQueryRow): ModelSpanSampleRow {
  return {
    traceId: row.TraceId,
    spanId: row.SpanId,
    spanName: row.LatestSpanName,
    model: row.Model,
    // Canonical key first, legacy alias as fallback, same coalesce order
    // as extractMetrics in span.mapper.ts.
    inputTokens: parseTokenCount(row.InputTokensRaw, row.PromptTokensRaw),
    outputTokens: parseTokenCount(row.OutputTokensRaw, row.CompletionTokensRaw),
    cacheReadTokens: parseTokenCount(row.CacheReadTokensRaw),
    cacheCreationTokens: parseTokenCount(row.CacheCreationTokensRaw),
    cacheCreation1hTokens: parseTokenCount(row.CacheCreation1hTokensRaw),
    startTimeMs: Number(row.StartTimeMs),
  };
}

/**
 * IN-tuple dedup subquery body. Renders the inner `SELECT … GROUP BY` that picks
 * the latest version (max UpdatedAt) per spanId. Caller assembles the surrounding
 * `AND (TenantId, TraceId, SpanId, UpdatedAt) IN (…)`.
 */
function dedupInTuple(extraInnerWhere: string): string {
  // ID_BOUND_SKIP: a dedup subquery fragment; its statement carries the marker or its own window.
  return `(TenantId, TraceId, SpanId, UpdatedAt) IN (
    SELECT TenantId, TraceId, SpanId, max(UpdatedAt)
    FROM ${TABLE_NAME}
    WHERE ${tenantScopeForLatestVersion("StartTime")}
      AND TraceId = {traceId:String}
      ${extraInnerWhere}
    GROUP BY TenantId, TraceId, SpanId
  )`;
}

/**
 * One span id's latest versions under braids (ADR-201 §3), one per project holding it: the
 * condition on the outer select, the election fenced by tenants and windows alone. The fence
 * alone names tenants, so the caller keeps the owner's row.
 */
const BRAIDED_SINGLE_SPAN_WHERE = `${tenantScopeWithConditions("StartTime", { traceId: "traceId" })}
  AND TraceId = {traceId:String}
  AND SpanId = {spanId:String}
  ${STORED_SPANS_ID_BOUND}
  AND (TenantId, TraceId, SpanId, UpdatedAt) IN (
    SELECT TenantId, TraceId, SpanId, max(UpdatedAt)
    FROM ${TABLE_NAME}
    WHERE ${tenantScopeForLatestVersion("StartTime")}
      AND TraceId = {traceId:String}
      AND SpanId = {spanId:String}
      ${STORED_SPANS_ID_BOUND}
    GROUP BY TenantId, TraceId, SpanId
  )`;

/** A braided span's events, unrolled on the select that carries the condition. */
const BRAIDED_SPAN_EVENTS_QUERY = `
  SELECT
    SpanId AS event_id,
    TraceId AS trace_id,
    TenantId AS project_id,
    toUnixTimestamp64Milli(event_timestamp) AS started_at,
    event_name AS event_type,
    event_attrs AS attributes
  FROM ${TABLE_NAME}
  ARRAY JOIN
    "Events.Timestamp" AS event_timestamp,
    "Events.Name" AS event_name,
    "Events.Attributes" AS event_attrs
  WHERE ${BRAIDED_SINGLE_SPAN_WHERE}
  ORDER BY event_timestamp DESC
`;

/**
 * A braided page's count and range: each span's latest version under its braid's condition, one
 * per project holding a span id, so an owner span the condition dropped is never counted. The
 * projects counted come back too, so a total reached past the last page is audited (ADR-201 §8).
 */
const BRAIDED_SPAN_RANGE_QUERY = `
  SELECT
    count(DISTINCT TenantId, SpanId) AS Total,
    groupUniqArray(TenantId) AS Tenants,
    toUnixTimestamp64Milli(min(StartTime)) AS FromMs,
    toUnixTimestamp64Milli(max(StartTime)) AS ToMs
  FROM ${TABLE_NAME}
  WHERE ${tenantScopeWithConditions("StartTime", { traceId: "traceId" })}
    AND TraceId = {traceId:String}
    ${STORED_SPANS_ID_BOUND}
    AND ${dedupInTuple(STORED_SPANS_ID_BOUND)}
  HAVING count() > 0
`;

/**
 * The reader's own spans of a trace, counted as the full span read elects them: one per project
 * and span id, so the count can never exceed what that read would return uncut.
 */
const OWN_SPAN_COUNT_QUERY = `
  SELECT count(DISTINCT TenantId, SpanId) AS Total
  FROM ${TABLE_NAME}
  WHERE ${tenantScope("StartTime")}
    AND TraceId = {traceId:String}
    ${STORED_SPANS_ID_BOUND}
`;

/** The outer select's fence: under braids it carries the conditions, beside a bare election. */
function outerScope(braided: boolean): string {
  return braided
    ? tenantScopeWithConditions("StartTime", { traceId: "traceId" })
    : tenantScope("StartTime");
}

/** A braided read selects each row's tenant to name its owner; any other read, nothing more. */
function ownerColumn(braided: boolean, indent: string): string {
  return braided ? `TenantId,\n${indent}` : "";
}

/** The stored row's span kind, carried beside the legacy span shape. */
function kindOf(span: NormalizedSpan | undefined): Pick<OwnedSpan, "kind"> {
  return span === undefined ? {} : { kind: span.kind };
}

/** Spans mapped from full rows; under braids each owner's span names its owner. */
function ownedSpansOf({
  rows,
  authorization,
  braided,
}: {
  rows: Parameters<typeof mapChRowToNormalized>[0][];
  authorization: Authorization;
  braided: boolean;
}): OwnedSpan[] {
  const normalized = rows.map(mapChRowToNormalized);
  const spans = mapNormalizedSpansToSpans(normalized).map((span, index) => ({
    ...span,
    ...kindOf(normalized[index]),
  }));
  if (!braided) return spans;
  return spans.map((span, index) => ({
    ...span,
    ...braidedOwnerOf({ authorization, tenantId: normalized[index]?.tenantId }),
  }));
}

/**
 * {@link dedupInTuple} for a batch of traces — same election, same caveat
 * about which predicates may be pushed into the subquery, `IN` over the page's
 * ids instead of one `TraceId`.
 */
function dedupInTupleForTraceIds(extraInnerWhere: string): string {
  // ID_BOUND_SKIP: a dedup subquery fragment; its statement carries its own window.
  return `(TenantId, TraceId, SpanId, UpdatedAt) IN (
    SELECT TenantId, TraceId, SpanId, max(UpdatedAt)
    FROM ${TABLE_NAME}
    WHERE ${tenantScope("StartTime")}
      AND TraceId IN {traceIds:Array(String)}
      ${extraInnerWhere}
    GROUP BY TenantId, TraceId, SpanId
  )`;
}

/**
 * One row per (tenant, trace, event name) for a page of traces, first-recorded name
 * first. A trace is its tenant and id together: an aggregate's proof fences several
 * tenants that may share a trace id, so every grouping and trim runs per tenant too.
 */
function traceEventRollupQuery(): string {
  const partitionAnd =
    "AND StartTime >= fromUnixTimestamp64Milli({fromMs:Int64}) " +
    "AND StartTime <= fromUnixTimestamp64Milli({toMs:Int64})";

  // ID_BOUND_SKIP: a page rollup, bounded by the page's own time range.
  return `
    SELECT
      TenantId,
      TraceId,
      name,
      nameCount,
      firstTimestamp,
      sum(nameCount) OVER (PARTITION BY TenantId, TraceId) AS totalCount,
      count() OVER (PARTITION BY TenantId, TraceId) AS distinctCount
    FROM (
      SELECT
        TenantId,
        TraceId,
        event_name AS name,
        count() AS nameCount,
        toUnixTimestamp64Milli(min(event_timestamp)) AS firstTimestamp
      FROM (
        SELECT
          TenantId,
          TraceId,
          "Events.Timestamp" AS Events_Timestamp,
          "Events.Name" AS Events_Name
        FROM ${TABLE_NAME}
        WHERE ${tenantScope("StartTime")}
          AND TraceId IN {traceIds:Array(String)}
          AND notEmpty("Events.Name")
          ${partitionAnd}
          AND ${dedupInTupleForTraceIds(partitionAnd)}
      )
      ARRAY JOIN
        Events_Timestamp AS event_timestamp,
        Events_Name AS event_name
      GROUP BY TenantId, TraceId, name
    )
    ORDER BY TenantId ASC, TraceId ASC, firstTimestamp ASC, name ASC
    LIMIT {maxNames:UInt32} BY TenantId, TraceId
  `;
}

/**
 * Gather {@link traceEventRollupQuery}'s flat rows into one rollup per trace,
 * keyed by {@link listedTraceKey} so two tenants holding the same trace id
 * each keep their own rollup.
 */
function toTraceEventRollups(rows: TraceEventRollupRow[]): Record<string, TraceEventRollup> {
  const rollups: Record<string, TraceEventRollup> = {};
  for (const row of rows) {
    const key = listedTraceKey({
      projectId: row.TenantId,
      traceId: row.TraceId,
    });
    const rollup = (rollups[key] ??= {
      names: [],
      totalCount: asNumber(row.totalCount),
      distinctCount: asNumber(row.distinctCount),
    });
    rollup.names.push({
      name: row.name,
      count: asNumber(row.nameCount),
      firstTimestamp: asNumber(row.firstTimestamp),
    });
  }
  return rollups;
}

/**
 * Per-bucket key matchers for LangWatch signals; order must match LANGWATCH_SIGNAL_BUCKETS.
 */
const SIGNAL_BUCKET_PREDICATES: Record<LangwatchSignalBucket, string> = {
  prompt: "arrayExists(k -> startsWith(k, 'langwatch.prompt.'), keys)",
  scenario: "arrayExists(k -> startsWith(k, 'langwatch.scenario.') OR k = 'scenario.run_id', keys)",
  user: "arrayExists(k -> k = 'langwatch.user_id' OR startsWith(k, 'langwatch.user.'), keys)",
  thread:
    "arrayExists(k -> k = 'gen_ai.conversation.id' OR k = 'langgraph.thread_id' OR startsWith(k, 'langwatch.thread.'), keys)",
  evaluation: "arrayExists(k -> startsWith(k, 'langwatch.evaluation'), keys)",
  rag: "arrayExists(k -> startsWith(k, 'langwatch.rag.'), keys)",
  metadata: "arrayExists(k -> startsWith(k, 'langwatch.metadata.'), keys)",
  genai: "arrayExists(k -> startsWith(k, 'gen_ai.'), keys)",
};

const spanSummaryQueryRowSchema = z.looseObject({
  TenantId: chString.optional(),
  SpanId: chString,
  ParentSpanId: chString.nullable(),
  SpanName: chString,
  DurationMs: chNumber,
  StatusCode: chNumber.nullable(),
  SpanType: chString,
  // Semconv `gen_ai.tool.name` first, claude's bare `tool_name` second —
  // whichever the emitter used, the waterfall can label the tool row.
  ToolName: chString,
  // Claude joins: request_id ties llm_request spans to their api_* logs,
  // query_source scopes positional prompt pairing, tool_use_id ties tool
  // spans to tool_decision/tool_result logs. Server-side only.
  RequestId: chString,
  QuerySource: chString,
  ToolUseId: chString,
  Model: chString,
  ResponseModel: chString,
  // `SpanAttributes[...]` materialises as the raw map value; ClickHouse
  // Map values are typed `String`, so each numeric attribute arrives as
  // a stringified number (or "" when absent). Parsed in the mapper.
  Cost: chString,
  InputTokens: chString,
  OutputTokens: chString,
  CacheReadTokens: chString,
  CacheCreationTokens: chString,
  CacheCreation1hTokens: chString,
  InputChars: chString,
  AudioSeconds: chString,
  InputAudioTokens: chString,
  OutputAudioTokens: chString,
  InputImageTokens: chString,
  OutputImageTokens: chString,
  CustomInputRate: chString,
  CustomOutputRate: chString,
  CustomCacheReadRate: chString,
  CustomCacheCreationRate: chString,
  CustomCacheCreation1hRate: chString,
  LwSpanCost: chString,
  AgentAttributes: chStringMap.optional(),
  AgentSpanKind: chNumber.optional(),
  StartTimeMs: chNumber,
  UpdatedAtMs: chNumber,
});

const spanSummaryQueryRowsSchema = z.array(spanSummaryQueryRowSchema);

export type SpanSummaryQueryRow = z.infer<typeof spanSummaryQueryRowSchema>;

/** "" → null, malformed → null, otherwise the parsed number. */
function parseAttrNumber(raw: string): number | null {
  if (!raw) return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

/**
 * An empty ClickHouse column means the span never reported the quantity, and
 * the cost cascade must not read it as a zero it can price.
 */
function toReportedValue(value: string | null | undefined): string | undefined {
  return value || undefined;
}

/**
 * The span's cost from its own tokens and rates.
 */
function computeSummaryRowCost({
  row,
  inputTokens,
  outputTokens,
}: {
  row: SpanSummaryQueryRow;
  inputTokens: number | null;
  outputTokens: number | null;
}): number {
  return computeSpanCost({
    attrs: {
      [ATTR_KEYS.GEN_AI_RESPONSE_MODEL]: toReportedValue(row.ResponseModel),
      [ATTR_KEYS.GEN_AI_REQUEST_MODEL]: toReportedValue(row.Model),
      [ATTR_KEYS.GEN_AI_USAGE_CACHE_READ_INPUT_TOKENS]: toReportedValue(row.CacheReadTokens),
      [ATTR_KEYS.GEN_AI_USAGE_CACHE_CREATION_INPUT_TOKENS]: toReportedValue(
        row.CacheCreationTokens,
      ),
      [ATTR_KEYS.GEN_AI_USAGE_CACHE_CREATION_1H_INPUT_TOKENS]: toReportedValue(
        row.CacheCreation1hTokens,
      ),
      [ATTR_KEYS.GEN_AI_USAGE_INPUT_CHARS]: toReportedValue(row.InputChars),
      [ATTR_KEYS.GEN_AI_USAGE_AUDIO_SECONDS]: toReportedValue(row.AudioSeconds),
      [ATTR_KEYS.GEN_AI_USAGE_INPUT_AUDIO_TOKENS]: toReportedValue(row.InputAudioTokens),
      [ATTR_KEYS.GEN_AI_USAGE_OUTPUT_AUDIO_TOKENS]: toReportedValue(row.OutputAudioTokens),
      [ATTR_KEYS.GEN_AI_USAGE_INPUT_IMAGE_TOKENS]: toReportedValue(row.InputImageTokens),
      [ATTR_KEYS.GEN_AI_USAGE_OUTPUT_IMAGE_TOKENS]: toReportedValue(row.OutputImageTokens),
      [ATTR_KEYS.LANGWATCH_MODEL_INPUT_COST_PER_TOKEN]: toReportedValue(row.CustomInputRate),
      [ATTR_KEYS.LANGWATCH_MODEL_OUTPUT_COST_PER_TOKEN]: toReportedValue(row.CustomOutputRate),
      [ATTR_KEYS.LANGWATCH_MODEL_CACHE_READ_COST_PER_TOKEN]: toReportedValue(
        row.CustomCacheReadRate,
      ),
      [ATTR_KEYS.LANGWATCH_MODEL_CACHE_CREATION_COST_PER_TOKEN]: toReportedValue(
        row.CustomCacheCreationRate,
      ),
      [ATTR_KEYS.LANGWATCH_MODEL_CACHE_CREATION_1H_COST_PER_TOKEN]: toReportedValue(
        row.CustomCacheCreation1hRate,
      ),
      [ATTR_KEYS.LANGWATCH_SPAN_COST]: toReportedValue(row.LwSpanCost),
    } as NormalizedAttributes,
    model: row.ResponseModel || toReportedValue(row.Model),
    promptTokens: inputTokens,
    completionTokens: outputTokens,
  });
}

const eventRowSchema = z.looseObject({
  event_id: chString,
  trace_id: chString,
  project_id: chString,
  started_at: numeric,
  event_type: chString,
  attributes: chStringMap,
});

const eventRowsSchema = z.array(eventRowSchema);

type EventRow = z.infer<typeof eventRowSchema>;

const traceEventRowSchema = z.looseObject({
  TenantId: chString.optional(),
  SpanId: chString,
  timestampMs: numeric,
  name: chString,
  attributes: chStringMap,
});

const traceEventRowsSchema = z.array(traceEventRowSchema);

const traceEventRollupRowSchema = z.looseObject({
  TenantId: chString,
  TraceId: chString,
  name: chString,
  nameCount: numeric,
  firstTimestamp: numeric,
  totalCount: numeric,
  distinctCount: numeric,
});

const traceEventRollupRowsSchema = z.array(traceEventRollupRowSchema);

type TraceEventRollupRow = z.infer<typeof traceEventRollupRowSchema>;

const resourceInfoRowSchema = z.looseObject({
  TenantId: chString.optional(),
  SpanId: chString,
  ParentSpanId: chString.nullable(),
  StartTimeMs: chNumber,
  ResourceAttributes: chStringMap,
  ScopeName: chString.nullable(),
  ScopeVersion: chString.nullable(),
});

const resourceInfoRowsSchema = z.array(resourceInfoRowSchema);

const occurredAtRowSchema = z.looseObject({ occurredAtMs: numeric.nullable() });

const occurredAtRowsSchema = z.array(occurredAtRowSchema);

const signalsRowSchema = z.looseObject({
  TenantId: chString.optional(),
  SpanId: chString,
  Signals: z.array(chString),
});

const signalsRowsSchema = z.array(signalsRowSchema);

/** A trace's distinct span count, the StartTime range its spans lie in (epoch ms), and, under
 * braids, the projects the count holds spans of. */
const spanRangeRowsSchema = z.array(
  z.looseObject({
    Total: numeric,
    FromMs: numeric,
    ToMs: numeric,
    Tenants: z.array(chString).optional(),
  }),
);

const spanCountRowsSchema = z.array(
  z.looseObject({
    Total: numeric,
    Tenants: z.array(chString).optional(),
  }),
);

const modelUsageRowSchema = z.looseObject({
  Model: chString,
  SpanCount: numeric,
  LastSeenMs: numeric,
});

const modelUsageRowsSchema = z.array(modelUsageRowSchema);

/** The fence a read ran under, for a log line that used to name the tenant. */
function scopeOf(authorization: Authorization): string {
  return tenantScopeKey({ authorization, reads: "traces" });
}

/** JSONEachRow renders 64-bit integers as strings; narrow both back to number. */
function asNumber(value: string | number): number {
  return typeof value === "string" ? parseInt(value, 10) : value;
}

function mapEventRow(row: EventRow): ElasticSearchEvent {
  const startedAt =
    typeof row.started_at === "string" ? parseInt(row.started_at, 10) : row.started_at;

  const metrics: { key: string; value: number }[] = [];
  const eventDetails: { key: string; value: string }[] = [];

  for (const [key, value] of Object.entries(row.attributes)) {
    const isMetricKey =
      key === "vote" ||
      key === "score" ||
      key.startsWith("metrics.") ||
      key.startsWith("event.metrics.");
    if (isMetricKey) {
      const metricKey = key.replace(/^(event\.)?metrics\./, "");
      metrics.push({ key: metricKey, value: parseFloat(value) || 0 });
    } else {
      eventDetails.push({ key, value });
    }
  }

  return {
    event_id: row.event_id,
    event_type: row.event_type,
    project_id: row.project_id,
    trace_id: row.trace_id,
    timestamps: {
      started_at: startedAt,
      inserted_at: startedAt,
      updated_at: startedAt,
    },
    metrics,
    event_details: eventDetails,
  };
}

/**
 * Matches strings that look like decimal numbers (including scientific notation).
 * Rejects hex (0x), octal (0o), and binary (0b) literals that Number() silently accepts.
 */
type ClickHouseSpanWriteRecord = WithDateWrites<
  ClickHouseSpanRecord,
  "StartTime" | "EndTime" | "Events.Timestamp" | "CreatedAt" | "UpdatedAt"
>;

interface ClickHouseSpanRecord {
  ProjectionId: string;
  TenantId: string;
  TraceId: string;
  SpanId: string;
  ParentSpanId: string | null;
  ParentTraceId: string | null;
  ParentIsRemote: boolean | null;
  Sampled: boolean;
  StartTime: number;
  EndTime: number;
  DurationMs: number;
  SpanName: string;
  SpanKind: number;
  ServiceName: string;
  ResourceAttributes: Record<string, string>;
  SpanAttributes: Record<string, string>;
  StatusCode: number | null;
  StatusMessage: string | null;
  ScopeName: string;
  ScopeVersion: string | null;
  "Events.Timestamp": number[];
  "Events.Name": string[];
  "Events.Attributes": Record<string, string>[];
  "Links.TraceId": string[];
  "Links.SpanId": string[];
  "Links.Attributes": Record<string, string>[];
  DroppedAttributesCount: 0;
  DroppedEventsCount: 0;
  DroppedLinksCount: 0;
  Cost: number | null;
  NonBilledCost: number | null;
  CreatedAt: number;
  UpdatedAt: number;
  _retention_days: number;
  /** KSUID byte layout of ProjectionId; NULL on rows written before goose 00130. */
  IdLayout: KsuidLayout | null;
}

/** The columns {@link SpanStorageClickHouseRepository.findStoredSpansByTraceId} selects. */
const storedSpanRowSchema = z.looseObject({
  SpanId: chString,
  TraceId: chString,
  ParentSpanId: chString.nullable(),
  SpanName: chString,
  SpanAttributes: chStringMap,
  StartTimeMs: chNumber,
  EndTimeMs: chNumber,
  DurationMs: chNumber,
  StatusCode: chNumber.nullable(),
  StatusMessage: chString.nullable(),
});

const storedSpanRowsSchema = z.array(storedSpanRowSchema);

function storedTraceSpanOf(row: z.infer<typeof storedSpanRowSchema>): StoredTraceSpan {
  return {
    spanId: row.SpanId,
    traceId: row.TraceId,
    parentSpanId: row.ParentSpanId,
    name: row.SpanName,
    spanAttributes: ensureStringRecord(row.SpanAttributes),
    startTimeUnixMs: row.StartTimeMs,
    endTimeUnixMs: row.EndTimeMs,
    durationMs: row.DurationMs,
    statusCode: row.StatusCode,
    statusMessage: row.StatusMessage,
  };
}

/**
 * Writes resolve the tenant's own client by the span's tenant id, the way the
 * projection hands it over. Reads never name a tenant: they go through the
 * authorized client, which fences every statement by the proof (ADR-177 block C).
 */
export class SpanStorageClickHouseRepository implements SpanStorageRepository {
  static create(deps: {
    resolveClient: ClickHouseClientResolver;
    clickhouse: AuthorizedClickHouse;
  }): SpanStorageClickHouseRepository {
    return new SpanStorageClickHouseRepository(deps);
  }

  constructor(
    private readonly deps: {
      resolveClient: ClickHouseClientResolver;
      clickhouse: AuthorizedClickHouse;
    },
  ) {}

  private reader(authorization: Authorization): TenantScopedReader {
    return this.deps.clickhouse.as(authorization, { reads: "traces" });
  }

  /** The trace view's reader: braided owner spans under their conditions (ADR-201 §5). */
  private spanReader(authorization: Authorization): TenantScopedReader {
    return this.deps.clickhouse.as(authorization, { reads: "spans" });
  }

  private readerOf(authorization: Authorization, braided: boolean): TenantScopedReader {
    return braided ? this.spanReader(authorization) : this.reader(authorization);
  }

  async insertSpan(span: SpanInsertData): Promise<void> {
    EventUtils.validateTenantId(
      { tenantId: span.tenantId },
      "SpanStorageClickHouseRepository.insertSpan",
    );

    try {
      const client = await this.deps.resolveClient(span.tenantId);
      const record = this.toClickHouseRecord(span);
      await client.insert({
        table: TABLE_NAME,
        values: [record],
        format: "JSONEachRow",
        clickhouse_settings: SPAN_INSERT_SETTINGS,
      });
    } catch (error) {
      logger.warn(
        {
          tenantId: span.tenantId,
          spanId: span.spanId,
          traceId: span.traceId,
          error,
        },
        "Failed to insert span into ClickHouse",
      );
      throw error;
    }
  }

  async insertSpans(spans: SpanInsertData[]): Promise<void> {
    if (spans.length === 0) return;

    for (const span of spans) {
      EventUtils.validateTenantId(
        { tenantId: span.tenantId },
        "SpanStorageClickHouseRepository.insertSpans",
      );
    }

    // Enforce that a single bulk insert only writes spans for one tenant —
    // the client is resolved once from the first span's tenantId, so mixed
    // batches would silently route another tenant's data through the wrong
    // (possibly private) ClickHouse instance.
    const tenantId = spans[0]!.tenantId;
    for (const span of spans) {
      if (span.tenantId !== tenantId) {
        throw new SecurityError({
          operation: "SpanStorageClickHouseRepository.insertSpans",
          message: "all spans in a single batch must share the same tenantId",
          tenantId,
          context: { mismatchedTenantId: span.tenantId },
        });
      }
    }

    try {
      const client = await this.deps.resolveClient(tenantId);
      const records = spans.map((span) => this.toClickHouseRecord(span));
      await client.insert({
        table: TABLE_NAME,
        values: records,
        format: "JSONEachRow",
        clickhouse_settings: SPAN_INSERT_SETTINGS,
      });
    } catch (error) {
      logger.warn(
        {
          count: spans.length,
          error,
        },
        "Failed to bulk insert spans into ClickHouse",
      );
      throw error;
    }
  }

  async findSpansByTraceId({
    authorization,
    traceId,
    limit,
    occurredAtMs,
    reads,
  }: {
    authorization: Authorization;
    traceId: string;
    limit?: number;
  } & OccurredAtHint &
    TraceViewRead): Promise<OwnedSpan[]> {
    // Hard ceiling, applied unconditionally: a leaked trace_id with a huge span
    // count can never load the pipeline through this path, regardless of caller.
    const effectiveLimit = SpanStorageRepository.clampSpanReadLimit(limit);
    const braided = readsOwnersSpans({ authorization, reads });

    try {
      return await this.readTraceSpans<OwnedSpan[]>(
        { authorization, traceId, occurredAtMs },
        async (idBound) => {
          const client = this.readerOf(authorization, braided);
          const result = await client.query({
            query: `
              SELECT ${FULL_SPAN_SELECT}
              FROM ${TABLE_NAME}
              WHERE ${outerScope(braided)}
                AND TraceId = {traceId:String}
                ${STORED_SPANS_ID_BOUND}
                AND ${dedupInTuple(STORED_SPANS_ID_BOUND)}
              ORDER BY StartTimeMs ASC
              LIMIT {limit:UInt32}
            `,
            query_params: {
              traceId,
              limit: effectiveLimit,
            },
            clickhouse_settings: SINGLE_TRACE_READ_SETTINGS,
            format: "JSONEachRow",
            idBound,
          });

          const rows = fullSpanRowsSchema.parse(await result.json());
          return ownedSpansOf({ rows, authorization, braided });
        },
      );
    } catch (error) {
      logger.warn(
        {
          scope: scopeOf(authorization),
          traceId,
          error,
        },
        "Failed to get spans by trace ID from ClickHouse",
      );
      throw error;
    }
  }

  async findNormalizedSpansByTraceId({
    authorization,
    traceId,
    limit,
    occurredAtMs,
    reads,
  }: {
    authorization: Authorization;
    traceId: string;
    limit?: number;
  } & OccurredAtHint &
    TraceViewRead): Promise<NormalizedSpan[]> {
    // Hard ceiling so even a leaked trace_id can never load the pipeline.
    const effectiveLimit = SpanStorageRepository.clampSpanReadLimit(limit);
    const braided = readsOwnersSpans({ authorization, reads });

    // The ±window hint prunes partitions on the happy path; the empty-result
    // fallback covers a stale/wrong hint. The window (±2 days) dwarfs any real
    // trace duration, so a derivation read can't realistically split across it.
    try {
      return await this.readTraceSpans<NormalizedSpan[]>(
        { authorization, traceId, occurredAtMs },
        async (idBound) => {
          const client = this.readerOf(authorization, braided);
          const result = await client.query({
            query: `
              SELECT ${FULL_SPAN_SELECT}
              FROM ${TABLE_NAME}
              WHERE ${outerScope(braided)}
                AND TraceId = {traceId:String}
                ${STORED_SPANS_ID_BOUND}
                AND ${dedupInTuple(STORED_SPANS_ID_BOUND)}
              ORDER BY StartTimeMs ASC
              LIMIT {limit:UInt32}
            `,
            query_params: {
              traceId,
              limit: effectiveLimit,
            },
            clickhouse_settings: SINGLE_TRACE_READ_SETTINGS,
            format: "JSONEachRow",
            idBound,
          });

          const rows = fullSpanRowsSchema.parse(await result.json());
          return rows.map(mapChRowToNormalized);
        },
      );
    } catch (error) {
      logger.warn(
        {
          scope: scopeOf(authorization),
          traceId,
          error,
        },
        "Failed to get normalized spans by trace ID from ClickHouse",
      );
      throw error;
    }
  }

  /** A trace's spans with their attributes as stored, unparsed (the prompt playground's read). */
  async findStoredSpansByTraceId({
    authorization,
    traceId,
    limit,
    occurredAtMs,
  }: {
    authorization: Authorization;
    traceId: string;
    limit?: number;
  } & OccurredAtHint): Promise<StoredTraceSpan[]> {
    const effectiveLimit = SpanStorageRepository.clampSpanReadLimit(limit, {
      max: MAX_STORED_TRACE_SPAN_ROWS,
    });

    try {
      return await this.readTraceSpans<StoredTraceSpan[]>(
        { authorization, traceId, occurredAtMs },
        async (idBound) => {
          const client = this.reader(authorization);
          const result = await client.query({
            query: `
              SELECT
                SpanId,
                TraceId,
                ParentSpanId,
                SpanName,
                SpanAttributes,
                toUnixTimestamp64Milli(StartTime) AS StartTimeMs,
                toUnixTimestamp64Milli(EndTime) AS EndTimeMs,
                DurationMs,
                StatusCode,
                StatusMessage
              FROM ${TABLE_NAME}
              WHERE ${tenantScope("StartTime")}
                AND TraceId = {traceId:String}
                ${STORED_SPANS_ID_BOUND}
                AND ${dedupInTuple(STORED_SPANS_ID_BOUND)}
              ORDER BY StartTimeMs ASC
              LIMIT {limit:UInt32}
            `,
            query_params: {
              traceId,
              limit: effectiveLimit,
            },
            clickhouse_settings: SINGLE_TRACE_READ_SETTINGS,
            format: "JSONEachRow",
            idBound,
          });

          return storedSpanRowsSchema.parse(await result.json()).map(storedTraceSpanOf);
        },
      );
    } catch (error) {
      logger.warn(
        {
          scope: scopeOf(authorization),
          traceId,
          error,
        },
        "Failed to find stored spans by trace ID from ClickHouse",
      );
      throw error;
    }
  }

  async findSpanByIds({
    authorization,
    traceId,
    spanId,
    ownerProjectId,
    occurredAtMs,
  }: SingleSpanParams): Promise<Span | null> {
    try {
      return await this.readTraceSpans<Span | null>(
        { authorization, traceId, occurredAtMs },
        async (idBound) => {
          const row = await this.fetchNormalizedSpanRow({
            authorization,
            traceId,
            spanId,
            ownerProjectId,
            idBound,
          });
          if (row === null) return null;
          const [span] = mapNormalizedSpansToSpans([row]);
          return span ?? null;
        },
      );
    } catch (error) {
      logger.warn(
        {
          scope: scopeOf(authorization),
          traceId,
          spanId,
          error,
        },
        "Failed to get span by ids from ClickHouse",
      );
      throw error;
    }
  }

  /** One whole span as stored, unresolved, for a read that resolves its body under its owner. */
  async findNormalizedSpanByIds({
    authorization,
    traceId,
    spanId,
    ownerProjectId,
    occurredAtMs,
  }: SingleSpanParams): Promise<NormalizedSpan | null> {
    return this.readTraceSpans<NormalizedSpan | null>(
      { authorization, traceId, occurredAtMs },
      (idBound) =>
        this.fetchNormalizedSpanRow({ authorization, traceId, spanId, ownerProjectId, idBound }),
    );
  }

  /**
   * Windowed read for derivation consumers; miss is expected and cheap to retry.
   */
  async findNormalizedSpanById({
    authorization,
    traceId,
    spanId,
    occurredAtMs,
  }: NormalizedSpanByIdParams): Promise<NormalizedSpan | null> {
    try {
      return await this.fetchNormalizedSpanRow({
        authorization,
        traceId,
        spanId,
        idBound: { occurredAtHint: occurredAtMs ?? null, fallback: "none" },
        // Derivation consumers lift scalar attributes only; the nested
        // Events/Links columns are both unused here and the source of the
        // `Attempt to read after eof` failures this read retries on.
        select: DERIVATION_SPAN_SELECT,
      });
    } catch (error) {
      logger.warn(
        {
          scope: scopeOf(authorization),
          traceId,
          spanId,
          error,
        },
        "Failed to get normalized span by id from ClickHouse",
      );
      throw error;
    }
  }

  /**
   * Single-span fetch via LazilyRead optimization to defer heavy columns.
   */
  private async fetchNormalizedSpanRow({
    authorization,
    traceId,
    spanId,
    idBound,
    select = FULL_SPAN_SELECT,
    ownerProjectId,
  }: {
    authorization: Authorization;
    traceId: string;
    spanId: string;
    idBound: IdBoundOptions;
    select?: string;
    ownerProjectId?: string | undefined;
  }): Promise<NormalizedSpan | null> {
    const ownerRead = singleSpanOwnerRead({ authorization, ownerProjectId });
    if (ownerRead.kind === "unreadable") return null;
    if (ownerRead.kind === "braided") {
      const braided = await this.spanReader(authorization).query({
        query: `
          SELECT ${select}
          FROM ${TABLE_NAME}
          WHERE ${BRAIDED_SINGLE_SPAN_WHERE}
        `,
        query_params: { traceId, spanId },
        clickhouse_settings: SINGLE_SPAN_FETCH_SETTINGS,
        format: "JSONEachRow",
        idBound,
      });
      const row = fullSpanRowsSchema
        .parse(await braided.json())
        .find((candidate) => candidate.TenantId === ownerRead.ownerProjectId);
      return row === undefined ? null : mapChRowToNormalized(row);
    }
    const client = this.reader(authorization);
    const result = await client.query({
      query: `
        SELECT ${select}
        FROM ${TABLE_NAME}
        WHERE ${tenantScope("StartTime")}
          AND TraceId = {traceId:String}
          AND SpanId = {spanId:String}
          ${STORED_SPANS_ID_BOUND}
        ORDER BY UpdatedAt DESC
        LIMIT 1
      `,
      query_params: { traceId, spanId },
      clickhouse_settings: SINGLE_SPAN_FETCH_SETTINGS,
      format: "JSONEachRow",
      idBound,
    });

    const rows = fullSpanRowsSchema.parse(await result.json());
    if (rows.length === 0) return null;
    return mapChRowToNormalized(rows[0]!);
  }

  async findSpanResourcesByTraceId({
    authorization,
    traceId,
    occurredAtMs,
    reads,
  }: {
    authorization: Authorization;
    traceId: string;
  } & OccurredAtHint &
    TraceViewRead): Promise<SpanResourceInfo[]> {
    const braided = readsOwnersSpans({ authorization, reads });
    return this.readTraceSpans<SpanResourceInfo[]>(
      { authorization, traceId, occurredAtMs },
      async (idBound) => {
        const client = this.readerOf(authorization, braided);
        // Light projection: only the resource/scope columns plus the bits
        // needed for ordering. SpanAttributes/Events/Links are heavy and
        // unrelated to OTel resource info, so don't read them.
        const result = await client.query({
          query: `
            SELECT
              ${ownerColumn(braided, "              ")}SpanId,
              ParentSpanId,
              toUnixTimestamp64Milli(StartTime) AS StartTimeMs,
              ResourceAttributes,
              ScopeName,
              ScopeVersion
            FROM ${TABLE_NAME}
            WHERE ${outerScope(braided)}
              AND TraceId = {traceId:String}
              ${STORED_SPANS_ID_BOUND}
              AND ${dedupInTuple(STORED_SPANS_ID_BOUND)}
            ORDER BY StartTimeMs ASC
            LIMIT ${MAX_LIGHT_SPAN_READ_ROWS}
          `,
          query_params: { traceId },
          format: "JSONEachRow",
          idBound,
        });

        const rows = resourceInfoRowsSchema.parse(await result.json());

        return rows.map((row) => ({
          spanId: row.SpanId,
          parentSpanId: row.ParentSpanId,
          startTimeMs: row.StartTimeMs,
          resourceAttributes: ensureStringRecord(row.ResourceAttributes),
          scopeName: row.ScopeName ?? null,
          scopeVersion: row.ScopeVersion ?? null,
          ...(braided ? braidedOwnerOf({ authorization, tenantId: row.TenantId }) : {}),
        }));
      },
    );
  }

  /**
   * Resolve trace OccurredAt for partition pruning; two-phase: recent window then full.
   */
  private async resolveTraceOccurredAtMs({
    authorization,
    traceId,
  }: {
    authorization: Authorization;
    traceId: string;
  }): Promise<number | undefined> {
    const recent = await this.queryTraceOccurredAtMs({
      authorization,
      traceId,
      sinceMs: nowInstant().epochMilliseconds - RESOLVER_RECENT_WINDOW_MS,
    });
    if (recent !== undefined) return recent;
    return this.queryTraceOccurredAtMs({ authorization, traceId });
  }

  private async queryTraceOccurredAtMs({
    authorization,
    traceId,
    sinceMs,
  }: {
    authorization: Authorization;
    traceId: string;
    sinceMs?: number;
  }): Promise<number | undefined> {
    const client = this.reader(authorization);
    const windowPredicate =
      sinceMs !== undefined ? "AND OccurredAt >= fromUnixTimestamp64Milli({sinceMs:Int64})" : "";
    const result = await client.query({
      // ID_BOUND_SKIP: the not-ready hint resolver; the index path never runs it.
      query: `
        SELECT toUnixTimestamp64Milli(min(OccurredAt)) AS occurredAtMs
        FROM trace_summaries
        WHERE ${tenantScope("OccurredAt")}
          AND TraceId = {traceId:String}
          ${windowPredicate}
      `,
      query_params: sinceMs !== undefined ? { traceId, sinceMs } : { traceId },
      format: "JSONEachRow",
    });
    const rows = occurredAtRowsSchema.parse(await result.json());
    const raw = rows[0]?.occurredAtMs;
    if (raw === null || raw === undefined) return undefined;
    // `min` over no matching rows yields the epoch default (0); treat that — and
    // any non-positive value — as "unknown" so the caller stays unbounded.
    const ms = typeof raw === "string" ? Number(raw) : raw;
    return Number.isFinite(ms) && ms > 0 ? ms : undefined;
  }

  /**
   * A single-trace stored_spans read's bound: the caller's time first; while the index is not
   * ready, the summary's OccurredAt as before; once ready, the span index, so spans stored before
   * their summary is projected are found too. Events reads never widen past the hint.
   */
  private spanBound(
    {
      authorization,
      traceId,
      occurredAtMs,
    }: { authorization: Authorization; traceId: string } & OccurredAtHint,
    fallback: WindowFallback,
  ): IdBoundOptions {
    return {
      occurredAtHint: occurredAtMs ?? null,
      fallback,
      resolveHint: () => this.resolveTraceOccurredAtMs({ authorization, traceId }),
    };
  }

  private readTraceEvents<T>(
    params: { authorization: Authorization; traceId: string } & OccurredAtHint,
    run: (idBound: IdBoundOptions) => Promise<T>,
  ): Promise<T> {
    return run(this.spanBound(params, "none"));
  }

  private readTraceSpans<T>(
    params: { authorization: Authorization; traceId: string } & OccurredAtHint,
    run: (idBound: IdBoundOptions) => Promise<T>,
  ): Promise<T> {
    return run(this.spanBound(params, "unbounded"));
  }

  async findTraceEventsByTraceId({
    authorization,
    traceId,
    occurredAtMs,
    reads,
  }: {
    authorization: Authorization;
    traceId: string;
  } & OccurredAtHint &
    TraceViewRead): Promise<DerivedTraceEvent[]> {
    const braided = readsOwnersSpans({ authorization, reads });
    try {
      return await this.readTraceEvents<DerivedTraceEvent[]>(
        { authorization, traceId, occurredAtMs },
        async (idBound) => {
          const client = this.readerOf(authorization, braided);
          // Events-only ARRAY JOIN to avoid heavy attributes; row-level dedup pre-expansion.
          const result = await client.query({
            query: `
              SELECT
                ${ownerColumn(braided, "                ")}SpanId,
                toUnixTimestamp64Milli(event_timestamp) AS timestampMs,
                event_name AS name,
                event_attrs AS attributes
              FROM (
                SELECT
                  ${ownerColumn(braided, "                  ")}SpanId,
                  "Events.Timestamp" AS Events_Timestamp,
                  "Events.Name" AS Events_Name,
                  "Events.Attributes" AS Events_Attributes
                FROM ${TABLE_NAME}
                WHERE ${outerScope(braided)}
                  AND TraceId = {traceId:String}
                  ${STORED_SPANS_ID_BOUND}
                  AND ${dedupInTuple(STORED_SPANS_ID_BOUND)}
              )
              ARRAY JOIN
                Events_Timestamp AS event_timestamp,
                Events_Name AS event_name,
                Events_Attributes AS event_attrs
              ORDER BY event_timestamp ASC
              LIMIT ${MAX_LIGHT_SPAN_READ_ROWS}
            `,
            query_params: { traceId },
            format: "JSONEachRow",
            idBound,
          });

          const rows = traceEventRowsSchema.parse(await result.json());
          return rows.map((r) => ({
            spanId: r.SpanId,
            timestamp:
              typeof r.timestampMs === "string" ? parseInt(r.timestampMs, 10) : r.timestampMs,
            name: r.name,
            attributes: r.attributes ?? {},
            ...(braided ? braidedOwnerOf({ authorization, tenantId: r.TenantId }) : {}),
          }));
        },
      );
    } catch (error) {
      logger.warn(
        {
          scope: scopeOf(authorization),
          traceId,
          error,
        },
        "Failed to get trace events by trace ID from ClickHouse",
      );
      throw error;
    }
  }

  async findTraceEventRollupsByTraceIds({
    authorization,
    traceIds,
    timeRange,
  }: TraceEventRollupParams): Promise<Record<string, TraceEventRollup>> {
    if (traceIds.length === 0) return {};

    try {
      const client = this.reader(authorization);
      // Pad time range by partition window to cover all spans within list traces.
      const fromMs = timeRange.from - DEFAULT_PARTITION_WINDOW_MS;
      const toMs = timeRange.to + DEFAULT_PARTITION_WINDOW_MS;
      const result = await client.query({
        query: traceEventRollupQuery(),
        query_params: {
          traceIds,
          fromMs,
          toMs,
          maxNames: MAX_EVENT_NAMES_PER_TRACE,
        },
        format: "JSONEachRow",
      });

      return toTraceEventRollups(traceEventRollupRowsSchema.parse(await result.json()));
    } catch (error) {
      logger.warn(
        {
          scope: scopeOf(authorization),
          traceCount: traceIds.length,
          error,
        },
        "Failed to get trace event rollups from ClickHouse",
      );
      throw error;
    }
  }

  async findEventsByTraceId({
    authorization,
    traceId,
    occurredAtMs,
  }: {
    authorization: Authorization;
    traceId: string;
  } & OccurredAtHint): Promise<ElasticSearchEvent[]> {
    try {
      return await this.readTraceEvents<ElasticSearchEvent[]>(
        { authorization, traceId, occurredAtMs },
        async (idBound) => {
          const client = this.reader(authorization);
          // Same shape as `getTraceEventsByTraceId`: dedup at row level inside
          // the subquery, then ARRAY JOIN the Events.* arrays of the survivors,
          // and finally drop exception events (which is a per-event filter).
          const result = await client.query({
            query: `
              SELECT
                SpanId AS event_id,
                TraceId AS trace_id,
                TenantId AS project_id,
                toUnixTimestamp64Milli(event_timestamp) AS started_at,
                event_name AS event_type,
                event_attrs AS attributes
              FROM (
                SELECT
                  TenantId, TraceId, SpanId,
                  "Events.Timestamp" AS Events_Timestamp,
                  "Events.Name" AS Events_Name,
                  "Events.Attributes" AS Events_Attributes
                FROM ${TABLE_NAME}
                WHERE ${tenantScope("StartTime")}
                  AND TraceId = {traceId:String}
                  ${STORED_SPANS_ID_BOUND}
                  AND ${dedupInTuple(STORED_SPANS_ID_BOUND)}
              )
              ARRAY JOIN
                Events_Timestamp AS event_timestamp,
                Events_Name AS event_name,
                Events_Attributes AS event_attrs
              WHERE event_name != 'exception'
              ORDER BY event_timestamp DESC
            `,
            query_params: { traceId },
            format: "JSONEachRow",
            idBound,
          });

          const rows = eventRowsSchema.parse(await result.json());
          return rows.map(mapEventRow);
        },
      );
    } catch (error) {
      logger.warn(
        {
          scope: scopeOf(authorization),
          traceId,
          error,
        },
        "Failed to get events by trace ID from ClickHouse",
      );
      throw error;
    }
  }

  async findSpanEvents({
    authorization,
    traceId,
    spanId,
    ownerProjectId,
    occurredAtMs,
  }: SingleSpanParams): Promise<ElasticSearchEvent[]> {
    const ownerRead = singleSpanOwnerRead({ authorization, ownerProjectId });
    if (ownerRead.kind === "unreadable") return [];
    try {
      return await this.readTraceEvents<ElasticSearchEvent[]>(
        { authorization, traceId, occurredAtMs },
        async (idBound) => {
          if (ownerRead.kind === "braided") {
            const braided = await this.spanReader(authorization).query({
              query: BRAIDED_SPAN_EVENTS_QUERY,
              query_params: { traceId, spanId },
              clickhouse_settings: SINGLE_SPAN_FETCH_SETTINGS,
              format: "JSONEachRow",
              idBound,
            });
            return eventRowsSchema
              .parse(await braided.json())
              .filter((row) => row.project_id === ownerRead.ownerProjectId)
              .map(mapEventRow);
          }
          const client = this.reader(authorization);
          const result = await client.query({
            query: `
              SELECT
                SpanId AS event_id,
                TraceId AS trace_id,
                TenantId AS project_id,
                toUnixTimestamp64Milli(event_timestamp) AS started_at,
                event_name AS event_type,
                event_attrs AS attributes
              FROM (
                -- Single-span fetch, read eagerly so the lazy reader that
                -- raised ATTEMPT_TO_READ_AFTER_EOF is never entered (see
                -- SINGLE_SPAN_FETCH_SETTINGS). ARRAY JOIN unrolls the events
                -- from the latest version of the span.
                SELECT
                  TenantId, TraceId, SpanId,
                  "Events.Timestamp" AS Events_Timestamp,
                  "Events.Name" AS Events_Name,
                  "Events.Attributes" AS Events_Attributes
                FROM ${TABLE_NAME}
                WHERE ${tenantScope("StartTime")}
                  AND TraceId = {traceId:String}
                  AND SpanId = {spanId:String}
                  ${STORED_SPANS_ID_BOUND}
                ORDER BY UpdatedAt DESC
                LIMIT 1
              )
              ARRAY JOIN
                Events_Timestamp AS event_timestamp,
                Events_Name AS event_name,
                Events_Attributes AS event_attrs
              ORDER BY event_timestamp DESC
            `,
            query_params: { traceId, spanId },
            clickhouse_settings: SINGLE_SPAN_FETCH_SETTINGS,
            format: "JSONEachRow",
            idBound,
          });

          const rows = eventRowsSchema.parse(await result.json());
          return rows.map(mapEventRow);
        },
      );
    } catch (error) {
      logger.warn(
        {
          scope: scopeOf(authorization),
          traceId,
          spanId,
          error,
        },
        "Failed to get events by span ID from ClickHouse",
      );
      throw error;
    }
  }

  async findSpanSummaryByTraceId({
    authorization,
    traceId,
    occurredAtMs,
    reads,
  }: {
    authorization: Authorization;
    traceId: string;
  } & OccurredAtHint &
    TraceViewRead): Promise<SpanSummaryRow[]> {
    const braided = readsOwnersSpans({ authorization, reads });
    return this.readTraceSpans<SpanSummaryRow[]>(
      { authorization, traceId, occurredAtMs },
      async (idBound) => {
        const client = this.readerOf(authorization, braided);
        const result = await client.query({
          query: `
            SELECT ${braided ? `${SUMMARY_SPAN_SELECT},\n  TenantId` : SUMMARY_SPAN_SELECT}
            FROM ${TABLE_NAME}
            WHERE ${outerScope(braided)}
              AND TraceId = {traceId:String}
              ${STORED_SPANS_ID_BOUND}
              AND ${dedupInTuple(STORED_SPANS_ID_BOUND)}
            ORDER BY StartTimeMs ASC
            LIMIT ${MAX_LIGHT_SPAN_READ_ROWS}
          `,
          query_params: { traceId },
          format: "JSONEachRow",
          idBound,
        });

        const rows = spanSummaryQueryRowsSchema.parse(await result.json());
        return rows.map((row) => ({
          ...SpanStorageClickHouseRepository.mapSpanSummaryRow(row),
          ...(braided ? braidedOwnerOf({ authorization, tenantId: row.TenantId }) : {}),
        }));
      },
    );
  }

  async findLangwatchSignalsByTraceId({
    authorization,
    traceId,
    occurredAtMs,
    reads,
  }: {
    authorization: Authorization;
    traceId: string;
  } & OccurredAtHint &
    TraceViewRead): Promise<SpanLangwatchSignalsRow[]> {
    const braided = readsOwnersSpans({ authorization, reads });
    // Emptiness is judged on the rows ClickHouse returned, before the signal-less
    // spans are dropped: a trace with no signals is not a stale hint.
    const bySpan = await this.readTraceSpans<SpanLangwatchSignalsRow[]>(
      { authorization, traceId, occurredAtMs },
      async (idBound) => {
        const client = this.readerOf(authorization, braided);
        // Reads `mapKeys(SpanAttributes)` once per row into a CTE-style
        // alias (`keys`) so each bucket predicate doesn't re-materialize
        // the key array. Heavy attribute *values* are never read — only
        // their keys — keeping this scan an order of magnitude lighter
        // than getSpansByTraceId.
        const result = await client.query({
          query: `
            SELECT
              ${ownerColumn(braided, "              ")}SpanId,
              arrayFilter(x -> x != '', [
                ${LANGWATCH_SIGNAL_BUCKETS.map(
                  (bucket) => `if(${SIGNAL_BUCKET_PREDICATES[bucket]}, '${bucket}', '')`,
                ).join(",\n                ")}
              ]) AS Signals
            FROM (
              SELECT
                ${ownerColumn(braided, "                ")}SpanId,
                mapKeys(SpanAttributes) AS keys
              FROM ${TABLE_NAME}
              WHERE ${outerScope(braided)}
                AND TraceId = {traceId:String}
                ${STORED_SPANS_ID_BOUND}
                AND ${dedupInTuple(STORED_SPANS_ID_BOUND)}
              -- Order before the cap so a runaway trace consistently yields the
              -- same earliest-starting prefix; an unordered LIMIT would let
              -- ClickHouse return an arbitrary subset that varies with merges
              -- and part ordering, making which spans carry signals
              -- nondeterministic across calls. Must be the raw StartTime
              -- column — this subquery computes no StartTimeMs alias.
              ORDER BY StartTime ASC
              LIMIT ${MAX_LIGHT_SPAN_READ_ROWS}
            )
          `,
          query_params: { traceId },
          format: "JSONEachRow",
          idBound,
        });

        const rows = signalsRowsSchema.parse(await result.json());

        const validBuckets = new Set<string>(LANGWATCH_SIGNAL_BUCKETS);
        return rows.map((r) => ({
          spanId: r.SpanId,
          signals: Array.isArray(r.Signals)
            ? r.Signals.filter((s): s is LangwatchSignalBucket => validBuckets.has(s))
            : [],
          ...(braided ? braidedOwnerOf({ authorization, tenantId: r.TenantId }) : {}),
        }));
      },
    );
    return bySpan.filter((r) => r.signals.length > 0);
  }

  async listSpansPaginated({
    authorization,
    traceId,
    limit,
    offset,
    occurredAtMs,
    reads,
  }: {
    authorization: Authorization;
    traceId: string;
    limit: number;
    offset: number;
  } & OccurredAtHint &
    TraceViewRead): Promise<PagedOwnedSpans> {
    const braided = readsOwnersSpans({ authorization, reads });
    return this.readTraceSpans<PagedOwnedSpans>(
      { authorization, traceId, occurredAtMs },
      async (idBound) => {
        const client = this.readerOf(authorization, braided);
        // One bounded read counts the spans and finds their range, so the page reads that range.
        const rangeResult = await client.query({
          query: braided
            ? BRAIDED_SPAN_RANGE_QUERY
            : `
            SELECT
              count(DISTINCT SpanId) AS Total,
              toUnixTimestamp64Milli(min(StartTime)) AS FromMs,
              toUnixTimestamp64Milli(max(StartTime)) AS ToMs
            FROM ${TABLE_NAME}
            WHERE ${tenantScope("StartTime")}
              AND TraceId = {traceId:String}
              ${STORED_SPANS_ID_BOUND}
            HAVING count() > 0
          `,
          query_params: { traceId },
          format: "JSONEachRow",
          idBound,
        });
        const [range] = spanRangeRowsSchema.parse(await rangeResult.json());
        if (range === undefined) return { spans: [], total: 0, totalOwnerProjectIds: [] };

        const spanRange =
          "AND StartTime >= fromUnixTimestamp64Milli({spanFromMs:Int64}) " +
          "AND StartTime <= fromUnixTimestamp64Milli({spanToMs:Int64})";
        const pageResult = await client.query({
          // ID_BOUND_SKIP: bounded by the exact span range the index-bounded read above found.
          query: `
            SELECT ${FULL_SPAN_SELECT}
            FROM ${TABLE_NAME}
            WHERE ${outerScope(braided)}
              AND TraceId = {traceId:String}
              ${spanRange}
              AND ${dedupInTuple(spanRange)}
            ORDER BY StartTime ASC
            LIMIT {limit:UInt32}
            OFFSET {offset:UInt32}
          `,
          query_params: {
            traceId,
            limit,
            offset,
            spanFromMs: Number(range.FromMs),
            spanToMs: Number(range.ToMs),
          },
          format: "JSONEachRow",
        });
        const pageRows = fullSpanRowsSchema.parse(await pageResult.json());
        // A braided total names the projects it counts, or its owners would go unaudited.
        if (braided && range.Tenants === undefined) {
          throw new Error("A braided span count came back without the projects it counts");
        }

        return {
          spans: ownedSpansOf({ rows: pageRows, authorization, braided }),
          total: Number(range.Total),
          totalOwnerProjectIds: (range.Tenants ?? []).flatMap(
            (tenantId) => braidedOwnerOf({ authorization, tenantId }).ownerProjectId ?? [],
          ),
        };
      },
    );
  }

  async countSpansByTraceId({
    authorization,
    traceId,
    occurredAtMs,
    reads,
  }: {
    authorization: Authorization;
    traceId: string;
  } & OccurredAtHint &
    TraceViewRead): Promise<TraceSpanCount> {
    const braided = readsOwnersSpans({ authorization, reads });
    return this.readTraceSpans<TraceSpanCount>(
      { authorization, traceId, occurredAtMs },
      async (idBound) => {
        // Under braids, the paged read's count: a span its braid's condition drops is not counted.
        const result = await this.readerOf(authorization, braided).query({
          query: braided ? BRAIDED_SPAN_RANGE_QUERY : OWN_SPAN_COUNT_QUERY,
          query_params: { traceId },
          format: "JSONEachRow",
          idBound,
        });
        const [row] = spanCountRowsSchema.parse(await result.json());
        if (braided && row !== undefined && row.Tenants === undefined) {
          throw new Error("A braided span count came back without the projects it counts");
        }
        return {
          total: row === undefined ? 0 : Number(row.Total),
          totalOwnerProjectIds: (row?.Tenants ?? []).flatMap(
            (tenantId) => braidedOwnerOf({ authorization, tenantId }).ownerProjectId ?? [],
          ),
        };
      },
    );
  }

  async findSpansSince({
    authorization,
    traceId,
    sinceStartTimeMs,
    reads,
  }: {
    authorization: Authorization;
    traceId: string;
    sinceStartTimeMs: number;
  } & OccurredAtHint &
    TraceViewRead): Promise<OwnedSpan[]> {
    const braided = readsOwnersSpans({ authorization, reads });
    // Poll reader: `StartTime > sinceStartTimeMs` is already a partition-pruning
    // lower bound, so this does NOT resolve or clamp to the trace's OccurredAt
    // window. A `StartTime <= OccurredAt + 2d` upper bound would silently hide
    // new spans on a trace still active more than 2 days after its
    // trace_summaries.OccurredAt (the live delta view would just stop updating).
    const sinceFilter = "AND StartTime > fromUnixTimestamp64Milli({sinceStartTimeMs:Int64})";
    const client = this.readerOf(authorization, braided);
    const result = await client.query({
      // ID_BOUND_SKIP: a live poll, bounded from below by its own since-time.
      query: `
        SELECT ${FULL_SPAN_SELECT}
        FROM ${TABLE_NAME}
        WHERE ${outerScope(braided)}
          AND TraceId = {traceId:String}
          ${sinceFilter}
          AND ${dedupInTuple(sinceFilter)}
        ORDER BY StartTime ASC
        LIMIT ${MAX_DERIVATION_SPANS}
      `,
      query_params: { traceId, sinceStartTimeMs },
      format: "JSONEachRow",
    });

    const rows = fullSpanRowsSchema.parse(await result.json());
    return ownedSpansOf({ rows, authorization, braided });
  }

  async findModelUsageStats({
    authorization,
    fromMs,
    limit,
  }: {
    authorization: Authorization;
    fromMs: number;
    limit: number;
  }): Promise<ModelUsageStatsRow[]> {
    const client = this.reader(authorization);
    // Cross-trace scan bounded by the StartTime window (partition pruning)
    // and reading only two Map subscripts, no heavy attribute values.
    // `uniq` (approximate) instead of count() so ReplacingMergeTree row
    // versions don't inflate the per-model span counts.
    const result = await client.query({
      query: `
        SELECT
          ${MODEL_ATTR_SELECT} AS Model,
          uniq(TraceId, SpanId) AS SpanCount,
          toUnixTimestamp64Milli(max(StartTime)) AS LastSeenMs
        FROM ${TABLE_NAME}
        WHERE ${tenantScope("StartTime")}
          AND StartTime >= fromUnixTimestamp64Milli({fromMs:Int64})
          AND Model != ''
        GROUP BY Model
        ORDER BY SpanCount DESC, Model ASC
        LIMIT {limit:UInt32}
      `,
      query_params: { fromMs, limit },
      format: "JSONEachRow",
    });

    const rows = modelUsageRowsSchema.parse(await result.json());
    return rows.map((row) => ({
      model: row.Model,
      spanCount: Number(row.SpanCount),
      lastSeenMs: Number(row.LastSeenMs),
    }));
  }

  async findRecentSpansByModels({
    authorization,
    models,
    fromMs,
    perModelLimit,
    limit,
  }: {
    authorization: Authorization;
    models: string[];
    fromMs: number;
    perModelLimit: number;
    limit: number;
  }): Promise<ModelSpanSampleRow[]> {
    if (models.length === 0) return [];

    const client = this.reader(authorization);
    // Narrow to candidate traces via Models, then scan their spans.
    const result = await client.query({
      query: `
        WITH candidate_traces AS (
          SELECT TraceId
          FROM trace_summaries
          WHERE ${tenantScope("OccurredAt")}
            AND OccurredAt >= fromUnixTimestamp64Milli({fromMs:Int64})
            AND hasAny(Models, {models:Array(String)})
          GROUP BY TraceId
          ORDER BY max(OccurredAt) DESC
          LIMIT {candidatePool:UInt32}
        )
        SELECT
          TraceId,
          SpanId,
          ${MODEL_ATTR_SELECT} AS Model,
          argMax(SpanName, UpdatedAt) AS LatestSpanName,
          argMax(SpanAttributes['gen_ai.usage.input_tokens'], UpdatedAt) AS InputTokensRaw,
          argMax(SpanAttributes['gen_ai.usage.prompt_tokens'], UpdatedAt) AS PromptTokensRaw,
          argMax(SpanAttributes['gen_ai.usage.output_tokens'], UpdatedAt) AS OutputTokensRaw,
          argMax(SpanAttributes['gen_ai.usage.completion_tokens'], UpdatedAt) AS CompletionTokensRaw,
          argMax(SpanAttributes['gen_ai.usage.cache_read.input_tokens'], UpdatedAt) AS CacheReadTokensRaw,
          argMax(SpanAttributes['gen_ai.usage.cache_creation.input_tokens'], UpdatedAt) AS CacheCreationTokensRaw,
          argMax(SpanAttributes['gen_ai.usage.cache_creation_1h.input_tokens'], UpdatedAt) AS CacheCreation1hTokensRaw,
          argMax(toUnixTimestamp64Milli(StartTime), UpdatedAt) AS StartTimeMs,
          (InputTokensRaw != '' OR PromptTokensRaw != ''
            OR OutputTokensRaw != '' OR CompletionTokensRaw != '') AS HasTokens
        FROM ${TABLE_NAME}
        WHERE ${tenantScope("StartTime")}
          AND StartTime >= fromUnixTimestamp64Milli({fromMs:Int64})
          AND TraceId IN (SELECT TraceId FROM candidate_traces)
          AND Model IN {models:Array(String)}
        GROUP BY TraceId, SpanId, Model
        ORDER BY HasTokens DESC, StartTimeMs DESC
        LIMIT {perModelLimit:UInt32} BY Model
        LIMIT {limit:UInt32}
      `,
      query_params: {
        models,
        fromMs,
        perModelLimit,
        limit,
        candidatePool: SAMPLE_CANDIDATE_TRACE_POOL,
      },
      format: "JSONEachRow",
    });

    const rows = modelSpanSampleQueryRowsSchema.parse(await result.json());
    return rows.map(mapModelSpanSampleRow);
  }

  private toClickHouseRecord(span: SpanInsertData): ClickHouseSpanWriteRecord {
    const serviceNameAny =
      span.spanAttributes["service.name"] ?? span.resourceAttributes["service.name"];
    const serviceName = typeof serviceNameAny === "string" ? serviceNameAny : "unknown";

    return {
      ProjectionId: span.id,
      TenantId: span.tenantId,
      TraceId: span.traceId,
      SpanId: span.spanId,
      ParentSpanId: span.parentSpanId,
      ParentTraceId: span.parentTraceId,
      ParentIsRemote: span.parentIsRemote,
      Sampled: span.sampled,
      StartTime: new Date(span.startTimeUnixMs),
      EndTime: new Date(span.endTimeUnixMs),
      DurationMs: Math.round(span.durationMs),
      SpanName: span.name,
      SpanKind: span.kind,
      ServiceName: serviceName,
      ResourceAttributes: serializeAttributes(span.resourceAttributes),
      SpanAttributes: serializeAttributes(span.spanAttributes),
      StatusCode: span.statusCode,
      StatusMessage: span.statusMessage,
      ScopeName: span.instrumentationScope.name,
      ScopeVersion: span.instrumentationScope.version ?? null,
      "Events.Timestamp": span.events.map((e) => new Date(e.timeUnixMs)),
      "Events.Name": span.events.map((e) => e.name),
      "Events.Attributes": span.events.map((e) => serializeAttributes(e.attributes)),
      "Links.TraceId": span.links.map((l) => l.traceId),
      "Links.SpanId": span.links.map((l) => l.spanId),
      "Links.Attributes": span.links.map((l) => serializeAttributes(l.attributes)),
      DroppedAttributesCount: 0,
      DroppedEventsCount: 0,
      DroppedLinksCount: 0,
      Cost: span.cost,
      NonBilledCost: span.nonBilledCost,
      CreatedAt: toDate(nowInstant()),
      UpdatedAt: toDate(nowInstant()),
      _retention_days: span.retentionDays ?? PLATFORM_DEFAULT_RETENTION_DAYS,
      // The decoder mints every span id at v2 (span-record-identity.ts, #9575)
      IdLayout: "v2",
    } satisfies ClickHouseSpanWriteRecord;
  }

  static mapSpanSummaryRow(row: SpanSummaryQueryRow): SpanSummaryRow {
    const explicitCost = parseAttrNumber(row.Cost);
    const inputTokens = parseAttrNumber(row.InputTokens);
    const outputTokens = parseAttrNumber(row.OutputTokens);
    const cacheReadTokens = parseAttrNumber(row.CacheReadTokens);
    const cacheCreationTokens = parseAttrNumber(row.CacheCreationTokens);

    // Some SDKs emit `gen_ai.usage.cost = 0` meaning "unknown", so any
    // non-positive explicit cost counts as absent and the computed cost runs.
    let cost = explicitCost !== null && explicitCost > 0 ? explicitCost : null;
    if (cost === null) {
      const computed = computeSummaryRowCost({ row, inputTokens, outputTokens });
      cost = computed > 0 ? computed : null;
    }

    return {
      spanId: row.SpanId,
      parentSpanId: row.ParentSpanId,
      spanName: row.SpanName,
      durationMs: Number(row.DurationMs),
      statusCode: row.StatusCode,
      spanType: row.SpanType || null,
      toolName: row.ToolName || null,
      requestId: row.RequestId || null,
      querySource: row.QuerySource || null,
      toolUseId: row.ToolUseId || null,
      model: row.Model || null,
      cost,
      inputTokens,
      outputTokens,
      cacheReadTokens,
      cacheCreationTokens,
      startTimeMs: Number(row.StartTimeMs),
      updatedAtMs: Number(row.UpdatedAtMs),
      ...spanTreeAgentMarksOf({
        name: row.SpanName,
        attributes: row.AgentAttributes ?? {},
        kind: row.AgentSpanKind ?? null,
      }),
    };
  }
}
