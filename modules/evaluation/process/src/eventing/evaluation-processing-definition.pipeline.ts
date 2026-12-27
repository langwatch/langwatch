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
  type ImportEvaluationsCommandData,
  isEvaluationReportedEvent,
  isUnreactedEvaluationReport,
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

import type { EvaluationDependentDispatchService } from "../features/dependent/services/evaluation-dependent-dispatch.service.ts";
import { EvaluationCommandService } from "../services/evaluation-command.service.ts";
import type { EvaluationErasedTraceService } from "../services/evaluation-erased-trace.service.ts";
import type { EvaluationLifecycleService } from "../services/evaluation-lifecycle.service.ts";
import { EvaluationAnalyticsFoldProjection } from "./evaluation-analytics-fold.projection.ts";
import {
  EvaluationAnalyticsRollupMapProjection,
  type EvaluationAnalyticsRollupRow,
} from "./evaluation-analytics-rollup.projection.ts";
import type { EvaluationAnalyticsData } from "./evaluation-analytics-row.projection.ts";
import { ExecuteEvaluationCommand } from "./evaluation-execution.intent.ts";
import { ImportEvaluationsCommand } from "./evaluation-import.commands.ts";
import { EvaluationOfKeptTraceCommand } from "./evaluation-of-kept-trace.intent.ts";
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
 * The settled-evaluation subscriber this release retired: digest and nurturing read
 * lw.evaluation.reported themselves. Its queued jobs drain for one release.
 */
const RETIRED_LIFECYCLE_LANE_ALIASES: readonly LaneAlias[] = [
  {
    from: "evaluation_processing:reactor:lifecycleCompleted",
    to: { jobType: "subscriber", lane: "lifecycleCompletedDrain" },
    data: (stored) => drainedLifecycleBody(stored),
  },
];

/** Event metadata naming the trace of the run a retired lifecycle job held when it was queued. */
const QUEUED_RUN_TRACE_ID_METADATA = "queuedRunTraceId";

/**
 * A retired lifecycle job's event, carrying the trace of the run it held: a completed event names
 * no trace, and the drain needs it to tell an erased run from one not folded yet.
 */
