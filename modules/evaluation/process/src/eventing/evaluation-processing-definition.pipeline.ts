import {
  type CompleteEvaluationCommandData,
  type EvaluationRunData,
  EVALUATION_COMPLETED_EVENT_TYPE,
  EVALUATION_REPORTED_EVENT_TYPE,
  type EvaluationProcessingEvent,
  evaluationAttemptFailedEventSchema,
  evaluationScheduledEventSchema,
  evaluationStartedEventSchema,
  evaluationCompletedEventSchema,
  evaluationReportedEventSchema,
  type ExecuteEvaluationCommandData,
  type ReportEvaluationCommandData,
  type StartEvaluationCommandData,
} from "@langwatch/evaluation-contract";
import {
  type AppendStore,
  defineAggregate,
  definePipeline,
  type FoldProjectionStore,
  type LaneAlias,
  type Projection,
  type RetentionPolicyResolver,
  type StaticPipelineDefinition,
} from "@langwatch/eventing";
import { CANONICAL_LOG_RECORD_RECEIVED_EVENT_TYPE } from "@langwatch/log-contract";
import {
  COLLECTOR_EVALUATION_RECEIVED_EVENT_TYPE,
  ORIGIN_RESOLVED_EVENT_TYPE,
  SPAN_RECEIVED_EVENT_TYPE,
} from "@langwatch/trace-contract";

import { EvaluationCommandService } from "../services/evaluation-command.service.ts";
import type { EvaluationLifecycleService } from "../services/evaluation-lifecycle.service.ts";
import { EvaluationAnalyticsFoldProjection } from "./evaluation-analytics-fold.projection.ts";
import {
  EvaluationAnalyticsRollupMapProjection,
  type EvaluationAnalyticsRollupRow,
} from "./evaluation-analytics-rollup.projection.ts";
import type { EvaluationAnalyticsData } from "./evaluation-analytics-row.projection.ts";
import { ExecuteEvaluationCommand } from "./evaluation-execution.intent.ts";
import { EvaluationRunFoldProjection } from "./evaluation-run.projection.ts";
import {
  type createLogEvaluationResultReport,
  isLogEvaluationResult,
  LOG_EVALUATION_RESULT_DEDUP_TTL_MS,
  logEvaluationResultSchema,
} from "./log-evaluation-result.subscriber.ts";
import {
  type createTraceCollectorEvaluationReport,
  traceCollectorEvaluationSchema,
} from "./trace-collector-evaluation.subscriber.ts";
import {
  CUSTOM_EVAL_SYNC_DEDUP_TTL_MS,
  CUSTOM_EVAL_SYNC_DELAY_MS,
  type createTraceCustomEvaluationSync,
  hasSyncableEvaluations,
  traceCustomEvaluationSpanSchema,
  traceCustomEvaluationSyncDedupId,
} from "./trace-custom-evaluation-sync.subscriber.ts";
import {
  type createTraceEvaluationTrigger,
  isDispatchableTraceSpan,
  TRACE_EVALUATION_TRIGGER_SETTLE_MS,
  traceEvaluationTriggerOriginSchema,
  traceEvaluationTriggerSpanSchema,
} from "./trace-evaluation-trigger.subscriber.ts";

/**
 * Main's CIO_SYNC_DEBOUNCE_TTL_MS: an evaluation's completed and reported events tell
 * nurturing once.
 */
const LIFECYCLE_COMPLETED_DEDUP_TTL_MS = 300_000;

/** evaluation_processing as registered, its four commands named so their senders are typed. */
export type EvaluationProcessingPipeline = StaticPipelineDefinition<
  EvaluationProcessingEvent,
  Record<string, Projection>,
  | { name: "executeEvaluation"; payload: ExecuteEvaluationCommandData }
  | { name: "startEvaluation"; payload: StartEvaluationCommandData }
  | { name: "completeEvaluation"; payload: CompleteEvaluationCommandData }
  | { name: "reportEvaluation"; payload: ReportEvaluationCommandData }
>;

interface EvaluationProcessingPipelineDeps {
  evalRunStore: FoldProjectionStore<EvaluationRunData>;
  evaluationAnalyticsStore: FoldProjectionStore<EvaluationAnalyticsData>;
  evaluationAnalyticsRollupAppendStore: AppendStore<EvaluationAnalyticsRollupRow>;
  executeEvaluationCommand: ExecuteEvaluationCommand;
  /** Records evaluation's lifecycle facts; absent where nothing composes a lifecycle. */
  lifecycle?: Pick<EvaluationLifecycleService, "completed">;
  /** Each tenant's retention; absent where the process projects nothing. */
  retention?: RetentionPolicyResolver;
  /** Evaluation's reactions to trace's span facts (PC-3); absent where no trace pipeline runs. */
  traceReactions?: EvaluationTraceReactions;
  /** Evaluation's reaction to log's records; absent where no log pipeline runs. */
  logReactions?: EvaluationLogReactions;
}

