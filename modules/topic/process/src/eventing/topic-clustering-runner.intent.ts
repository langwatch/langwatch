import {
  type EvaluationApi,
  LangevalsClusteringError,
  type LangevalsClusteringFailureCode,
  type TopicClusteringRequest,
} from "@langwatch/evaluation-contract";
import { createLogger } from "@langwatch/observability";
import { type Instant, Temporal, nowInstant } from "@langwatch/time";
import {
  CLUSTERING_ERROR_CODES,
  ClusteringError,
  ClusteringTopicsNotStoredError,
  type ClusteringErrorCode,
  type TopicClusteringResponse,
  type TopicClusteringSubtopic,
  type TopicClusteringTopic,
  type TopicClusteringTrace,
  type TopicClusteringModels,
  type TopicClusteringProviderConfig,
} from "@langwatch/topic-contract";
import type { TraceApi } from "@langwatch/trace-contract";

import type {
  TopicClusteringRepository,
  TopicClusteringTopicIndexRow,
} from "../repositories/topic-clustering.repository.ts";
import type { EventingTopicClusteringCommandsService } from "../services/topic-clustering-commands.service.ts";
import {
  TOPIC_CLUSTERING_OUTBOX_LEASE_DURATION_MS,
  type TopicClusteringPageOutcome,
  type TopicClusteringRun,
  type TopicClusteringRunWindow,
} from "./topic-clustering.intent.ts";

const logger = createLogger("langwatch:topicClustering");

/** The embeddings dimension the clustering params pin (text-embedding-3-small). */
const OPENAI_EMBEDDING_DIMENSION = 1536;

// Hard deadline on langevals call derived from outbox lease to prevent concurrent runs
// destroying the model in batch mode; 60% of lease leaves room for response + store + outcome.
export const TOPIC_CLUSTERING_REQUEST_DEADLINE_MS = Math.floor(
  TOPIC_CLUSTERING_OUTBOX_LEASE_DURATION_MS * 0.6,
);

/** How long a page waits for its run's recorded topics to be stored; well inside its lease. */
export const TOPIC_CLUSTERING_RUN_MODEL_WAIT_MS = 60_000;
const RUN_MODEL_POLL_MS = 1_000;

/**
 * How long a page is offered again without an attempt while its run's topics are not stored: a
 * worker backlog clears in hours. Past it the page fails, well before the run counts as stale.
 */
export const TOPIC_CLUSTERING_RUN_MODEL_PATIENCE_MS = 12 * 60 * 60 * 1000;

const PAYLOAD_KIND = {
  batch: "topic_clustering_batch",
  incremental: "topic_clustering_incremental",
} as const;

/** What one clustering page did; the run port's result. */
type ClusteringPageOutcome = TopicClusteringPageOutcome;

/** Identity of the outbox dispatch driving this page; keys topic dedupe. */
interface ClusteringRunContext {
  runId: string;
  page: number;
  /** An earlier page of this run recorded topics; absent on a page that predates the marker. */
  topicsRecorded?: boolean;
  /** When the latest page of this run that recorded topics was requested; its record is later. */
  recordedSinceMs?: number;
}

interface ClusteringStoreSummary {
  topicsCount: number;
  subtopicsCount: number;
}

/** What a clustering call answered: its result, or that no clustering service is configured. */
type TopicClusteringFetch =
  | { kind: "clustered"; response: TopicClusteringResponse }
  | { kind: "not_configured" };

type ClusteringRunOutcome =
  | { kind: "stored"; summary: ClusteringStoreSummary }
  | { kind: "not_configured" };

/**
 * Seeds one project's pre-ownership Topic rows onto its stream unless the
 * projection already owns the model. Structural (implemented by the
 * legacy-import migration) so the runner never depends on its construction.
 */
interface TopicClusteringWritePathSeed {
  seedProjectTopicModel(projectId: string): Promise<"seeded" | "skipped">;
}

/**
 * The clustering runner's injected boundaries — built once in the
 * composition root and threaded through the page walk. No env, no global
 * Prisma, no app singletons past this point.
 */