function drainedLifecycleBody(stored: unknown): unknown {
  if (!isRecord(stored) || !isRecord(stored.event)) return stored;
  const traceId = isRecord(stored.foldState) ? stored.foldState.traceId : undefined;
  if (typeof traceId !== "string" || traceId === "") return stored.event;
  const metadata = isRecord(stored.event.metadata) ? stored.event.metadata : {};
  return { ...stored.event, metadata: { ...metadata, [QUEUED_RUN_TRACE_ID_METADATA]: traceId } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** evaluation_processing as registered, its four commands named so their senders are typed. */
export type EvaluationProcessingPipeline = StaticPipelineDefinition<
  EvaluationProcessingEvent,
  Record<string, Projection>,
  | { name: "executeEvaluation"; payload: ExecuteEvaluationCommandData }
  | { name: "startEvaluation"; payload: StartEvaluationCommandData }
  | { name: "completeEvaluation"; payload: CompleteEvaluationCommandData }
  | { name: "reportEvaluation"; payload: ReportEvaluationCommandData }
  | { name: "importEvaluations"; payload: ImportEvaluationsCommandData }
>;

interface EvaluationProcessingPipelineDeps {
  evalRunStore: FoldProjectionStore<EvaluationRunData>;
  evaluationAnalyticsStore: FoldProjectionStore<EvaluationAnalyticsData>;
  evaluationAnalyticsRollupAppendStore: AppendStore<EvaluationAnalyticsRollupRow>;
  executeEvaluationCommand: ExecuteEvaluationCommand;
  /** Which started and reported evaluations are of a trace deleted forever, and go unrecorded. */
  erasedTraces: Pick<EvaluationErasedTraceService, "isErased" | "withoutErased">;
  /** Records evaluation's lifecycle facts; absent where nothing composes a lifecycle. */
  lifecycle?: Pick<EvaluationLifecycleService, "completed">;
  /** Each tenant's retention; absent where the process projects nothing. */
  retention?: RetentionPolicyResolver;
  /** Evaluation's reactions to trace's and log's facts (PC-3); absent where neither runs. */
  peerReactions?: EvaluationPeerReactions;
  /** Queues the evaluations that run after a reported result (ADR-254); absent where none run. */
  dependents?: Pick<EvaluationDependentDispatchService, "dispatch">;
}

/** A reported result is acknowledged once per evaluation for this long. */
const DEPENDENT_EVALUATIONS_DEDUP_TTL_MS = 300_000;

/**
 * A result recorded as having nothing run after it queues no dependent job; one that says
 * nothing (an older event, a replay, an SDK report) is offered as before. ADR-254.
 */
export function mayHaveDependents(event: EvaluationProcessingEvent): boolean {
  if (isUnreactedEvaluationReport(event)) return false;
  return !isEvaluationReportedEvent(event) || event.data.hasDependents !== false;
}

/** The on-message trigger and the evaluations spans, the collector and log records report. */
export interface EvaluationPeerReactions {
  evaluationTrigger: ReturnType<typeof createTraceEvaluationTrigger>;
  customEvaluationSync: ReturnType<typeof createTraceCustomEvaluationSync>;
  collectorEvaluation: ReturnType<typeof createTraceCollectorEvaluationReport>;
  logEvaluationResult: ReturnType<typeof createLogEvaluationResultReport>;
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
    const { erasedTraces } = this.deps;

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
      .withEventSubscriber("lifecycleCompletedDrain", {
        name: "lifecycleCompletedDrain",
        eventTypes: [EVALUATION_COMPLETED_EVENT_TYPE, EVALUATION_REPORTED_EVENT_TYPE],
        // Takes only the jobs the previous release queued under lifecycleCompleted.
        options: { enqueue: { filter: () => false }, limitedSlots: "first" },
        handle: (event) => this.drainLifecycleCompleted(event),
      })
      .withCommandInstance({
        name: "executeEvaluation",
        handlerClass: ExecuteEvaluationCommand,
        instance: this.deps.executeEvaluationCommand,
        options: {
          serializeByAggregate: true,
          // One run waits up to minutes for its judge, code or langevals call. Whatever reads its
          // result is limited too, as "first", so new traces keep a part of the project's slots.
          limitedSlots: true,
          delay: 30_000,
          deduplication: {
            makeId: ExecuteEvaluationCommand.makeJobId.bind(ExecuteEvaluationCommand),
            ttlMs: 30_000,
          },
        },
      })
      .withCommandInstance({
        name: "startEvaluation",
        handlerClass: commands.start,
        instance: EvaluationOfKeptTraceCommand.create({
          handler: new commands.start(),
          erasedTraces,
        }),
        options: { serializeByAggregate: true },
      })
      .withCommand("completeEvaluation", commands.complete, {
        serializeByAggregate: true,
      })
      .withCommandInstance({
        name: "reportEvaluation",
        handlerClass: commands.report,
        instance: EvaluationOfKeptTraceCommand.create({
          handler: new commands.report(),
          erasedTraces,
        }),
        options: { serializeByAggregate: true },
      })
      .withCommandInstance({
        name: "importEvaluations",
        handlerClass: ImportEvaluationsCommand,
        instance: ImportEvaluationsCommand.create({ report: new commands.report(), erasedTraces }),
        // Each batch holds whole evaluations of its own: order between batches means nothing.
        options: { history: true, onExhausted: "dead-letter" },
      });
    const { retention, peerReactions, dependents } = this.deps;
    const reacting =
      peerReactions === undefined
        ? pipeline
        : pipeline
            .withPeerSubscriber("traceEvaluationTrigger", {
              eventType: SPAN_RECEIVED_EVENT_TYPE,
              data: traceEvaluationTriggerSpanSchema,
              options: {
                ...settlePerTrace("traceEvaluationTrigger"),
                enqueue: { filter: isDispatchableTraceSpan },
                // Reads the trace's folded summary when it runs: order is not load-bearing (§9).
                onExhausted: "dead-letter",
              },
              handle: (data, context) =>
                peerReactions.evaluationTrigger({
                  tenantId: String(context.tenantId),
                  traceId: String(context.aggregateId),
                  event: {
                    type: SPAN_RECEIVED_EVENT_TYPE,
                    occurredAt: context.occurredAt,
                    createdAt: context.createdAt,
                    spanAttributes: data.span.attributes,
                  },
                }),
            })
            .withPeerSubscriber("traceOriginEvaluationTrigger", {
              eventType: ORIGIN_RESOLVED_EVENT_TYPE,
              data: traceEvaluationTriggerOriginSchema,
              options: settlePerTrace("traceOriginEvaluationTrigger"),
              handle: (data, context) =>
                peerReactions.evaluationTrigger({
                  tenantId: String(context.tenantId),
                  traceId: String(context.aggregateId),
                  event: {
                    type: ORIGIN_RESOLVED_EVENT_TYPE,
                    occurredAt: context.occurredAt,
                    createdAt: context.createdAt,
                    origin: data.origin,
                  },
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
                peerReactions.customEvaluationSync({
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
                peerReactions.collectorEvaluation({ ...data, tenantId: String(context.tenantId) }),
            })
            .withPeerSubscriber("logEvaluationResult", {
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
                peerReactions.logEvaluationResult({ tenantId: String(context.tenantId), record }),
            });
    const withDependents =
      dependents === undefined
        ? reacting
        : reacting.withEventSubscriber("dependentEvaluations", {
            name: "dependentEvaluations",
            eventTypes: [EVALUATION_REPORTED_EVENT_TYPE],
            options: {
              deduplication: {
                makeId: (event) =>
                  `subscriber:dependentEvaluations:${event.tenantId}:${event.aggregateId}`,
                ttlMs: DEPENDENT_EVALUATIONS_DEDUP_TTL_MS,
              },
              enqueue: { filter: mayHaveDependents },
              limitedSlots: "first",
            },
            handle: async (event) => {
              if (!isEvaluationReportedEvent(event)) return;
              await dependents.dispatch({
                tenantId: String(event.tenantId),
                result: event.data,
                occurredAt: event.occurredAt,
              });
            },
          });
    const aliased = withDependents.withLaneAliases([
      ...(peerReactions === undefined ? [] : MAIN_TRACE_REACTION_LANE_ALIASES),
      ...RETIRED_LIFECYCLE_LANE_ALIASES,
    ]);
    return (retention === undefined ? aliased : aliased.withRetention(retention)).build();
  }

  /**
   * A settled-evaluation job the previous release queued: its run, as the fold holds it, is
   * recorded as before. A run of an erased trace is acknowledged with no fact; a run not folded
   * yet throws, so the job is delivered again.
   */
  private async drainLifecycleCompleted(event: EvaluationProcessingEvent): Promise<void> {
    const { lifecycle, evalRunStore } = this.deps;
    if (!lifecycle) return;
    const aggregateId = String(event.aggregateId);
    const read = await evalRunStore.get(aggregateId, { aggregateId, tenantId: event.tenantId });
    if (read.kind === "empty") {
      if (await this.isOfErasedTrace(event)) return;
      throw new Error(`Evaluation run ${aggregateId} is not folded yet; its fact waits for it`);
    }
    await lifecycle.completed({
      projectId: String(event.tenantId),
      run: read.state,
      occurredAt: event.occurredAt,
    });
  }

  /** Whether the event's run is of a trace deleted forever, its fold rows erased with it. */
  private async isOfErasedTrace(event: EvaluationProcessingEvent): Promise<boolean> {
    const queued = event.metadata?.[QUEUED_RUN_TRACE_ID_METADATA];
    const traceId = isEvaluationReportedEvent(event) ? (event.data.traceId ?? queued) : queued;
    if (typeof traceId !== "string" || traceId === "") return false;
    return this.deps.erasedTraces.isErased({ tenantId: String(event.tenantId), traceId });
  }
}

export const createEvaluationProcessingPipeline =
  EvaluationProcessingPipelineAdapter.createPipeline.bind(EvaluationProcessingPipelineAdapter);
