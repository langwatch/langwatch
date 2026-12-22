import type { Named } from "@langwatch/module";
import { z } from "zod";

/**
 * The per-span read models the trace drawer and trace list render —
 * projections of `stored_spans`, not the stored span itself, each the slim
 * shape one surface reads.
 */

/** One event name a trace recorded, with how often and when it first fired. */
const traceEventNameCountSchema = z.object({
  name: z.string(),
  count: z.number(),
  /** Epoch ms of the earliest event under this name — the display order. */
  firstTimestamp: z.number(),
});

/** A trace's events as the list renders them: named groups plus true totals. */
const traceEventRollupSchemaDefinition = z.object({
  /**
   * Ordered by first occurrence, at most `MAX_EVENT_NAMES_PER_TRACE` entries.
   * Shorter than `distinctCount` when the trim bit.
   */
  names: z.array(traceEventNameCountSchema),
  /** Every event the trace recorded, counting names beyond the trim. */
  totalCount: z.number(),
  /** Distinct event names the trace recorded, counting those beyond the trim. */
  distinctCount: z.number(),
});
export interface TraceEventRollupSchema extends Named<typeof traceEventRollupSchemaDefinition> {}
export const traceEventRollupSchema: TraceEventRollupSchema = traceEventRollupSchemaDefinition;

export type TraceEventRollup = z.infer<typeof traceEventRollupSchema>;

export interface SpanSummaryRow {
  spanId: string;
  parentSpanId: string | null;
  spanName: string;
  durationMs: number;
  statusCode: number | null;
  spanType: string | null;
  /** Tool display name (`gen_ai.tool.name` ?? `tool_name`), tool spans only. */
  toolName: string | null;
  /** Claude model-call join key (`request_id`), llm_request spans only. */
  requestId: string | null;
  /** Claude prompt-pairing scope (`query_source`). */
  querySource: string | null;
  /** Tool-call join key (`tool_use_id` ?? `gen_ai.tool.call.id`). */
  toolUseId: string | null;
  /** True when an attribute ties the whole span to one tool call, as the span detail judges it. */
  carriesToolCall?: boolean;
  model: string | null;
  /** USD cost: SDK-reported, else computed from tokens × pricing at read time. */
  cost: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheCreationTokens: number | null;
  startTimeMs: number;
  /** Row version, bumped on re-projection. The live delta poll keys off this, not `startTimeMs`. */
  updatedAtMs: number;
  /** Set only on a span braided in from another project (ADR-201 §5); absent: the reader's own. */
  ownerProjectId?: string;
  /** The agent the span names (`gen_ai.agent.name`, else `.id`); null when it names none. */
  agentName?: string | null;
  /** True when the span is an A2A call, by the same classifier as the agent call graph. */
  isA2aCall?: boolean;
}

/**
 * Raw OTel resource + scope info per span. The mapping to `Span` drops
 * `resourceAttributes` and `instrumentationScope`, so consumers (drawer
 * metadata, scope chip) need this dedicated read path.
 */
export interface SpanResourceInfo {
  spanId: string;
  parentSpanId: string | null;
  startTimeMs: number;
  resourceAttributes: Record<string, string>;
  scopeName: string | null;
  scopeVersion: string | null;
  /** Set only on a span braided in from another project (ADR-201 §5); absent: the reader's own. */
  ownerProjectId?: string;
}

/**
 * One trace-correlated log record as returned to the frontend raw-log
 * inspector. The `traceId` is implied by the query; `attributes` carries the
 * emitter's event payload (`body`, `event.name`, `request_id`, `cost_usd`, …).
 */
const traceLogRecordDtoSchemaDefinition = z.object({
  spanId: z.string(),
  timeUnixMs: z.number(),
  body: z.string(),
  attributes: z.record(z.string(), z.string()),
  resourceAttributes: z.record(z.string(), z.string()),
  scopeName: z.string(),
  scopeVersion: z.string().nullable(),
  /** True when content was withheld; mirrors span redaction flags. */
  bodyRedacted: z.boolean().optional(),
  /** Audience label naming who CAN see the withheld content, when restricted. */
  bodyVisibleTo: z.string().nullable().optional(),
});
export interface TraceLogRecordDtoSchema extends Named<typeof traceLogRecordDtoSchemaDefinition> {}
export const traceLogRecordDtoSchema: TraceLogRecordDtoSchema = traceLogRecordDtoSchemaDefinition;

export type TraceLogRecordDto = z.infer<typeof traceLogRecordDtoSchema>;

/** Per-model usage for the model cost rule preview. */
export interface ModelUsageStatsRow {
  model: string;
  spanCount: number;
  lastSeenMs: number;
}

/** A span sample for cost previews; missing usage attributes remain null. */
export interface ModelSpanSampleRow {
  traceId: string;
  spanId: string;
  spanName: string;
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheCreationTokens: number | null;
  /** The portion of the writes that bought an hour-long cache entry. */
  cacheCreation1hTokens: number | null;
  startTimeMs: number;
}