export interface TopicClusteringRunnerDeps {
  /** Trace owns the summaries clustering reads and the topic it assigns (ARCHITECTURE §3.3). */
  traces: Pick<TraceApi, "readTopicClusteringCounts" | "readTopicClusteringPage" | "assignTopic">;
  models: TopicClusteringModels;
  /** `not_configured` when the deployment names no langevals endpoint; evaluation logs it. */
  evaluations: Pick<EvaluationApi, "requestTopicClustering">;
  repository: TopicClusteringRepository;
  /** The legacy import, for the write-path topic-model seed guard. */
  migration: TopicClusteringWritePathSeed;
  commands: Pick<EventingTopicClusteringCommandsService, "recordTopics" | "requestClustering">;
  /** Payload-size histogram observation per langevals call kind. */
  observePayloadSize: (
    kind: (typeof PAYLOAD_KIND)[keyof typeof PAYLOAD_KIND],
    sizeBytes: number,
  ) => void;
}

/** One process-owned runner instance for Eventing intents and manual tasks. */
export class TopicClusteringRunner implements TopicClusteringRun {
  static create(deps: TopicClusteringRunnerDeps): TopicClusteringRunner {
    return new TopicClusteringRunner(deps);
  }

  private constructor(private readonly deps: TopicClusteringRunnerDeps) {}

  runClusteringPage(params: {
    projectId: string;
    searchAfter: [number, string] | null;
    runId: string;
    page: number;
    window?: TopicClusteringRunWindow | null;
    topicsRecorded?: boolean;
    recordedSinceMs?: number;
  }): Promise<TopicClusteringPageOutcome> {
    return clusterTopicsForProject(this.deps, {
      projectId: params.projectId,
      searchAfter: params.searchAfter ?? undefined,
      runContext: {
        runId: params.runId,
        page: params.page,
        ...(params.topicsRecorded === undefined ? {} : { topicsRecorded: params.topicsRecorded }),
        ...(params.recordedSinceMs === undefined
          ? {}
          : { recordedSinceMs: params.recordedSinceMs }),
      },
      ...(params.window ? { window: params.window } : {}),
    });
  }
}

function batchCadence({
  topics,
  assignedTracesCount,
}: {
  topics: readonly { createdAt: Instant }[];
  assignedTracesCount: number;
}): { daysFrequency: number; clusteredRecently: boolean } {
  const lastTopicCreatedAt = topics.reduce(
    (acc, topic) => (Temporal.Instant.compare(topic.createdAt, acc) > 0 ? topic.createdAt : acc),
    Temporal.Instant.fromEpochMilliseconds(0),
  );
  let daysFrequency = 2;
  if (assignedTracesCount < 100) daysFrequency = 7;
  else if (assignedTracesCount < 500) daysFrequency = 3;
  const cadenceHorizon = nowInstant().subtract({
    milliseconds: daysFrequency * 24 * 60 * 60 * 1000,
  });

  return {
    daysFrequency,
    clusteredRecently: Temporal.Instant.compare(lastTopicCreatedAt, cadenceHorizon) > 0,
  };
}

/** Batch re-clusters the whole hot tier, so only an incremental page starts at the watermark. */
function pageWindowBounds({
  window,
  isIncrementalProcessing,
}: {
  window: TopicClusteringRunWindow | undefined;
  isIncrementalProcessing: boolean;
}): { occurredSinceMs?: number; occurredBeforeMs?: number } {
  if (!window) return {};
  if (!isIncrementalProcessing || window.sinceMs === null) {
    return { occurredBeforeMs: window.untilMs };
  }
  return { occurredSinceMs: window.sinceMs, occurredBeforeMs: window.untilMs };
}

