import { moduleApi, type Named } from "@langwatch/module";
import { z } from "zod";

import {
  TOPIC_CLUSTERING_RUN_HISTORY_LIMIT,
  TOPIC_CLUSTERING_TRIGGER,
} from "./topic-clustering.constants.ts";

/*
 * Topic clustering for one online evaluation window (ADR-262).
 * @see modules/topic/specs/topic-window-clustering.feature
 */

/** Items one topic window reads, and how many of them Ward links; the rest are assigned. */
export const TOPIC_WINDOW_MAX_ITEMS = 5_000;
export const TOPIC_WARD_MAX_ITEMS = 2_000;
/** Texts a first window needs before it looks for topics. */
export const TOPIC_FIRST_WINDOW_MIN_TEXTS = 10;
/** Characters of an item's text that are embedded and named. */
export const TOPIC_TEXT_MAX_CHARACTERS = 2_000;

const topicWindowClusteringInputSchemaDefinition = z
  .object({
    projectId: z.string().min(1),
    /** The online evaluation the topic set belongs to. */
    monitorId: z.string().min(1),
    /** Seeds the naming samples, so a replayed window asks the same. */
    seed: z.string(),
    texts: z.array(z.string().min(1)).max(TOPIC_WINDOW_MAX_ITEMS),
    /** A test of an unsaved evaluation: topics found from scratch, none read or kept. */
    isTest: z.literal(true).optional(),
    /** The online evaluation's name, which every call's spend row carries (ADR-275). */
    monitorName: z.string().optional(),
  })
  .strict();
export interface TopicWindowClusteringInputSchema extends Named<
  typeof topicWindowClusteringInputSchemaDefinition
> {}
export const topicWindowClusteringInputSchema: TopicWindowClusteringInputSchema =
  topicWindowClusteringInputSchemaDefinition;
export type TopicWindowClusteringInput = z.infer<typeof topicWindowClusteringInputSchema>;

/** The caller's abort signal, as much of it as a window reads. */
export interface TopicWindowSignal {
  readonly aborted: boolean;
  readonly reason: unknown;
  addEventListener(type: "abort", listener: () => void, options?: { once?: boolean }): void;
}

const topicWindowClusteringResultSchemaDefinition = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("clustered"),
      /** `first` found the topics from scratch; `stable` assigned to the stored ones. */
      mode: z.enum(["first", "stable"]),
      /** Each text's topic name, in input order; null fits no topic. */
      assignments: z.array(z.string().nullable()),
      topics: z.array(z.string()),
      /** Naming plus embeddings; null when no part of it could be priced. */
      costUsd: z.number().nonnegative().nullable(),
      embeddingsModel: z.string(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("too_few_texts"),
      count: z.number().int().nonnegative(),
      minimum: z.number().int().positive(),
      /** Spent before the skip: embeddings when a model change found too few texts; else 0. */
      costUsd: z.number().nonnegative().nullable(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("failed"),
      /** Spent before the failure, so the caller still counts it against its cap. */
      costUsd: z.number().positive(),
      /** What failed, rethrown by the caller once the spend is counted. */
      error: z.unknown(),
    })
    .strict(),
]);
export interface TopicWindowClusteringResultSchema extends Named<
  typeof topicWindowClusteringResultSchemaDefinition
> {}
export const topicWindowClusteringResultSchema: TopicWindowClusteringResultSchema =
  topicWindowClusteringResultSchemaDefinition;
export type TopicWindowClusteringResult = z.infer<typeof topicWindowClusteringResultSchema>;

const topicSchemaDefinition = z
  .object({
    id: z.string(),
    name: z.string(),
    parentId: z.string().nullable(),
    automaticallyGenerated: z.boolean(),
  })
  .strict();
export interface TopicSchema extends Named<typeof topicSchemaDefinition> {}
export const topicSchema: TopicSchema = topicSchemaDefinition;

export type Topic = z.infer<typeof topicSchema>;

const topicProjectInputSchemaDefinition = z
  .object({
    projectId: z.string().min(1),
  })
  .strict();
export interface TopicProjectInputSchema extends Named<typeof topicProjectInputSchemaDefinition> {}
export const topicProjectInputSchema: TopicProjectInputSchema = topicProjectInputSchemaDefinition;

/** An aggregate's facets name its members' topics, so the lookup spans every project read. */
const topicNamesInputSchemaDefinition = z
  .object({
    projectIds: z.array(z.string().min(1)),
    ids: z.array(z.string()),
  })
  .strict();
export interface TopicNamesInputSchema extends Named<typeof topicNamesInputSchemaDefinition> {}
export const topicNamesInputSchema: TopicNamesInputSchema = topicNamesInputSchemaDefinition;

const topicClusteringRequestInputSchemaDefinition = topicProjectInputSchema.safeExtend({
  occurredAt: z.number(),
  trigger: z.enum([TOPIC_CLUSTERING_TRIGGER.MANUAL, TOPIC_CLUSTERING_TRIGGER.BOOTSTRAP]),
  requestedByUserId: z.string().optional(),
});
export interface TopicClusteringRequestInputSchema extends Named<
  typeof topicClusteringRequestInputSchemaDefinition
