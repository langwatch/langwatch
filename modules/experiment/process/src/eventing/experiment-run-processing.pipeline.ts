/**
 * Experiment's run pipeline, ported from the deleted `ExperimentWorkerFeatureInstaller`:
 * the app builds the definition, and the senders are bound back to it once registered.
 */
import {
  type AppendStore,
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
  type FoldProjectionStore,
  type LaneAlias,
  type Projection,
  type RetentionPolicyResolver,
  type StaticPipelineDefinition,
} from "@langwatch/eventing";
import { SPAN_RECEIVED_EVENT_TYPE } from "@langwatch/trace-contract";

import type { ExperimentModule } from "../app/experiment.app.ts";
import type {
  ExperimentRunPlanFoldState,
  ExperimentRunProgressState,
} from "../repositories/experiment-run-fold.repository.ts";
import { EXPERIMENT_RUN_RESULT_COALESCE_MAX_BATCH } from "../rules/experiment-run-event-types.rules.ts";
import {
  createExperimentRunActivitySubscriber,
  type ExperimentRunActivityRecorder,
} from "./experiment-run-activity.subscriber.ts";
import {
  ExecuteExperimentCellCommand,
  type ExecuteExperimentCellCommandData,
  executeExperimentCellJobId,
} from "./experiment-run-cell.commands.ts";
import {
  type AbortRequestedEventData,
  type CellFinishedEventData,
  type EvaluatorResultEventData,
  type ExperimentRunCompletedEventData,
  type ExperimentRunProcessingEvent,
  type ExperimentRunStartedEventData,
  type TargetResultEventData,
  type TraceMetricsComputedEventData,
  type WorkflowEvaluationRequestedEventData,
  abortRequestedEventSchema,
  cellFinishedEventSchema,
  evaluatorResultEventSchema,
  experimentRunCompletedEventSchema,
  experimentRunStartedEventSchema,
  targetResultEventSchema,
  traceMetricsComputedEventSchema,
  workflowEvaluationRequestedEventSchema,
} from "./experiment-run-events.process.ts";
import {
  type ExperimentRunExecutionEffects,
  experimentRunExecutionProcess,
} from "./experiment-run-execution.process.ts";
import { EXPERIMENT_RUN_EXECUTION_PROCESS_NAME } from "./experiment-run-execution.schemas.ts";
import type { ExperimentRunProgressSubscriber } from "./experiment-run-frames.subscriber.ts";
import { ExperimentRunPlanFoldProjection } from "./experiment-run-plan.projection.ts";
import {
  AbortExperimentRunCommand,
  CompleteExperimentRunCommand,
  ComputeExperimentRunMetricsCommand,
  evaluatorResultIdentity,
  FailExperimentCellCommand,
  RecordEvaluatorResultCommand,
  RecordTargetResultCommand,
  RequestWorkflowEvaluationCommand,
  RESENT_RESULT_DEDUPLICATION,
  resentResultId,
  StartExperimentRunCommand,
  targetResultIdentity,
} from "./experiment-run-processing.commands.ts";
import { ExperimentRunProgressFoldProjection } from "./experiment-run-progress.projection.ts";
import {
  type ClickHouseExperimentRunResultRecord,
  ExperimentRunResultStorageMapProjection,
} from "./experiment-run-result-storage.projection.ts";
import {
  type ExperimentRunStateData,
  ExperimentRunStateFoldProjection,
} from "./experiment-run-state.projection.ts";
import {
  carriesExperimentRunMarker,
  EXPERIMENT_TRACE_METRICS_SETTLE_MS,
  experimentTraceSpanSchema,
} from "./experiment-trace-metrics.subscriber.ts";
import {
  createWorkflowEvaluationRequestedSubscriber,
  type WorkflowEvaluationRunner,
} from "./experiment-workflow-evaluation.subscriber.ts";