// Runs one clustering page; cadence gate throttles run STARTS only, not continuation pages.
// Caller owns continuing the walk; this function never schedules its own next page.
export const clusterTopicsForProject = async (
  deps: TopicClusteringRunnerDeps,
  {
    projectId,
    searchAfter,
    runContext,
    window,
  }: {
    projectId: string;
    searchAfter?: [number, string];
    runContext?: ClusteringRunContext;
    /** The run's OccurredAt range; an incremental page reads only traces past its watermark. */
    window?: TopicClusteringRunWindow;
  },
): Promise<ClusteringPageOutcome> => {
  const project = await deps.repository.findProject(projectId);
  if (!project) {
    throw new Error("Project not found");
  }

  const { totalTracesCount, recentTracesCount, assignedTracesCount } =
    await deps.traces.readTopicClusteringCounts({ projectId });

  logger.info(
    {
      projectId,
      totalTraces: totalTracesCount,
      recentTraces: recentTracesCount,
      backend: "clickhouse",
    },
    "Debug: Project trace counts",
  );

  const { topics, extendsRunModel } = await findPageTopics({ deps, projectId, runContext });
  const topicIds = topics.filter((topic) => !topic.parentId).map((topic) => topic.id);
  const subtopicIds = topics.filter((topic) => topic.parentId).map((topic) => topic.id);

  // If topics exist and >=1200 traces are assigned, run incremental mode; check allows return to
  // batch mode if all topics for a project are deleted.
  const isIncrementalProcessing = topicIds.length > 0 && assignedTracesCount >= 1200;

  // The cadence gate throttles run STARTS only — a continuation page
  // (searchAfter present) never re-takes it. Page 1 writes topics whose
  // createdAt is "now"; re-evaluating the gate on page 2 would read them as
  // "recently clustered" and stop the walk, silently truncating any backlog
  // larger than one page. The run was approved on page 1; later pages are the same run.
  const { daysFrequency, clusteredRecently } = batchCadence({ topics, assignedTracesCount });
  if (!searchAfter && !isIncrementalProcessing && clusteredRecently) {
    logger.info(
      { projectId },
      `skipping clustering for project as last topic from batch processing was created less than ${daysFrequency} days ago`,
    );
    return {
      mode: "batch",
      tracesProcessed: 0,
      topicsCount: 0,
      subtopicsCount: 0,
      skippedReason: "recently_clustered",
    };
  }

  logger.info(
    {
      projectId,
      isIncrementalProcessing,
      topicIds: topicIds.length,
      subtopicIds: subtopicIds.length,
      assignedTracesCount,
      searchAfter,
    },
    "Starting trace search for topic clustering",
  );

  const { traces, lastSort, returnedCount, occurredAtMsByTraceId, danglingByTraceId } =
    await deps.traces.readTopicClusteringPage({
      projectId,
      isIncrementalProcessing,
      topicIds,
      subtopicIds,
      ...(searchAfter ? { searchAfter } : {}),
      ...pageWindowBounds({ window, isIncrementalProcessing }),
    });

  const { mode, minimumTraces } = clusteringModeOf({ isIncrementalProcessing, extendsRunModel });

  logger.info(
    {
      projectId,
      finalTracesCount: traces.length,
      minimumTraces,
      isIncrementalProcessing,
    },
    "Final trace count for clustering",
  );

  // Keep paging while the page returned >10 raw rows (the legacy heuristic,
  // kept bit-identical — NOT "page was full", the CTE's 2000). Progress is
  // driven by the page boundary (returnedCount/lastSort), not the
  // post-filter usable count: older eligible traces can sit beyond a page of
  // empty/already-clustered ones, and stopping on usable count would strand them.
  const nextSearchAfter = returnedCount > 10 && lastSort ? lastSort : undefined;

  if (traces.length < minimumTraces) {
    logger.info(
      { projectId },
      `less than ${minimumTraces} usable traces on this page, skipping clustering but still paging`,
    );
    return {
      mode,
      tracesProcessed: 0,
      topicsCount: 0,
      subtopicsCount: 0,
      skippedReason: "not_enough_traces",
      ...(nextSearchAfter ? { nextSearchAfter } : {}),
    };
  }

  const outcome =
    mode === "incremental"
      ? await incrementalClustering({
          deps,
          projectId,
          traces,
          runContext,
          occurredAtMsByTraceId,
          danglingByTraceId,
        })
      : await batchClusterTraces({ deps, projectId, traces, runContext, occurredAtMsByTraceId });

  logger.info({ projectId }, "done! project");

  if (outcome.kind === "not_configured") {
    // No topic model configured for this project/deployment — paging
    // further would keep hitting the same wall, so stop the walk here.
    return {
      mode,
      tracesProcessed: 0,
      topicsCount: 0,
      subtopicsCount: 0,
      skippedReason: "not_configured",
    };
  }

  return {
    mode,
    tracesProcessed: traces.length,
    topicsCount: outcome.summary.topicsCount,
    subtopicsCount: outcome.summary.subtopicsCount,
    ...(nextSearchAfter ? { nextSearchAfter } : {}),
  };
};

