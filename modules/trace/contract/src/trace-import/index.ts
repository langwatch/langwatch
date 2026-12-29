import type { Named } from "@langwatch/module";
import { spanSchema, type OtlpKeyValue } from "@langwatch/otlp/trace-request";
import { Temporal } from "@langwatch/time";
import { z } from "zod";

import { normalizeOtlpUnixNano } from "../otlp-decoding/otlp-span-identity.ts";
import {
  collectorRESTParamsValidatorSchema,
  langWatchSpanSchema,
  rESTEvaluationSchema,
} from "../trace-format.schemas.ts";

/**
 * On every span that came through the import door, and only on those: record_span strips the
 * whole `langwatch.reserved.` namespace from what a sender wrote, then writes it (ADR-289).
 */
export const IMPORTED_SPAN_ATTRIBUTE = "langwatch.reserved.imported";

/** Five years, leap days included: the furthest back the import door reaches. */
export const TRACE_IMPORT_MAX_PAST_DAYS = 1827;

/** The most traces one import request may carry. */
export const TRACE_IMPORT_MAX_TRACES = 200;

/**
 * The most spans, evaluations and user events of one trace together: as many nested objects as
 * an Elasticsearch index takes in one document by default.
 */
export const TRACE_IMPORT_MAX_PARTS = 10_000;

/** Appended by record_span once the sender's reserved attributes are gone. */
export function importedSpanAttribute(): OtlpKeyValue {
  return { key: IMPORTED_SPAN_ATTRIBUTE, value: { boolValue: true } };
}

const importedSpanDataSchemaDefinition = z.object({
  span: z
    .object({
      attributes: z.array(z.object({ key: z.string() })).default([]),
      startTimeUnixNano: spanSchema.shape.startTimeUnixNano.optional(),
    })
    .default({ attributes: [] }),
});
export interface ImportedSpanDataSchema extends Named<typeof importedSpanDataSchemaDefinition> {}
/** All a consumer of span_received reads to tell an imported span: attribute keys and its start. */
export const importedSpanDataSchema: ImportedSpanDataSchema = importedSpanDataSchemaDefinition;
type ImportedSpanData = z.infer<typeof importedSpanDataSchema>;

/** Whether span_received carries history from the import door: nothing reacts to it as news. */
export function isImportedSpan(data: {
  span: Pick<ImportedSpanData["span"], "attributes">;
}): boolean {
  return data.span.attributes.some(({ key }) => key === IMPORTED_SPAN_ATTRIBUTE);
}

/** Whether an instant falls in a UTC calendar month before the one `receivedAtMs` falls in. */
export function startedBeforeMonthOf({
  startedAtMs,
  receivedAtMs,
}: {
  startedAtMs: number;
  receivedAtMs: number;
}): boolean {
  const month = Temporal.Instant.fromEpochMilliseconds(receivedAtMs)
    .toZonedDateTimeISO("UTC")
    .with({ day: 1 })
    .startOfDay();
  return startedAtMs < month.epochMilliseconds;
}

/**
 * Whether a span is left out of the plan's month: imported, and started before the month it was
 * received in. An imported span of the current month counts like any other (ADR-289).
 */
export function isUncountedImportedSpan({
  data,
  receivedAtMs,
}: {
  data: ImportedSpanData;
  receivedAtMs: number;
}): boolean {
  const { startTimeUnixNano } = data.span;
  if (!isImportedSpan(data) || startTimeUnixNano === undefined) return false;
  // Never rounded up: a start just before the month is not in it, as the import door reads it.
  const startedAtMs = Math.floor(normalizeOtlpUnixNano(startTimeUnixNano) / 1_000_000);
  return startedBeforeMonthOf({ startedAtMs, receivedAtMs });
}

const traceImportEvaluationSchemaDefinition = z.object({
  ...rESTEvaluationSchema.shape,
  evaluation_id: z.string().min(1),
});
export interface TraceImportEvaluationSchema extends Named<
  typeof traceImportEvaluationSchemaDefinition