export const experimentRunProcessingEventing = defineEventingModule({
  pipeline: "experiment_run_processing",
  build: ({ app, eventStore }: EventingSetup<never, ExperimentModule>) =>
    app.eventingPipeline({ eventStore }),
  connect: ({ app, commands }) => app.connectCommands(commands),
});

interface ClickhouseExperimentRunProcessingRepository {
  experimentRunStateFoldStore: FoldProjectionStore<ExperimentRunStateData>;
  experimentRunItemAppendStore: AppendStore<ClickHouseExperimentRunResultRecord>;
  /** Runs a requested workflow evaluation; hosted only where the pipeline is drained. */
  workflowEvaluations: WorkflowEvaluationRunner;
  /** The run's plan, written once, and the progress its cells read (spec section 7). */
  experimentRunPlanFoldStore: FoldProjectionStore<ExperimentRunPlanFoldState>;
  experimentRunProgressFoldStore: FoldProjectionStore<ExperimentRunProgressState>;
  /** Runs one cell where the pipeline is drained. */
  executeCell: ExecuteExperimentCellCommand;
  /** What the run's execution manager's intents send. */
  runExecution: ExperimentRunExecutionEffects;
  /** The progress fold's reaction: each event's frames, live on the run's channel. */
  runFrames: ExperimentRunProgressSubscriber;
  /** Counts a run as active from its start to its completion, for later runs' concurrency. */
  runActivity: ExperimentRunActivityRecorder;
  /** Trace's settled experiment trace, read back and folded into its run's cost. */
  traceMetricsSync: (input: {
    tenantId: string;
    traceId: string;
    occurredAt?: number;
  }) => Promise<void>;
  /** Each tenant's retention, stamped on the run rows in place of the default (§9). */
  retention?: RetentionPolicyResolver;
}

export type ExperimentRunProcessingPipeline = StaticPipelineDefinition<
  ExperimentRunProcessingEvent,
  Record<string, Projection>,
  | { name: "startExperimentRun"; payload: ExperimentRunStartedEventData }
  | { name: "recordTargetResult"; payload: TargetResultEventData }
  | { name: "recordEvaluatorResult"; payload: EvaluatorResultEventData }
  | { name: "computeExperimentRunMetrics"; payload: TraceMetricsComputedEventData }
  | { name: "completeExperimentRun"; payload: ExperimentRunCompletedEventData }
  | { name: "requestWorkflowEvaluation"; payload: WorkflowEvaluationRequestedEventData }
  | { name: "failExperimentCell"; payload: CellFinishedEventData }
  | { name: "abortExperimentRun"; payload: AbortRequestedEventData }
  | { name: "executeExperimentCell"; payload: ExecuteExperimentCellCommandData }
>;

/**
 * Main's trace-side `experimentMetricsSync` reactor is this pipeline's peer lane now. The lane
 * reads only the trace's tenant and id, so a span_received job runs as it was queued; a job of
 * another event type is acknowledged with a log line, as scenario's `simulationMetricsSync` is.
 */
export const MAIN_TRACE_METRICS_LANE_ALIASES: readonly LaneAlias[] = [
  {
    from: "trace_processing:reactor:experimentMetricsSync",
    to: { jobType: "subscriber", lane: "traceSpanMetricsSync" },
    eventTypes: [SPAN_RECEIVED_EVENT_TYPE],
  },
];