/** A page clusters into existing topics when the project has a model or its run recorded one. */
function clusteringModeOf({
  isIncrementalProcessing,
  extendsRunModel,
}: {
  isIncrementalProcessing: boolean;
  extendsRunModel: boolean;
}): { mode: ClusteringPageOutcome["mode"]; minimumTraces: number } {
  return isIncrementalProcessing || extendsRunModel
    ? { mode: "incremental", minimumTraces: 1 }
    : { mode: "batch", minimumTraces: 10 };
}

/** A later page of a run that recorded topics places its traces in them, never a second set. */
async function findPageTopics({
  deps,
  projectId,
  runContext,
}: {
  deps: TopicClusteringRunnerDeps;
  projectId: string;
  runContext: ClusteringRunContext | undefined;
}): Promise<{ topics: TopicClusteringTopicIndexRow[]; extendsRunModel: boolean }> {
  const recordedSinceMs = runContext?.recordedSinceMs;
  if (recordedSinceMs === undefined) {
    return { topics: await deps.repository.findTopicIndexRows(projectId), extendsRunModel: false };
  }
  return {
    topics: await findTopicsWithRunModel({ deps, projectId, recordedSinceMs }),
    extendsRunModel: true,
  };
}

/**
 * The project's topics once its model has folded a record this run made; else a retry. A page
 * offered again after the wait looks once, so it holds no slot another project's page could use.
 */
async function findTopicsWithRunModel({
  deps,
  projectId,
  recordedSinceMs,
}: {
  deps: TopicClusteringRunnerDeps;
  projectId: string;
  recordedSinceMs: number;
}): Promise<TopicClusteringTopicIndexRow[]> {
  const sinceRecordedMs = nowInstant().epochMilliseconds - recordedSinceMs;
  const waitMs = Math.max(0, TOPIC_CLUSTERING_RUN_MODEL_WAIT_MS - sinceRecordedMs);
  const polls = Math.ceil(waitMs / RUN_MODEL_POLL_MS);
  for (let poll = 0; poll <= polls; poll++) {
    if (poll > 0) await new Promise((resolve) => setTimeout(resolve, RUN_MODEL_POLL_MS));
    // The store moves its cursor after every topic row, so a folded record means a whole model.
    const cursor = await deps.repository.findTopicModelCursor(projectId);
    if (cursor && cursor.occurredAtMs >= recordedSinceMs) {
      return deps.repository.findTopicIndexRows(projectId);
    }
  }
  const waitedMs = nowInstant().epochMilliseconds - recordedSinceMs;
  const message = `The topics an earlier page of this run recorded are not stored after ${waitedMs}ms`;
  if (waitedMs < TOPIC_CLUSTERING_RUN_MODEL_PATIENCE_MS) {
    throw new ClusteringTopicsNotStoredError(message);
  }
  throw new ClusteringError(CLUSTERING_ERROR_CODES.INTERNAL, message);
}

const getProjectTopicClusteringModelProvider = async (
  deps: TopicClusteringRunnerDeps,
  projectId: string,
) => {
  // Resolve the analytics.topic_clustering_llm feature via the models
  // port. Throws ModelNotConfiguredError when nothing is set at any scope;
  // nothing here catches it — it propagates to the intent handler, retries
  // through the outbox, and the run records run_failed with the
  // user-actionable model_not_configured code (settings-page guidance).
  const resolved = await deps.models.resolveClusteringModel(projectId);
  const topicClusteringModel = resolved.model;
  const provider = topicClusteringModel.split("/")[0];
  if (!provider) {
    throw new ClusteringError(
      CLUSTERING_ERROR_CODES.MODEL_NOT_CONFIGURED,
      `Topic clustering model "${topicClusteringModel}" has no provider prefix`,
    );
  }
  const modelProvider = (await deps.models.findExecutionProviders(projectId))[provider];
  if (!modelProvider) {
    throw new ClusteringError(
      CLUSTERING_ERROR_CODES.MODEL_NOT_CONFIGURED,
      `Topic clustering model provider ${provider} not found`,
    );
  }
  if (!modelProvider.enabled) {
    logger.info(
      { provider },
      "topic clustering model provider is not enabled, skipping topic clustering",
    );
    return;
  }

  return { model: topicClusteringModel, modelProvider };
};

