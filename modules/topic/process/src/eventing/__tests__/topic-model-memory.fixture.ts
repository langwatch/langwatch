import type { EvaluationApi, TopicClusteringRequest } from "@langwatch/evaluation-contract";
import { StateProjectionExecutor } from "@langwatch/eventing";
import { generate } from "@langwatch/ksuid";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import {
  TOPIC_CLUSTERING_EVENT_TYPES,
  TOPIC_CLUSTERING_EVENT_VERSIONS,
  type TopicClusteringModels,
  type TopicClusteringResponse,
  type TopicClusteringTopic,
} from "@langwatch/topic-contract";
import type { TraceApi, TraceTopicClusteringPage } from "@langwatch/trace-contract";

import { LegacyImportTopicClusteringMigration } from "../../migrations/legacy-import.topic-clustering.migration.ts";
import { MemoryTopicClusteringClaimRepository } from "../../repositories/memory/memory.topic-clustering-claim.repository.ts";
import { MemoryTopicClusteringRepository } from "../../repositories/memory/memory.topic-clustering.repository.ts";
import { MemoryTopicModelProjectionRepository } from "../../repositories/memory/memory.topic-model-projection.repository.ts";
import { TopicMemoryStore } from "../../repositories/memory/topic-memory.store.ts";
import type { TopicClusteringSeedTopicRow } from "../../repositories/topic-clustering.repository.ts";
import { EventingTopicClusteringCommandsService } from "../../services/topic-clustering-commands.service.ts";
import type { TopicClusteringRunnerDeps } from "../topic-clustering-runner.intent.ts";
import {
  type TopicClusteringTopicsRecordedEvent,
  TopicClusteringTopicsRecordedEventSchema,
} from "../topic-clustering.events.ts";
import { TopicModelFoldProjection } from "../topic-model.projection.ts";

type RecordTopicsInput = Parameters<EventingTopicClusteringCommandsService["recordTopics"]>[0];
type AssignTopicInput = Parameters<TraceApi["assignTopic"]>[0];

/** The theme a stand-in conversation is about: its input starts with "<Theme>: ". */
const themeOf = (input: string): string => /^([A-Za-z]+):/.exec(input)?.[1] ?? "Other";

/** A page of conversations about the given themes, newest first, as trace answers it. */
export function themedPage({
  themes,
  count,
  offset = 0,
  now,
}: {
  themes: readonly string[];
  count: number;
  offset?: number;
  now: number;
}): TraceTopicClusteringPage {
  const traces = Array.from({ length: count }, (_, i) => ({
    trace_id: `trace-${offset + i}`,
    input: `${themes[i % themes.length]}: question ${offset + i}`,
    topic_id: null,
    subtopic_id: null,
  }));
  const last = traces.at(-1);
  return {
    traces,
    lastSort: last ? [now - (offset + count) * 1000, last.trace_id] : undefined,
    returnedCount: count,
    occurredAtMsByTraceId: Object.fromEntries(
      traces.map((trace, i) => [trace.trace_id, now - (offset + i) * 1000]),
    ),
    danglingByTraceId: {},
  };
}

/**
 * Langevals' clustering routes, as the real-stack stand-in answers them: batch mints a fresh id
 * per theme on every call; incremental places a conversation in the given topic of its theme
 * and mints one only for a theme it was not given.
 */
function clusteringStandIn() {
  const calls: TopicClusteringRequest[] = [];
  let minted = 0;
  const topicFor = (name: string): TopicClusteringTopic => ({
    id: `${name.toLowerCase()}-${++minted}`,
    name,
    centroid: [0],
    p95_distance: 1,
  });
  const evaluations = createApiFixture<Pick<EvaluationApi, "requestTopicClustering">>({
    requestTopicClustering: async (request) => {
      calls.push(request);
      const known = new Map(
        request.mode === "incremental"
          ? request.params.topics.map((topic) => [topic.name, topic.id])
          : [],
      );
      const topics: TopicClusteringTopic[] = [];
      const traces = request.params.traces.map((trace) => {
        const theme = themeOf(trace.input);
        if (!known.has(theme)) {
          const topic = topicFor(theme);
          topics.push(topic);
          known.set(theme, topic.id);
        }
        return { trace_id: trace.trace_id, topic_id: known.get(theme) ?? null, subtopic_id: null };
      });
      const response: TopicClusteringResponse = {
        topics,
        subtopics: [],
        traces,
        cost: { amount: 0, currency: "USD" },
      };
      return { kind: "clustered", response };
    },
  });
  return { evaluations, calls };
}

/**
 * The topic pipeline's record path over memory rows: each `recordTopics` becomes its event,
 * folded in log order by the real topic-model projection. `holdFolds` stops the fold from the
 * next clustering record on (a seed ahead still folds); `releaseFolds` lets it catch up.
 */