/** The run pipeline over the stores a deployment composed for it. */
export function buildExperimentRunProcessingPipeline(
  deps: ClickhouseExperimentRunProcessingRepository,
): ExperimentRunProcessingPipeline {
  const builder = definePipeline({
    name: "experiment_run_processing",
    aggregate: defineAggregate({
      type: "experiment_run",
    }),
  })
    .withEvents([
      experimentRunStartedEventSchema,
      targetResultEventSchema,
      evaluatorResultEventSchema,
      traceMetricsComputedEventSchema,
      experimentRunCompletedEventSchema,
      workflowEvaluationRequestedEventSchema,
      cellFinishedEventSchema,
      abortRequestedEventSchema,
    ])
    .withClickHouseFoldProjection(
      ExperimentRunStateFoldProjection.create({
        store: deps.experimentRunStateFoldStore,
      }),
    )
    .withClickHouseFoldProjection(
      ExperimentRunPlanFoldProjection.create({ store: deps.experimentRunPlanFoldStore }),
    )
    .withClickHouseFoldProjection(
      ExperimentRunProgressFoldProjection.create({ store: deps.experimentRunProgressFoldStore }),
    )
    .withClickHouseMapProjection(
      ExperimentRunResultStorageMapProjection.create({
        store: deps.experimentRunItemAppendStore,
      }),
    )
    .withEventSubscriber(
      "workflowEvaluationRequested",
      createWorkflowEvaluationRequestedSubscriber(deps.workflowEvaluations),
    )
    .withEventSubscriber(
      "experimentRunActivity",
      createExperimentRunActivitySubscriber(deps.runActivity),
    )
    .withProcessManager(
      EXPERIMENT_RUN_EXECUTION_PROCESS_NAME,
      experimentRunExecutionProcess(deps.runExecution),
    )
    .withProjectionSubscriber(deps.runFrames.name, deps.runFrames.spec)
    .withPeerSubscriber("traceSpanMetricsSync", {
      eventType: SPAN_RECEIVED_EVENT_TYPE,
      data: experimentTraceSpanSchema,
      options: {
        delay: EXPERIMENT_TRACE_METRICS_SETTLE_MS,
        deduplication: {
          makeId: (event) =>
            `subscriber:traceSpanMetricsSync:${event.tenantId}:${String(event.aggregateId)}`,
          ttlMs: EXPERIMENT_TRACE_METRICS_SETTLE_MS,
        },
        enqueue: { filter: carriesExperimentRunMarker },
        // Recomputes the trace's cost once per run and trace: order is not load-bearing (§9).
        onExhausted: "dead-letter",
      },
      handle: (_data, context) =>
        deps.traceMetricsSync({
          tenantId: String(context.tenantId),
          traceId: String(context.aggregateId),
          occurredAt: context.occurredAt,
        }),
    })
    .withLaneAliases(MAIN_TRACE_METRICS_LANE_ALIASES);

  // ADR-066 pillar 2: a row's results share one group, so a backed-up row appends them in one
  // insert. Safe to fold: each result handler derives its event from its own command alone.
  return (deps.retention ? builder.withRetention(deps.retention) : builder)
    .withCommand("startExperimentRun", StartExperimentRunCommand)
    .withCommand("recordTargetResult", RecordTargetResultCommand, {
      coalesceMaxBatch: EXPERIMENT_RUN_RESULT_COALESCE_MAX_BATCH,
      deduplication: {
        ...RESENT_RESULT_DEDUPLICATION,
        makeId: (result) => resentResultId({ identity: targetResultIdentity(result), result }),
      },
    })
    .withCommand("recordEvaluatorResult", RecordEvaluatorResultCommand, {
      coalesceMaxBatch: EXPERIMENT_RUN_RESULT_COALESCE_MAX_BATCH,
      deduplication: {
        ...RESENT_RESULT_DEDUPLICATION,
        makeId: (result) => resentResultId({ identity: evaluatorResultIdentity(result), result }),
      },
    })
    .withCommand("computeExperimentRunMetrics", ComputeExperimentRunMetricsCommand)
    .withCommand("completeExperimentRun", CompleteExperimentRunCommand)
    .withCommand("requestWorkflowEvaluation", RequestWorkflowEvaluationCommand)
    .withCommand("failExperimentCell", FailExperimentCellCommand)
    .withCommand("abortExperimentRun", AbortExperimentRunCommand)
    .withCommandInstance({
      name: "executeExperimentCell",
      handlerClass: ExecuteExperimentCellCommand,
      instance: deps.executeCell,
      options: { deduplication: { makeId: executeExperimentCellJobId, ttlMs: 60_000 } },
    })
    .build();
}