/** A disabled embeddings provider skips the run, as a disabled clustering provider does. */
const getProjectEmbeddingsModel = async (deps: TopicClusteringRunnerDeps, projectId: string) => {
  const embeddingsModel = await deps.models.resolveEmbeddingsModel(projectId);
  if (!embeddingsModel.modelProvider.enabled) {
    logger.info(
      { model: embeddingsModel.model },
      "topic clustering embeddings provider is not enabled, skipping topic clustering",
    );
    return;
  }
  return embeddingsModel;
};

const batchClusterTraces = async ({
  deps,
  projectId,
  traces,
  runContext,
  occurredAtMsByTraceId,
}: {
  deps: TopicClusteringRunnerDeps;
  projectId: string;
  traces: TopicClusteringTrace[];
  runContext?: ClusteringRunContext;
  occurredAtMsByTraceId: Readonly<Record<string, number>>;
}): Promise<ClusteringRunOutcome> => {
  logger.info({ tracesLength: traces.length, projectId }, "batch clustering topics");

  const topicModel = await getProjectTopicClusteringModelProvider(deps, projectId);
  if (!topicModel) {
    return { kind: "not_configured" };
  }
  const embeddingsModel = await getProjectEmbeddingsModel(deps, projectId);
  if (!embeddingsModel) {
    return { kind: "not_configured" };
  }
  const calls = await clusteringModelCalls({ deps, projectId, topicModel, embeddingsModel });
  const fetched = await requestClustering(deps, {
    projectId,
    mode: "batch",
    ...requestKeyOf(runContext),
    headers: calls.headers,
    params: { project_id: projectId, ...calls.params, traces },
  });

  if (fetched.kind === "not_configured") {
    return fetched;
  }

  return {
    kind: "stored",
    summary: await storeResults({
      deps,
      projectId,
      clusteringResult: fetched.response,
      isIncremental: false,
      runContext,
      occurredAtMsByTraceId,
    }),
  };
};

const incrementalClustering = async ({
  deps,
  projectId,
  traces,
  runContext,
  occurredAtMsByTraceId,
  danglingByTraceId = {},
}: {
  deps: TopicClusteringRunnerDeps;
  projectId: string;
  traces: TopicClusteringTrace[];
  runContext?: ClusteringRunContext;
  occurredAtMsByTraceId: Readonly<Record<string, number>>;
  danglingByTraceId?: DanglingLabels;
}): Promise<ClusteringRunOutcome> => {
  logger.info({ tracesLength: traces.length, projectId }, "incremental topic clustering");

  const topics: TopicClusteringTopic[] = (await deps.repository.findModelTopics(projectId)).map(
    (topic) => ({
      id: topic.id,
      name: topic.name,
      centroid: topic.centroid,
      p95_distance: topic.p95Distance,
    }),
  );

  const subtopics: TopicClusteringSubtopic[] = (
    await deps.repository.findModelSubtopics(projectId)
  ).map((topic) => ({
    id: topic.id,
    name: topic.name,
    centroid: topic.centroid,
    p95_distance: topic.p95Distance,
    parent_id: topic.parentId!,
  }));

  const topicModel = await getProjectTopicClusteringModelProvider(deps, projectId);
  if (!topicModel) {
    return { kind: "not_configured" };
  }
  const embeddingsModel = await getProjectEmbeddingsModel(deps, projectId);
  if (!embeddingsModel) {
    return { kind: "not_configured" };
  }
  const calls = await clusteringModelCalls({ deps, projectId, topicModel, embeddingsModel });
  const fetched = await requestClustering(deps, {
    projectId,
    mode: "incremental",
    ...requestKeyOf(runContext),
    headers: calls.headers,
    params: { project_id: projectId, ...calls.params, traces, topics, subtopics },
  });

  if (fetched.kind === "not_configured") {
    return fetched;
  }

  return {
    kind: "stored",
    summary: await storeResults({
      deps,
      projectId,
      clusteringResult: fetched.response,
      isIncremental: true,
      runContext,
      occurredAtMsByTraceId,
      danglingByTraceId,
    }),
  };
};