> {}
/** One evaluation as another LangWatch stored it: its own id, evaluator type, inputs and times. */
export const traceImportEvaluationSchema: TraceImportEvaluationSchema =
  traceImportEvaluationSchemaDefinition;

const traceImportEventSchemaDefinition = z.object({
  event_id: z.string().min(1),
  event_type: z.string().min(1),
  metrics: z.record(z.string(), z.number()).default({}),
  event_details: z.record(z.string(), z.string()).default({}),
  timestamp: z.number(),
});
export interface TraceImportEventSchema extends Named<typeof traceImportEventSchemaDefinition> {}
/** One user event of the trace, such as a thumbs up, with the time it happened. */
export const traceImportEventSchema: TraceImportEventSchema = traceImportEventSchemaDefinition;

const traceImportTraceSchemaDefinition = z.object({
  trace_id: z.string().min(1),
  spans: z.array(langWatchSpanSchema).min(1),
  metadata: collectorRESTParamsValidatorSchema.shape.metadata,
  expected_output: collectorRESTParamsValidatorSchema.shape.expected_output,
  origin: collectorRESTParamsValidatorSchema.shape.origin,
  evaluations: z.array(traceImportEvaluationSchema).default([]),
  events: z.array(traceImportEventSchema).default([]),
});
export interface TraceImportTraceSchema extends Named<typeof traceImportTraceSchemaDefinition> {}
export const traceImportTraceSchema: TraceImportTraceSchema = traceImportTraceSchemaDefinition;
export type TraceImportTrace = z.infer<typeof traceImportTraceSchema>;

const traceImportBodySchemaDefinition = z.object({
  /** Each is checked on its own, so one unreadable trace does not refuse the others. */
  traces: z.array(z.record(z.string(), z.unknown())).min(1).max(TRACE_IMPORT_MAX_TRACES),
});
export interface TraceImportBodySchema extends Named<typeof traceImportBodySchemaDefinition> {}
export const traceImportBodySchema: TraceImportBodySchema = traceImportBodySchemaDefinition;

/**
 * `imported`: taken, counted towards the plan's month or not. `rejected`: sending it again gives
 * the same answer. `failed`: send it again. `over_limit`: the plan's month is full.
 */
export const TRACE_IMPORT_STATUSES = ["imported", "rejected", "failed", "over_limit"] as const;

const traceImportResultSchemaDefinition = z.object({
  trace_id: z.string(),
  status: z.enum(TRACE_IMPORT_STATUSES),
  /** Whether the trace counts towards the plan's month: it started in the current month. */
  counted: z.boolean(),
  error: z.string().optional(),
});
export interface TraceImportResultSchema extends Named<typeof traceImportResultSchemaDefinition> {}
export const traceImportResultSchema: TraceImportResultSchema = traceImportResultSchemaDefinition;
export type TraceImportResult = z.infer<typeof traceImportResultSchema>;

const traceImportResponseSchemaDefinition = z.object({ results: z.array(traceImportResultSchema) });
export interface TraceImportResponseSchema extends Named<
  typeof traceImportResponseSchemaDefinition
> {}
export const traceImportResponseSchema: TraceImportResponseSchema =
  traceImportResponseSchemaDefinition;
export type TraceImportResponse = z.infer<typeof traceImportResponseSchema>;

const traceImportSettingsSchemaDefinition = z.object({
  project_id: z.string(),
  /** Traces that started longer ago than this many days are refused. */
  max_past_days: z.number().int(),
  /** The project's own trace retention in days; 0 keeps traces for ever. */
  retention_days: z.number().int(),
  max_traces: z.number().int(),
  max_body_bytes: z.number().int(),
});
export interface TraceImportSettingsSchema extends Named<
  typeof traceImportSettingsSchemaDefinition
> {}
/** What an importer checks before it sends anything. */
export const traceImportSettingsSchema: TraceImportSettingsSchema =
  traceImportSettingsSchemaDefinition;
export type TraceImportSettings = z.infer<typeof traceImportSettingsSchema>;
