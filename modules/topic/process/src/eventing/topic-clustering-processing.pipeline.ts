import {
  EVALUATION_REPORTED_EVENT_TYPE,
  evaluationReportedEventDataSchema,
} from "@langwatch/evaluation-contract";
/**
 * Topic clustering's pipeline, ported from main's deleted `PrismaTopicServerInstallerRepository`:
 * the app builds the definition, and the senders are bound back to it once registered.
 */
import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
  type LaneAlias,
  type RetentionPolicyResolver,
  type StateProjectionStore,
} from "@langwatch/eventing";

import type { TopicModule } from "../app/topic.app.ts";
import type { TopicRepositories } from "../repositories/topic.repositories.ts";
import { TOPIC_CLUSTERING_PROCESS_NAME } from "../rules/topic-clustering-process.rules.ts";
import type { TopicEvaluationAssignmentService } from "../services/topic-evaluation-assignment.service.ts";
import {
  type TopicClusteringRunHistoryData,
  TopicClusteringRunHistoryFoldProjection,
} from "./topic-clustering-run-history.projection.ts";
import {
  type TopicClusteringRunStatusData,
  TopicClusteringRunStatusFoldProjection,
} from "./topic-clustering-run-status.projection.ts";
import { runTopicModelSeed, type TopicClusteringSeeds } from "./topic-clustering-seed.intent.ts";
import {
  TOPIC_CLUSTERING_SEED_INITIAL_STATE,
  TOPIC_CLUSTERING_SEED_INTERVAL_MS,
  TOPIC_CLUSTERING_SEED_PROCESS_NAME,
  topicClusteringSeedStateSchema,
  topicClusteringSeedSchema,
  topicClusteringSeedWake,
} from "./topic-clustering-seed.process.ts";
import {
  TopicClusteringRequestedEventSchema,
  TopicClusteringRunStartedEventSchema,
  TopicClusteringRunCompletedEventSchema,
  TopicClusteringRunFailedEventSchema,
  TopicClusteringTopicsRecordedEventSchema,
} from "./topic-clustering.events.ts";
import { RecordTopicsCommand, recordTopicsDedupeId } from "./topic-clustering.intent.ts";
import { topicClusteringProcessManager } from "./topic-clustering.process.ts";
import { type TopicModelData, TopicModelFoldProjection } from "./topic-model.projection.ts";

const TOPIC_CLUSTERING_PIPELINE_NAME = "topic_clustering_processing";

/** What the releases that ran the daily clustering may have left queued: acknowledged unrun. */
const RETIRED_LANES: readonly LaneAlias[] = [
  "topic_clustering_processing:command:requestClustering",
  "topic_clustering_processing:command:recordClusteringRunStarted",
  "topic_clustering_processing:command:recordClusteringRunCompleted",
  "topic_clustering_processing:command:recordClusteringRunFailed",
  "global:subscriber:topic_clustering_processing.topicClusteringFirstTraceBootstrap",
  "global:subscriber:topic_clustering_processing.topicClusteringTraceReceivedBootstrap",
].map((from) => ({ from, tombstone: "the daily topic clustering no longer runs (ADR-266)" }));

interface TopicClusteringProcessingPipelineDeps {
  /** Each tenant's retention, stamped on the clustering event rows. */
  retention?: RetentionPolicyResolver;
  /** Postgres run-status read model behind the settings page (ADR-051 §7). */
  topicClusteringRunStatusStore: StateProjectionStore<TopicClusteringRunStatusData>;
  /** Postgres run-history read model (audit; bounded, newest first). */
  topicClusteringRunHistoryStore: StateProjectionStore<TopicClusteringRunHistoryData>;
  /** Write-through store for the topic model (the Topic table + cursor). */
  topicModelStore: StateProjectionStore<TopicModelData>;
  /** The legacy topic-model seed, run once across the fleet per wake. */
  seeds: TopicClusteringSeeds;
  /** Lands the default topic evaluation's results on the topic model and TopicId (ADR-266). */
  evaluationTopics: Pick<TopicEvaluationAssignmentService, "assign">;
}