/** The evaluations OpenTelemetry log records carry, as evaluation's own. */
export interface EvaluationLogReactions {
  evaluationResult: ReturnType<typeof createLogEvaluationResultReport>;
}

/** The on-message trigger and the SDK- and collector-reported evaluations, as evaluation's own. */
export interface EvaluationTraceReactions {
  evaluationTrigger: ReturnType<typeof createTraceEvaluationTrigger>;
  customEvaluationSync: ReturnType<typeof createTraceCustomEvaluationSync>;
  collectorEvaluation: ReturnType<typeof createTraceCollectorEvaluationReport>;
}

/**
 * Main hung the trigger and the SDK-evaluation sync on trace_processing as fold reactors; jobs it
 * queued there before the cut run on evaluation's lanes. Another trace event type the trigger saw
 * is acknowledged with a log line, as the trigger only ever acted on these two.
 */
export const MAIN_TRACE_REACTION_LANE_ALIASES: readonly LaneAlias[] = [
  {
    from: "trace_processing:reactor:evaluationTrigger",
    to: { jobType: "subscriber", lane: "traceEvaluationTrigger" },
    eventTypes: [SPAN_RECEIVED_EVENT_TYPE],
  },
  {
    from: "trace_processing:reactor:evaluationTrigger",
    to: { jobType: "subscriber", lane: "traceOriginEvaluationTrigger" },
    eventTypes: [ORIGIN_RESOLVED_EVENT_TYPE],
  },
  {
    from: "trace_processing:reactor:customEvaluationSync",
    to: { jobType: "subscriber", lane: "traceCustomEvaluationSync" },
    eventTypes: [SPAN_RECEIVED_EVENT_TYPE],
  },
];

/** One quiet window per trace and lane: main's evaluationTrigger dedup, split per event type. */
function settlePerTrace(lane: string) {
  return {
    delay: TRACE_EVALUATION_TRIGGER_SETTLE_MS,
    deduplication: {
      makeId: (event: { tenantId: string; aggregateId: string }) =>
        `subscriber:${lane}:${event.tenantId}:${String(event.aggregateId)}`,
      ttlMs: TRACE_EVALUATION_TRIGGER_SETTLE_MS,
    },
  };
}

/** Tracks evaluation lifecycle (scheduled → completed) via evaluation-level aggregates. */
export class EvaluationProcessingPipelineAdapter {
  static create(deps: EvaluationProcessingPipelineDeps): EvaluationProcessingPipelineAdapter {
    return new EvaluationProcessingPipelineAdapter(deps);
  }

  static createPipeline(
    deps: EvaluationProcessingPipelineDeps,
  ): ReturnType<EvaluationProcessingPipelineAdapter["build"]> {
    return EvaluationProcessingPipelineAdapter.create(deps).build();
  }

  private constructor(private readonly deps: EvaluationProcessingPipelineDeps) {}

