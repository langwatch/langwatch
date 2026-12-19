/**
 * Topic clustering for one online evaluation window (ADR-262): the texts go in, each text's topic
 * name (or none) comes out, the evaluation's topic set kept between windows.
 * @see modules/topic/specs/topic-window-clustering.feature
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

/** Items one topic window reads, and how many of them Ward links; the rest are assigned. */
export const TOPIC_WINDOW_MAX_ITEMS = 5_000;
export const TOPIC_WARD_MAX_ITEMS = 2_000;
/** Texts a first window needs before it looks for topics. */
export const TOPIC_FIRST_WINDOW_MIN_TEXTS = 10;
/** Characters of an item's text that are embedded and named. */
export const TOPIC_TEXT_MAX_CHARACTERS = 2_000;
/** The label of an item that fits no topic. */
export const TOPIC_OTHER_LABEL = "Other";

const topicWindowClusteringInputSchemaDefinition = z
  .object({
    projectId: z.string().min(1),
    /** The online evaluation the topic set belongs to. */
    monitorId: z.string().min(1),
    /** Seeds the naming samples, so a replayed window asks the same. */
    seed: z.string(),
    texts: z.array(z.string().min(1)).max(TOPIC_WINDOW_MAX_ITEMS),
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
    })
    .strict(),
]);
export interface TopicWindowClusteringResultSchema extends Named<
  typeof topicWindowClusteringResultSchemaDefinition
> {}
export const topicWindowClusteringResultSchema: TopicWindowClusteringResultSchema =
  topicWindowClusteringResultSchemaDefinition;
export type TopicWindowClusteringResult = z.infer<typeof topicWindowClusteringResultSchema>;