> {}
export const topicClusteringRequestInputSchema: TopicClusteringRequestInputSchema =
  topicClusteringRequestInputSchemaDefinition;

export type TopicProjectInput = z.infer<typeof topicProjectInputSchema>;
export type TopicNamesInput = z.infer<typeof topicNamesInputSchema>;
export type TopicClusteringRequestInput = z.infer<typeof topicClusteringRequestInputSchema>;

const topicClusteringStatusSchemaDefinition = z
  .object({
    lastRequestedAt: z.number().nullable(),
    lastRequestTrigger: z.string().nullable(),
    lastRunAt: z.number().nullable(),
    lastRunOutcome: z.string().nullable(),
    lastRunMode: z.string().nullable(),
    lastRunSkippedReason: z.string().nullable(),
    lastRunErrorCode: z.string().nullable(),
    isLastRunErrorUserActionable: z.boolean(),
    lastRunTracesProcessed: z.number().int().nonnegative(),
    lastRunTopicsCount: z.number().int().nonnegative(),
    lastRunSubtopicsCount: z.number().int().nonnegative(),
    isInProgress: z.boolean(),
    isRunInFlight: z.boolean(),
    nextRunAt: z.number().nullable(),
    /** The online evaluation the project's topics come from instead (ADR-266). */
    topicsEvaluationId: z.string().nullable(),
  })
  .strict();
export interface TopicClusteringStatusSchema extends Named<
  typeof topicClusteringStatusSchemaDefinition
> {}
export const topicClusteringStatusSchema: TopicClusteringStatusSchema =
  topicClusteringStatusSchemaDefinition;

export type TopicClusteringStatus = z.infer<typeof topicClusteringStatusSchema>;

const topicClusteringRunHistoryEntrySchemaDefinition = z
  .object({
    runId: z.string(),
    trigger: z.string(),
    startedAt: z.number(),
    finishedAt: z.number().nullable(),
    outcome: z.string(),
    mode: z.string().nullable(),
    skippedReason: z.string().nullable(),
    errorCode: z.string().nullable(),
    isErrorUserActionable: z.boolean(),
    // These are projection counters. Keep the read contract numeric (rather
    // than adding a new rejection policy to this compatibility surface).
    tracesProcessed: z.number(),
    topicsCount: z.number(),
    subtopicsCount: z.number(),
    pages: z.number(),
  })
  .strict();
export interface TopicClusteringRunHistoryEntrySchema extends Named<
  typeof topicClusteringRunHistoryEntrySchemaDefinition
> {}
export const topicClusteringRunHistoryEntrySchema: TopicClusteringRunHistoryEntrySchema =
  topicClusteringRunHistoryEntrySchemaDefinition;

export type TopicClusteringRunHistoryEntry = z.infer<typeof topicClusteringRunHistoryEntrySchema>;

/**
 * One page of the retained run history, newest first. The cursor is the run id of the previous
 * page's last entry, so a run finishing between two reads never shifts what the next page returns.
 */
const topicClusteringRunHistoryPageInputSchemaDefinition = topicProjectInputSchema.safeExtend({
  cursor: z.string().min(1).optional(),
  limit: z.number().int().min(1).max(TOPIC_CLUSTERING_RUN_HISTORY_LIMIT).default(20),
});
export interface TopicClusteringRunHistoryPageInputSchema extends Named<
  typeof topicClusteringRunHistoryPageInputSchemaDefinition
> {}
export const topicClusteringRunHistoryPageInputSchema: TopicClusteringRunHistoryPageInputSchema =
  topicClusteringRunHistoryPageInputSchemaDefinition;
export type TopicClusteringRunHistoryPageInput = z.infer<
  typeof topicClusteringRunHistoryPageInputSchema
>;

/**
 * `cursor_expired` means the run the cursor names is no longer in the retained history (it keeps
 * only the newest runs): the reader restarts from the first page. `hasMore` never reaches runs
 * the projection has already discarded.
 */
const topicClusteringRunHistoryPageSchemaDefinition = z.discriminatedUnion("outcome", [
  z
    .object({
      outcome: z.literal("page"),
      entries: topicClusteringRunHistoryEntrySchema.array(),
      hasMore: z.boolean(),
      nextCursor: z.string().nullable(),
    })
    .strict(),
  z.object({ outcome: z.literal("cursor_expired") }).strict(),
]);
export interface TopicClusteringRunHistoryPageSchema extends Named<
  typeof topicClusteringRunHistoryPageSchemaDefinition
> {}
export const topicClusteringRunHistoryPageSchema: TopicClusteringRunHistoryPageSchema =
  topicClusteringRunHistoryPageSchemaDefinition;
export type TopicClusteringRunHistoryPage = z.infer<typeof topicClusteringRunHistoryPageSchema>;

