import {
  EVALUATION_COMPLETED_EVENT_TYPE,
  EVALUATION_REPORTED_EVENT_TYPE,
  evaluationCompletedEventDataSchema,
  evaluationReportedEventDataSchema,
  isAuditEvaluationOrigin,
} from "@langwatch/evaluation-contract";
import {
  type AppendStore,
  defineAggregate,
  definePipeline,
  type FoldProjectionStore,
} from "@langwatch/eventing";
import {
  type NormalizedSpan,
  type TraceProcessingEvent,
  type TraceSummaryData,
  RECORD_SPAN_COALESCE_MAX_BATCH,
  TRACE_CORRELATION_COALESCE_MAX_BATCH,
  type RecordSpanCommandData,
  type TraceCanonicalisationService,
  spanReceivedEventSchema,
  spanRecordedEventSchema,
  topicAssignedEventSchema,
  logRecordReceivedEventSchema,
  logContributedEventSchema,
  metricDataPointCorrelatedEventSchema,
  originResolvedEventSchema,
  annotationAddedEventSchema,
  annotationRemovedEventSchema,
  annotationsBulkSyncedEventSchema,
  traceNameChangedEventSchema,
  evaluationOutcomeRecordedEventSchema,
} from "@langwatch/trace-contract";

import type { TraceIoExtraction } from "../features/derivation/services/trace-io-extraction.service.ts";
import type { TraceModelCost } from "../features/derivation/services/trace-model-cost.service.ts";
import {
  clampSpanShardCount,
  spanCommandGroupKey,
} from "../features/ingestion/rules/trace-span-command-shard.rules.ts";
import type { TraceMediaReferenceResolver } from "../features/media/services/trace-media-reference.service.ts";
import type { TraceSpanNormalization } from "../features/span/services/span-normalization.service.ts";
import { evaluationOutcomeGroupOf } from "../rules/trace-evaluation-outcome-group.rules.ts";
import type { TraceEvaluationOutcomeService } from "../services/trace-evaluation-outcome.service.ts";
import { TraceProjectionRuntimeService } from "../services/trace-projection-runtime.service.ts";
import { EventingRecordSpanAdapter, RECORD_SPAN_DEDUPLICATION } from "./record-span.commands.ts";
import { type SpanAnalyticsRow, SpanAnalyticsMapProjection } from "./span-analytics.projection.ts";
import { SpanStorageMapProjection } from "./span-storage.projection.ts";
import {
  type TraceAnalyticsData,
  TraceAnalyticsFoldProjection,
} from "./trace-derived.projection.ts";
import { EventingTraceEvaluationOutcomeAdapter } from "./trace-evaluation-outcome.commands.ts";
import { ImportTracesCommand } from "./trace-import.commands.ts";
import { EventingTraceOriginAdapter } from "./trace-origin.commands.ts";
import { EventingTraceProcessingAdapter } from "./trace-processing.commands.ts";
import {
  type TraceAnalyticsRollupRow,
  TraceAnalyticsRollupMapProjection,
} from "./trace-rollup.projection.ts";
import { TraceSummaryFoldProjection } from "./trace-summary.projection.ts";
import { EventingTraceTopicAdapter } from "./trace-topic-assignment.commands.ts";

type TraceEvaluationOutcomeReactions = Pick<
  TraceEvaluationOutcomeService,
  "recordCompleted" | "recordReportedBatch"
>;

/** A composition that wired no outcome recorder (a test's): a delivery refuses by name. */
const UNWIRED_EVALUATION_OUTCOMES: TraceEvaluationOutcomeReactions = {
  recordCompleted: () =>
    Promise.reject(new Error("this trace_processing composition records no evaluation outcomes")),
  recordReportedBatch: () =>
    Promise.reject(new Error("this trace_processing composition records no evaluation outcomes")),
};

/** Trace pipeline name; shared by both full and producer-only registration shapes. */
const TRACE_PROCESSING_PIPELINE_NAME = "trace_processing";