const recordClusteredTopics = async ({
  deps,
  projectId,
  clusteringResult,
  isIncremental,
  runContext,
}: {
  deps: TopicClusteringRunnerDeps;
  projectId: string;
  clusteringResult: TopicClusteringResponse;
  isIncremental: boolean;
  runContext?: ClusteringRunContext;
}): Promise<void> => {
  const { topics, subtopics } = clusteringResult;
  // The first page that records topics replaces; later pages merge, or they delete earlier ones.
  const earlierPageRecorded = runContext?.topicsRecorded ?? (runContext?.page ?? 1) > 1;
  const embeddingsModel = await deps.models.resolveEmbeddingsModel(projectId);
  // No clustering topics_recorded may be appended before the project's
  // pre-ownership history is on the stream: per-aggregate log order then
  // guarantees the seed folds first, so this event can never reconcile
  // the table down to just its own delta. Idempotent (`seed:v1`) and a
  // no-op once the projection owns the model.
  await deps.migration.seedProjectTopicModel(projectId);
  await deps.commands.recordTopics({
    tenantId: projectId,
    occurredAt: nowInstant().epochMilliseconds,
    mode: !isIncremental && topics.length > 0 && !earlierPageRecorded ? "replace" : "merge",
    source: "clustering",
    dedupeKey: runContext
      ? `run:${runContext.runId}:page-${runContext.page}`
      : `adhoc:${nowInstant().epochMilliseconds}`,
    topics: [
      ...topics.map((topic) => ({
        id: topic.id,
        name: topic.name,
        parentId: null,
        embeddingsModel: embeddingsModel.model,
        centroid: topic.centroid,
        p95Distance: topic.p95_distance,
        automaticallyGenerated: true,
      })),
      ...subtopics.map((subtopic) => ({
        id: subtopic.id,
        name: subtopic.name,
        parentId: subtopic.parent_id,
        embeddingsModel: embeddingsModel.model,
        centroid: subtopic.centroid,
        p95Distance: subtopic.p95_distance,
        automaticallyGenerated: true,
      })),
    ],
  });
};