/** What a manual clustering trigger did, which is not always "started a run". */
const topicClusteringTriggerResultSchemaDefinition = z.union([
  z.object({ started: z.literal(true) }).strict(),
  z.object({ started: z.literal(false), reason: z.literal("already_running") }).strict(),
  z
    .object({
      started: z.literal(false),
      reason: z.literal("topics_from_evaluation"),
      /** The online evaluation the project's topics come from. */
      monitorId: z.string(),
    })
    .strict(),
]);
export interface TopicClusteringTriggerResultSchema extends Named<
  typeof topicClusteringTriggerResultSchemaDefinition
> {}
export const topicClusteringTriggerResultSchema: TopicClusteringTriggerResultSchema =
  topicClusteringTriggerResultSchemaDefinition;
export type TopicClusteringTriggerResult = z.infer<typeof topicClusteringTriggerResultSchema>;

/** The named topic and subtopic counts the trace filters render. */
const namedTopicCountsSchemaDefinition = z.object({
  topicCounts: z.array(z.object({ id: z.string(), name: z.string(), count: z.number() })),
  subtopicCounts: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      count: z.number(),
      parentId: z.string().nullable().optional(),
    }),
  ),
});
export interface NamedTopicCountsSchema extends Named<typeof namedTopicCountsSchemaDefinition> {}
export const namedTopicCountsSchema: NamedTopicCountsSchema = namedTopicCountsSchemaDefinition;
export type NamedTopicCounts = z.infer<typeof namedTopicCountsSchema>;

/** The most projects one topic health read answers; a staff page holds at most 200. */
const TOPIC_HEALTH_PROJECT_LIMIT = 200;

const topicHealthInputSchemaDefinition = z
  .object({ projectIds: z.array(z.string().min(1)).max(TOPIC_HEALTH_PROJECT_LIMIT) })
  .strict();
export interface TopicHealthInputSchema extends Named<typeof topicHealthInputSchemaDefinition> {}
export const topicHealthInputSchema: TopicHealthInputSchema = topicHealthInputSchemaDefinition;
export type TopicHealthInput = z.infer<typeof topicHealthInputSchema>;

const count = z.number().int().nonnegative();
const topicLabelTallyShape = { resolved: count, dangling: count, empty: count, unlabelled: count };

/**
 * One project's topic health, ids and counts only (ADR-202): stored topics, and the hot tier's
 * conversations by whether their label resolves, dangles, was marked unassignable or is absent.
 */
const topicHealthSchemaDefinition = z
  .object({
    projectId: z.string(),
    topics: count,
    subtopics: count,
    windowStartMs: z.number(),
    windowEndMs: z.number(),
    labels: z.object(topicLabelTallyShape).strict(),
    weeks: z.array(z.object({ weekStartMs: z.number(), ...topicLabelTallyShape }).strict()),
    lastRunAt: z.number().nullable(),
    lastRunOutcome: z.string().nullable(),
    lastRunMode: z.string().nullable(),
    lastRunErrorCode: z.string().nullable(),
    isRunInProgress: z.boolean(),
  })
  .strict();
export interface TopicHealthSchema extends Named<typeof topicHealthSchemaDefinition> {}
export const topicHealthSchema: TopicHealthSchema = topicHealthSchemaDefinition;
export type TopicHealth = z.infer<typeof topicHealthSchema>;

/** The online evaluation a project's topics are read from: at most one per project (ADR-266). */
export type TopicDefaultEvaluation = Readonly<{
  projectId: string;
  monitorId: string;
  evaluatorId: string;
}>;

/** The project's conversation topics, and what the last clustering run did. */
export interface TopicApi {
  getAll(input: TopicProjectInput): Promise<Topic[]>;
  getNamesByIds(input: TopicNamesInput): Promise<Map<string, string>>;
  getClusteringStatus(input: TopicProjectInput): Promise<TopicClusteringStatus>;
  getClusteringRunHistory(input: TopicProjectInput): Promise<TopicClusteringRunHistoryEntry[]>;
  /** The same retained history a page at a time, newest first, beside the full read. */
  getClusteringRunHistoryPage(
    input: TopicClusteringRunHistoryPageInput,
  ): Promise<TopicClusteringRunHistoryPage>;
  /** Asks the project's clustering process for a run; ports main's `requestClustering`. */
  requestClustering(input: TopicClusteringRequestInput): Promise<void>;
  /** Each asked project's topic health for a staff investigation, in the order asked. */
  findHealth(input: TopicHealthInput): Promise<TopicHealth[]>;
  /** Groups one online evaluation window's texts into its topics (ADR-262). */
  clusterWindow(
    input: TopicWindowClusteringInput & { signal?: TopicWindowSignal },
  ): Promise<TopicWindowClusteringResult>;
  /** The project's default topic evaluation, once the move created one; none before (ADR-266). */
  findDefaultEvaluations(input: TopicProjectInput): Promise<TopicDefaultEvaluation[]>;
}

export const TopicApi = moduleApi<TopicApi>()("topic");