export type EventingTracePipelineAdapterOptions = {
  spanStore: AppendStore<NormalizedSpan>;
  summaryStore: FoldProjectionStore<TraceSummaryData>;
  derivedStore: FoldProjectionStore<TraceAnalyticsData>;
  rollupStore: AppendStore<TraceAnalyticsRollupRow>;
  spanAnalyticsStore: AppendStore<SpanAnalyticsRow>;
  canonicalisation: TraceCanonicalisationService;
  ioExtraction: TraceIoExtraction;
  mediaReferences: TraceMediaReferenceResolver;
  modelCosts: TraceModelCost;
  spanNormalization: TraceSpanNormalization;
  prepareEventForProjection: (event: TraceProcessingEvent) => TraceProcessingEvent;
  recordSpanCommand: EventingRecordSpanAdapter;
  /** Evaluation's COMPLETED and REPORTED, recorded as outcomes on their traces (ADR-003). */
  evaluationOutcomes?: TraceEvaluationOutcomeReactions;
  spanCommandShardCount?: number;
};

function buildTracePipeline(options: EventingTracePipelineAdapterOptions) {
  const runtime = TraceProjectionRuntimeService.create({
    canonicalisation: options.canonicalisation,
    ioExtraction: options.ioExtraction,
    mediaReferences: options.mediaReferences,
    modelCosts: options.modelCosts,
    spanNormalization: options.spanNormalization,
  });

  const evaluationOutcomes = options.evaluationOutcomes ?? UNWIRED_EVALUATION_OUTCOMES;
  const spanCommandShardCount = clampSpanShardCount(options.spanCommandShardCount ?? 1);
  const recordSpanOptions: {
    deduplication: typeof RECORD_SPAN_DEDUPLICATION;
    getGroupKey?: (payload: RecordSpanCommandData) => string;
    coalesceMaxBatch: (payload: RecordSpanCommandData) => number;
    onExhausted: "dead-letter";
  } = {
    deduplication: RECORD_SPAN_DEDUPLICATION,
    coalesceMaxBatch: (payload) => (payload.spoolRef ? 1 : RECORD_SPAN_COALESCE_MAX_BATCH),
    // Order within a trace is not load-bearing: a spent span never blocks its trace (§9).
    onExhausted: "dead-letter",
  };
  if (spanCommandShardCount > 1) {
    recordSpanOptions.getGroupKey = (payload) =>
      spanCommandGroupKey({
        traceId: payload.span.traceId,
        spanId: payload.span.spanId,
        shardCount: spanCommandShardCount,
      });
  }

  // The annotation commands edit one trace's annotation set, so they share
  // the trace's lane: on separate groups a delete could precede its add.
  const commands = EventingTraceProcessingAdapter.create();

  return (
    definePipeline({
      name: TRACE_PROCESSING_PIPELINE_NAME,
      aggregate: defineAggregate({
        type: "trace",
      }),
    })
      .withEvents([
        spanReceivedEventSchema,
        spanRecordedEventSchema,
        topicAssignedEventSchema,
        logRecordReceivedEventSchema,
        logContributedEventSchema,
        metricDataPointCorrelatedEventSchema,
        originResolvedEventSchema,
        annotationAddedEventSchema,
        annotationRemovedEventSchema,
        annotationsBulkSyncedEventSchema,
        traceNameChangedEventSchema,
        evaluationOutcomeRecordedEventSchema,
      ])
      .withProjectionPayloadPreparation(options.prepareEventForProjection)
      .withClickHouseFoldProjection(
        TraceSummaryFoldProjection.create({
          store: options.summaryStore,
          traceCanonicalisation: options.canonicalisation,
          runtime,
        }),
      )
      .withClickHouseFoldProjection(
        TraceAnalyticsFoldProjection.create({
          store: options.derivedStore,
          traceCanonicalisation: options.canonicalisation,
          runtime,
        }),
      )
      .withClickHouseMapProjection(
        SpanStorageMapProjection.create({
          store: options.spanStore,
          spanCostService: runtime.spanCost,
          spanNormalization: runtime.spanNormalization,
        }),
      )
      .withClickHouseMapProjection(
        SpanAnalyticsMapProjection.create({
          store: options.spanAnalyticsStore,
          spanCostService: runtime.spanCost,
          spanNormalization: runtime.spanNormalization,
        }),
      )
      .withClickHouseMapProjection(
        TraceAnalyticsRollupMapProjection.create({
          store: options.rollupStore,
          spanCostService: runtime.spanCost,
          spanNormalization: runtime.spanNormalization,
        }),
      )
      .withCommandInstance({
        name: "recordSpan",
        handlerClass: EventingRecordSpanAdapter,
        instance: options.recordSpanCommand,
        options: recordSpanOptions,
      })
      .withCommandInstance({
        name: "importTraces",
        handlerClass: ImportTracesCommand,
        instance: ImportTracesCommand.create({
          recordSpan: options.recordSpanCommand,
          recordOutcome: EventingTraceEvaluationOutcomeAdapter.create(),
        }),
        // Each batch holds whole traces of its own: order between batches means nothing.
        options: { history: true, onExhausted: "dead-letter" },
      })
      .withCommand("assignTopic", EventingTraceTopicAdapter)
      .withCommand("recordLogContribution", commands.recordLogContributionCommand, {
        coalesceMaxBatch: TRACE_CORRELATION_COALESCE_MAX_BATCH,
      })
      .withCommand("recordMetricCorrelation", commands.recordMetricCorrelationCommand, {
        coalesceMaxBatch: TRACE_CORRELATION_COALESCE_MAX_BATCH,
      })
      .withCommand("resolveOrigin", EventingTraceOriginAdapter)
      .withCommand("addAnnotation", commands.addAnnotationCommand, {
        serializeByAggregate: true,
      })
      .withCommand("removeAnnotation", commands.removeAnnotationCommand, {
        serializeByAggregate: true,
      })
      .withCommand("bulkSyncAnnotations", commands.bulkSyncAnnotationsCommand, {
        serializeByAggregate: true,
      })
      .withCommand("changeTraceName", commands.changeTraceNameCommand)
      .withCommand("recordEvaluationOutcome", EventingTraceEvaluationOutcomeAdapter, {
        coalesceMaxBatch: TRACE_CORRELATION_COALESCE_MAX_BATCH,
        // Evaluation outcomes leave part of the project's slots to its new traces.
        limitedSlots: "first",
      })
      // A deliberate exception to "a peer subscriber writes its own row": the outcome is a trace
      // fact the trace fold reacts to, ordered with the trace's own events (trace ADR-003).
      .withPeerSubscriber("evaluationCompletedOutcome", {
        eventType: EVALUATION_COMPLETED_EVENT_TYPE,
        data: evaluationCompletedEventDataSchema.pick({
          evaluationId: true,
          status: true,
          passed: true,
          label: true,
        }),
        options: { limitedSlots: "first" },
        handle: (data, context) =>
          evaluationOutcomes.recordCompleted({
            data,
            context: {
              tenantId: context.tenantId,
              aggregateId: context.aggregateId,
              occurredAt: context.occurredAt,
              createdAt: context.createdAt,
              eventId: context.eventId,
            },
          }),
      })
      .withPeerSubscriber("evaluationReportedOutcome", {
        eventType: EVALUATION_REPORTED_EVENT_TYPE,
        data: evaluationReportedEventDataSchema.pick({
          evaluationId: true,
          evaluatorName: true,
          traceId: true,
          isGuardrail: true,
          status: true,
          passed: true,
          label: true,
          origin: true,
        }),
        handleBatch: (items) =>
          evaluationOutcomes.recordReportedBatch(
            // An audit judges a result again; the trace keeps the outcome it has.
            items
              .filter(({ data }) => !isAuditEvaluationOrigin(data.origin))
              .map(({ data, context }) => ({
                data,
                context: {
                  tenantId: context.tenantId,
                  aggregateId: context.aggregateId,
                  occurredAt: context.occurredAt,
                  createdAt: context.createdAt,
                  eventId: context.eventId,
                },
              })),
          ),
        options: {
          groupKeyFn: evaluationOutcomeGroupOf,
          limitedSlots: "first",
          coalesceMaxBatch: TRACE_CORRELATION_COALESCE_MAX_BATCH,
        },
      })
  );
}

/** Deliberate process-facing adapter for Trace's deterministic projections. */
export class EventingTracePipelineAdapter {
  private constructor(private readonly options: EventingTracePipelineAdapterOptions) {}

  static create(options: EventingTracePipelineAdapterOptions): EventingTracePipelineAdapter {
    return new EventingTracePipelineAdapter(options);
  }

  build(): ReturnType<typeof buildTracePipeline> {
    return buildTracePipeline(this.options);
  }
}

/** The exact definition Trace's builder produces, commands and projections
 * included. Type-preserves the commands (recordSpan as itself, not as union). */
export type TraceProcessingPipelineDefinition = ReturnType<
  ReturnType<EventingTracePipelineAdapter["build"]>["build"]
>;