export const storeResults = async ({
  deps,
  projectId,
  clusteringResult,
  isIncremental,
  runContext,
  occurredAtMsByTraceId = {},
  danglingByTraceId = {},
}: {
  deps: TopicClusteringRunnerDeps;
  projectId: string;
  clusteringResult: TopicClusteringResponse;
  isIncremental: boolean;
  runContext?: ClusteringRunContext;
  /** Each trace's own OccurredAt; its assignment folds at that time (now when unknown). */
  occurredAtMsByTraceId?: Readonly<Record<string, number>>;
  danglingByTraceId?: DanglingLabels;
}): Promise<ClusteringStoreSummary> => {
  const { topics, subtopics, cost } = clusteringResult;
  const tracesToAssign = markTriedRepairs({
    assignments: mergeAssignmentsPerTrace(clusteringResult.traces),
    danglingByTraceId,
  });

  logger.info(
    {
      topicsLength: topics.length,
      subtopicsLength: subtopics.length,
      tracesToAssignLength: tracesToAssign.length,
      projectId,
    },
    "found new topics, subtopics and traces to assign for project",
  );

  // Batch mode replaces the model only when there's a new one (not leaving project empty).
  // Everything else merges; projection applies asynchronously (eventually consistent).
  if (topics.length > 0 || subtopics.length > 0) {
    await recordClusteredTopics({ deps, projectId, clusteringResult, isIncremental, runContext });
  }

  // Emit TopicAssignedEvents via command queue
  if (tracesToAssign.length > 0) {
    try {
      // Build topic name lookup maps
      const topicNameMap = new Map(topics.map((t) => [t.id, t.name]));
      const subtopicNameMap = new Map(subtopics.map((s) => [s.id, s.name]));

      // Send commands in parallel (queue handles batching internally)
      await Promise.all(
        tracesToAssign.map(({ trace_id, topic_id, subtopic_id }) =>
          deps.traces.assignTopic({
            tenantId: projectId,
            traceId: trace_id,
            topicId: topic_id,
            topicName: topic_id ? (topicNameMap.get(topic_id) ?? null) : null,
            subtopicId: subtopic_id,
            subtopicName: subtopic_id ? (subtopicNameMap.get(subtopic_id) ?? null) : null,
            isIncremental,
            occurredAt: assignmentOccurredAt(occurredAtMsByTraceId[trace_id]),
          }),
        ),
      );

      logger.info(
        { projectId, commandsSent: tracesToAssign.length },
        "Sent AssignTopic commands to queue",
      );
    } catch (error) {
      logger.error({ projectId, error }, "Failed to send AssignTopic commands");
    }
  }

  if (cost) {
    await deps.repository.recordClusteringCost({
      projectId,
      amount: cost.amount,
      currency: cost.currency,
      tracesCount: tracesToAssign.length,
      topicsCount: topics.length,
      subtopicsCount: subtopics.length,
      isIncremental,
    });
  }

  return {
    topicsCount: topics.length,
    subtopicsCount: subtopics.length,
  };
};

type DanglingLabels = Readonly<Record<string, { topic: boolean; subtopic: boolean }>>;

/**
 * A repaired trace the service left unassigned keeps its missing label, because a null never
 * overwrites one. An empty label marks the repair as tried, so later runs skip it.
 */
function markTriedRepairs({
  assignments,
  danglingByTraceId,
}: {
  assignments: TopicClusteringResponse["traces"];
  danglingByTraceId: DanglingLabels;
}): TopicClusteringResponse["traces"] {
  const byTrace = new Map(assignments.map((assignment) => [assignment.trace_id, assignment]));
  for (const [traceId, missing] of Object.entries(danglingByTraceId)) {
    const assigned = byTrace.get(traceId);
    byTrace.set(traceId, {
      trace_id: traceId,
      topic_id: assigned?.topic_id ?? (missing.topic ? "" : null),
      subtopic_id: assigned?.subtopic_id ?? (missing.subtopic ? "" : null),
    });
  }
  return [...byTrace.values()];
}

/** One assignment per trace: the service lists a trace twice when a new subtopic claims it. */
function mergeAssignmentsPerTrace(
  assignments: TopicClusteringResponse["traces"],
): TopicClusteringResponse["traces"] {
  const merged = new Map<string, TopicClusteringResponse["traces"][number]>();
  for (const assignment of assignments) {
    const previous = merged.get(assignment.trace_id);
    merged.set(assignment.trace_id, {
      trace_id: assignment.trace_id,
      topic_id: assignment.topic_id ?? previous?.topic_id ?? null,
      subtopic_id: assignment.subtopic_id ?? previous?.subtopic_id ?? null,
    });
  }
  return [...merged.values()];
}

function assignmentOccurredAt(traceOccurredAtMs: number | undefined): number {
  return traceOccurredAtMs !== undefined && traceOccurredAtMs > 0
    ? traceOccurredAtMs
    : nowInstant().epochMilliseconds;
}

/**
 * The naming and embeddings calls' litellm parameters, and the headers langevals is posted with:
 * a call to a bound host goes through nlpgo's proxy and needs them (ADR-203).
 */
const clusteringModelCalls = async ({
  deps,
  projectId,
  topicModel,
  embeddingsModel,
}: {
  deps: TopicClusteringRunnerDeps;
  projectId: string;
  topicModel: { model: string; modelProvider: TopicClusteringProviderConfig };
  embeddingsModel: { model: string; modelProvider: TopicClusteringProviderConfig };
}) => {
  const naming = await deps.models.prepareModelCall({ ...topicModel, projectId });
  const embeddings = await deps.models.prepareModelCall({ ...embeddingsModel, projectId });
  return {
    headers: { ...naming.headers, ...embeddings.headers },
    params: {
      litellm_params: naming.parameters,
      embeddings_litellm_params: {
        ...embeddings.parameters,
        dimensions: OPENAI_EMBEDDING_DIMENSION,
      },
    },
  };
};