  build(): EvaluationProcessingPipeline {
    const commands = EvaluationCommandService.create();

    const pipeline = definePipeline({
      name: "evaluation_processing",
      aggregate: defineAggregate({
        type: "evaluation",
      }),
    })
      .withEvents([
        evaluationScheduledEventSchema,
        evaluationStartedEventSchema,
        evaluationCompletedEventSchema,
        evaluationReportedEventSchema,
        evaluationAttemptFailedEventSchema,
      ])
      .withClickHouseFoldProjection(
        EvaluationRunFoldProjection.create({
          store: this.deps.evalRunStore,
        }),
      )
      .withClickHouseFoldProjection(
        EvaluationAnalyticsFoldProjection.create({
          store: this.deps.evaluationAnalyticsStore,
        }),
      )
      .withClickHouseMapProjection(
        EvaluationAnalyticsRollupMapProjection.create({
          store: this.deps.evaluationAnalyticsRollupAppendStore,
        }),
      )
      .withProjectionSubscriber("lifecycleCompleted", {
        fold: "evaluationRun",
        events: [EVALUATION_COMPLETED_EVENT_TYPE, EVALUATION_REPORTED_EVENT_TYPE],
        dedupId: (event) => `${event.tenantId}:${event.aggregateId}`,
        ttl: LIFECYCLE_COMPLETED_DEDUP_TTL_MS,
        handler: async (event, context) => {
          await this.deps.lifecycle?.completed({
            projectId: context.tenantId,
            run: context.state,
            occurredAt: event.occurredAt,
          });
        },
      })
      .withCommandInstance({
        name: "executeEvaluation",
        handlerClass: ExecuteEvaluationCommand,
        instance: this.deps.executeEvaluationCommand,
        options: {
          serializeByAggregate: true,
          delay: 30_000,
          deduplication: {
            makeId: ExecuteEvaluationCommand.makeJobId.bind(ExecuteEvaluationCommand),
            ttlMs: 30_000,
          },
        },
      })
      .withCommand("startEvaluation", commands.start, {
        serializeByAggregate: true,
      })
      .withCommand("completeEvaluation", commands.complete, {
        serializeByAggregate: true,
      })
      .withCommand("reportEvaluation", commands.report, {
        serializeByAggregate: true,
      });
    const { retention, traceReactions, logReactions } = this.deps;
    const reacting =
      traceReactions === undefined
        ? pipeline
        : pipeline
            .withPeerSubscriber("traceEvaluationTrigger", {
              eventType: SPAN_RECEIVED_EVENT_TYPE,
              data: traceEvaluationTriggerSpanSchema,
              options: {
                ...settlePerTrace("traceEvaluationTrigger"),
                enqueue: { filter: isDispatchableTraceSpan },
              },
              handle: (data, context) =>
                traceReactions.evaluationTrigger({
                  tenantId: String(context.tenantId),
                  traceId: String(context.aggregateId),
                  event: {
                    type: SPAN_RECEIVED_EVENT_TYPE,
                    occurredAt: context.occurredAt,
                    spanAttributes: data.span.attributes,
                  },
                  ...(context.deliveryAttempt !== undefined && {
                    deliveryAttempt: context.deliveryAttempt,
                  }),
                }),
            })
            .withPeerSubscriber("traceOriginEvaluationTrigger", {
              eventType: ORIGIN_RESOLVED_EVENT_TYPE,
              data: traceEvaluationTriggerOriginSchema,
              options: settlePerTrace("traceOriginEvaluationTrigger"),
              handle: (_data, context) =>
                traceReactions.evaluationTrigger({
                  tenantId: String(context.tenantId),
                  traceId: String(context.aggregateId),
                  event: { type: ORIGIN_RESOLVED_EVENT_TYPE, occurredAt: context.occurredAt },
                  ...(context.deliveryAttempt !== undefined && {
                    deliveryAttempt: context.deliveryAttempt,
                  }),
                }),
            })
            .withPeerSubscriber("traceCustomEvaluationSync", {
              eventType: SPAN_RECEIVED_EVENT_TYPE,
              data: traceCustomEvaluationSpanSchema,
              options: {
                delay: CUSTOM_EVAL_SYNC_DELAY_MS,
                deduplication: {
                  makeId: (event) =>
                    traceCustomEvaluationSyncDedupId({
                      tenantId: String(event.tenantId),
                      aggregateId: String(event.aggregateId),
                      id: event.id,
                    }),
                  ttlMs: CUSTOM_EVAL_SYNC_DEDUP_TTL_MS,
                },
                enqueue: { filter: hasSyncableEvaluations },
              },
              handle: (data, context) =>
                traceReactions.customEvaluationSync({
                  tenantId: String(context.tenantId),
                  traceId: String(context.aggregateId),
                  occurredAt: context.occurredAt,
                  span: data.span,
                }),
            })
            .withPeerSubscriber("traceCollectorEvaluation", {
              eventType: COLLECTOR_EVALUATION_RECEIVED_EVENT_TYPE,
              data: traceCollectorEvaluationSchema,
              handle: (data, context) =>
                traceReactions.collectorEvaluation({ ...data, tenantId: String(context.tenantId) }),
            })
            .withLaneAliases(MAIN_TRACE_REACTION_LANE_ALIASES);
    const logReacting =
      logReactions === undefined
        ? reacting
        : reacting.withPeerSubscriber("logEvaluationResult", {
            eventType: CANONICAL_LOG_RECORD_RECEIVED_EVENT_TYPE,
            data: logEvaluationResultSchema,
            options: {
              deduplication: {
                makeId: (event) =>
                  `subscriber:logEvaluationResult:${event.tenantId}:${String(event.aggregateId)}`,
                ttlMs: LOG_EVALUATION_RESULT_DEDUP_TTL_MS,
              },
              enqueue: { filter: isLogEvaluationResult },
            },
            handle: (record, context) =>
              logReactions.evaluationResult({ tenantId: String(context.tenantId), record }),
          });
    return (retention === undefined ? logReacting : logReacting.withRetention(retention)).build();
  }
}

export const createEvaluationProcessingPipeline =
  EvaluationProcessingPipelineAdapter.createPipeline.bind(EvaluationProcessingPipelineAdapter);