/** The topic_clustering_processing pipeline definition itself, built once per deps. */
const buildTopicClusteringProcessingPipeline = (deps: TopicClusteringProcessingPipelineDeps) => {
  const pipeline = definePipeline({
    name: TOPIC_CLUSTERING_PIPELINE_NAME,
    aggregate: defineAggregate({
      type: "topic_clustering",
    }),
  })
    .withEvents([
      TopicClusteringRequestedEventSchema,
      TopicClusteringRunStartedEventSchema,
      TopicClusteringRunCompletedEventSchema,
      TopicClusteringRunFailedEventSchema,
      TopicClusteringTopicsRecordedEventSchema,
    ])
    .withPostgresProjection(
      TopicClusteringRunStatusFoldProjection.create({
        store: deps.topicClusteringRunStatusStore,
      }),
    )
    .withPostgresProjection(
      TopicClusteringRunHistoryFoldProjection.create({
        store: deps.topicClusteringRunHistoryStore,
      }),
    )
    .withPostgresProjection(TopicModelFoldProjection.create({ store: deps.topicModelStore }))
    .withCommand("recordTopics", RecordTopicsCommand, {
      // Suppress duplicate appends for the same dedupeKey at enqueue (the
      // boot seed racing the write-path seed, or a retried page). TTL-bound
      // and best-effort — the fold's stale-seed guard is the correctness
      // backstop (topic-model.projection.ts).
      deduplication: {
        makeId: recordTopicsDedupeId,
        ttlMs: 60_000,
      },
    })
    .withProcessManager(TOPIC_CLUSTERING_PROCESS_NAME, topicClusteringProcessManager())
    .withProcessManager(TOPIC_CLUSTERING_SEED_PROCESS_NAME, (pm) =>
      pm
        .state(topicClusteringSeedStateSchema, TOPIC_CLUSTERING_SEED_INITIAL_STATE)
        .intent("seedTopicModels", topicClusteringSeedSchema, runTopicModelSeed(deps.seeds))
        // Only an earlier release's last wake asks for this pass; accepting it keeps it off retries.
        .intent("seedSchedules", topicClusteringSeedSchema, () => Promise.resolve())
        .schedule({ everyMs: TOPIC_CLUSTERING_SEED_INTERVAL_MS })
        .onWake(topicClusteringSeedWake),
    )
    // The readers read the default topic evaluation's topics through the topic model and TopicId.
    .withPeerSubscriber("topicDefaultEvaluationAssignment", {
      eventType: EVALUATION_REPORTED_EVENT_TYPE,
      data: evaluationReportedEventDataSchema.pick({
        evaluatorId: true,
        evaluatorType: true,
        traceId: true,
        status: true,
        label: true,
        origin: true,
      }),
      options: { limitedSlots: "first" },
      handle: (result, context) =>
        deps.evaluationTopics.assign({
          projectId: context.tenantId,
          eventId: context.eventId,
          occurredAt: context.occurredAt,
          result,
        }),
    })
    .withLaneAliases(RETIRED_LANES);
  return (deps.retention ? pipeline.withRetention(deps.retention) : pipeline).build();
};

export type TopicClusteringProcessingPipelineDefinition = ReturnType<
  typeof buildTopicClusteringProcessingPipeline
>;

export function createTopicClusteringProcessingPipeline(
  deps: TopicClusteringProcessingPipelineDeps,
): TopicClusteringProcessingPipelineDefinition {
  return buildTopicClusteringProcessingPipeline(deps);
}

/** Passive in the api process, which only sends; the worker folds. */
export const topicClusteringEventing = defineEventingModule({
  pipeline: TOPIC_CLUSTERING_PIPELINE_NAME,
  build: ({ app }: EventingSetup<TopicRepositories, TopicModule>) => app.eventingPipeline(),
  connect: ({ app, commands }) => app.connectCommands(commands),
});