/** The outbox page a clustering call serves, so a retried page reports its spend once. */
const requestKeyOf = (runContext: ClusteringRunContext | undefined): { requestKey?: string } =>
  runContext ? { requestKey: `run:${runContext.runId}:page-${runContext.page}` } : {};

type ClusteringCall = TopicClusteringRequest extends infer R
  ? R extends TopicClusteringRequest
    ? Omit<R, "signal">
    : never
  : never;

/**
 * A provider bad request stays ours: the request is the one we built from the
 * project's settings, so the customer has nothing to change.
 */
const CLUSTERING_CODE_OF_LANGEVALS_FAILURE: Partial<
  Record<LangevalsClusteringFailureCode, ClusteringErrorCode>
> = {
  model_not_configured: CLUSTERING_ERROR_CODES.MODEL_NOT_CONFIGURED,
  model_provider_auth_failed: CLUSTERING_ERROR_CODES.MODEL_PROVIDER_AUTH,
  model_provider_key_missing: CLUSTERING_ERROR_CODES.MODEL_PROVIDER_KEY_MISSING,
  model_provider_endpoint_refused: CLUSTERING_ERROR_CODES.MODEL_PROVIDER_ENDPOINT_REFUSED,
  model_provider_model_unavailable: CLUSTERING_ERROR_CODES.MODEL_UNAVAILABLE,
  model_provider_rate_limited: CLUSTERING_ERROR_CODES.MODEL_PROVIDER_QUOTA,
};

const clusteringCodeOfRefusal = (error: LangevalsClusteringError): ClusteringErrorCode =>
  (error.failureCode && CLUSTERING_CODE_OF_LANGEVALS_FAILURE[error.failureCode]) ??
  CLUSTERING_ERROR_CODES.CLUSTERING_SERVICE;

/** The whole exchange, staging upload and body read included, lives inside the deadline. */
export const requestClustering = async (
  deps: TopicClusteringRunnerDeps,
  call: ClusteringCall,
): Promise<TopicClusteringFetch> => {
  const kind = PAYLOAD_KIND[call.mode];
  const size = JSON.stringify(call.params).length;
  deps.observePayloadSize(kind, size);

  logger.info(
    { sizeMb: size / 125000, projectId: call.projectId, engine: "langevals" },
    "uploading traces data for project",
  );

  // An explicit controller (not AbortSignal.timeout()) so tests can advance
  // the timer; see TOPIC_CLUSTERING_REQUEST_DEADLINE_MS for why it exists.
  const controller = new AbortController();
  const deadline = setTimeout(() => {
    controller.abort();
  }, TOPIC_CLUSTERING_REQUEST_DEADLINE_MS);
  deadline.unref?.();

  try {
    return await deps.evaluations.requestTopicClustering({
      ...call,
      signal: controller.signal,
    });
  } catch (error) {
    // Ours by default: the body often quotes an upstream provider error, but
    // quoting is not evidence. Only a code langevals named is.
    if (error instanceof LangevalsClusteringError) {
      throw new ClusteringError(clusteringCodeOfRefusal(error), error.message, { cause: error });
    }
    if (controller.signal.aborted) {
      logger.warn(
        { projectId: call.projectId, kind, deadlineMs: TOPIC_CLUSTERING_REQUEST_DEADLINE_MS },
        "Topic clustering request aborted at its deadline; failing the page so the outbox retries inside the lease",
      );
      throw new ClusteringError(
        CLUSTERING_ERROR_CODES.CLUSTERING_SERVICE,
        `Topic clustering request to langevals exceeded its ${TOPIC_CLUSTERING_REQUEST_DEADLINE_MS}ms deadline (${kind})`,
        { cause: error },
      );
    }
    throw error;
  } finally {
    clearTimeout(deadline);
  }
};