export function topicPipelineOverMemory({ projectId }: { projectId: string }) {
  const memory = TopicMemoryStore.create();
  // The project exists, as its Postgres row would, before any topic is recorded.
  memory.clusteringProject(projectId);
  const repository = MemoryTopicClusteringRepository.create(memory);
  const projection = TopicModelFoldProjection.create({
    store: MemoryTopicModelProjectionRepository.create(memory),
  });
  const executor = new StateProjectionExecutor();
  const lagging: TopicClusteringTopicsRecordedEvent[] = [];
  const recorded: RecordTopicsInput[] = [];
  let holding = false;
  let acceptedAt = 0;

  const fold = (event: TopicClusteringTopicsRecordedEvent) =>
    executor.execute({
      projection,
      events: [event],
      context: { aggregateId: event.aggregateId, tenantId: event.tenantId },
    });

  const commands = EventingTopicClusteringCommandsService.create();
  commands.connect({
    recordTopics: {
      send: async (input: RecordTopicsInput) => {
        recorded.push(input);
        acceptedAt = Math.max(Date.now(), acceptedAt + 1);
        const event = TopicClusteringTopicsRecordedEventSchema.parse({
          id: generate("event").toString(),
          aggregateId: input.tenantId,
          aggregateType: "topic_clustering",
          tenantId: input.tenantId,
          createdAt: acceptedAt,
          occurredAt: input.occurredAt,
          type: TOPIC_CLUSTERING_EVENT_TYPES.TOPICS_RECORDED,
          version: TOPIC_CLUSTERING_EVENT_VERSIONS.TOPICS_RECORDED,
          data: {
            mode: input.mode,
            source: input.source,
            dedupeKey: input.dedupeKey,
            topics: input.topics,
          },
        });
        if ((holding && input.source === "clustering") || lagging.length > 0) lagging.push(event);
        else await fold(event);
      },
    },
    requestClustering: { send: async () => undefined },
  });

  const assignments: AssignTopicInput[] = [];
  const pages: TraceTopicClusteringPage[] = [];
  let assignedTracesCount = 0;
  const traces = createApiFixture<
    Pick<TraceApi, "readTopicClusteringCounts" | "readTopicClusteringPage" | "assignTopic">
  >({
    readTopicClusteringCounts: async () => ({
      totalTracesCount: 4_000,
      recentTracesCount: 4_000,
      assignedTracesCount,
    }),
    readTopicClusteringPage: async () =>
      pages.shift() ?? themedPage({ themes: [], count: 0, now: 0 }),
    assignTopic: async (input) => {
      assignments.push(input);
    },
  });

  const models = createApiFixture<TopicClusteringModels>({
    resolveClusteringModel: async () => ({ model: "openai/gpt-5-mini" }),
    findExecutionProviders: async () => ({ openai: { enabled: true } }),
    resolveEmbeddingsModel: async () => ({
      model: "text-embedding-3-small",
      modelProvider: { enabled: true },
    }),
    prepareModelCall: async () => ({ parameters: { model: "gpt-5-mini" }, headers: {} }),
  });

  const migration = LegacyImportTopicClusteringMigration.create({
    repository,
    claims: MemoryTopicClusteringClaimRepository.create(),
    commands,
    schedule: { findNextWakeAt: async () => null },
  });

  const { evaluations, calls } = clusteringStandIn();
  const deps: TopicClusteringRunnerDeps = {
    traces,
    models,
    evaluations,
    repository,
    migration,
    commands,
    observePayloadSize: () => undefined,
  };

  return {
    deps,
    repository,
    commands,
    /** Every langevals clustering call, in order. */
    clusteringCalls: calls,
    /** Every topic assignment trace was asked for, in order. */
    assignments,
    /** Every recordTopics the pipeline accepted, folded or not. */
    recorded,
    /** The pages trace answers next, in order. */
    queuePages: (...next: TraceTopicClusteringPage[]) => pages.push(...next),
    setAssignedTracesCount: (count: number) => {
      assignedTracesCount = count;
    },
    /** Pre-ownership Topic rows, as Postgres shows them before any seed. */
    holdLegacyRows: (rows: TopicClusteringSeedTopicRow[]) => {
      const project = memory.clusteringProject(projectId);
      project.seedTopics = rows;
      project.topicIndex = rows.map((row) => ({
        id: row.id,
        parentId: row.parentId,
        createdAt: row.createdAt,
      }));
      project.modelTopics = rows.filter((row) => row.parentId === null).map((row) => ({ ...row }));
    },
    /** The store has written topic rows, but not yet moved its cursor. */
    writeRowsWithoutCursor: (rows: TopicClusteringSeedTopicRow[]) => {
      const project = memory.clusteringProject(projectId);
      project.topicIndex.push(
        ...rows.map((row) => ({ id: row.id, parentId: row.parentId, createdAt: row.createdAt })),
      );
      project.modelTopics.push(...rows.filter((row) => row.parentId === null));
    },
    holdFolds: () => {
      holding = true;
    },
    releaseFolds: async () => {
      holding = false;
      for (const event of lagging.splice(0)) await fold(event);
    },
    /** The names of the root topics the stored model holds. */
    storedTopicNames: async () =>
      (await repository.findModelTopics(projectId)).map((topic) => topic.name).toSorted(),
  };
}
