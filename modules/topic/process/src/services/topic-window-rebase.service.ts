import type { ModelProviderApi, SpendOnlineEvaluation } from "@langwatch/model-provider-contract";
import type { TopicWindowSignal } from "@langwatch/topic-contract";

import type {
  EvaluationTopicRow,
  NewEvaluationTopic,
} from "../repositories/evaluation-topic.repository.ts";
import { type ClusterItem, rebasedTopicsOf } from "../rules/topic-hierarchy.rules.ts";
import { fixedSizeEmbedding } from "../rules/topic-vectors.rules.ts";

export const TOPIC_WINDOW_EMBEDDINGS_FEATURE_KEY = "analytics.topic_clustering_embeddings";

type RebaseModels = Pick<ModelProviderApi, "embedTexts">;

export type TopicWindowRebase = Readonly<{
  topics: NewEvaluationTopic[];
  /** What the name embeddings cost: null when unpriced, absent when no model was called. */
  costUsd?: number | null;
}>;

/**
 * Moves kept topics made with another embeddings model to this one: their names re-embedded start
 * their centroids, so the names survive a model change. ADR-262 decision 5.
 * @see modules/topic/specs/topic-window-clustering.feature
 */
export class TopicWindowRebaseService {
  static create(deps: { models: RebaseModels }): TopicWindowRebaseService {
    return new TopicWindowRebaseService(deps.models);
  }

  private constructor(private readonly models: RebaseModels) {}

  /** No topics when nothing is kept, or the names come back from another model. */
  async rebase({
    projectId,
    onlineEvaluation,
    signal,
    stored,
    items,
    model,
  }: {
    projectId: string;
    onlineEvaluation: SpendOnlineEvaluation;
    signal?: TopicWindowSignal;
    stored: readonly EvaluationTopicRow[];
    items: readonly ClusterItem[];
    model: string;
  }): Promise<TopicWindowRebase> {
    if (stored.length === 0) return { topics: [] };
    const embedded = await this.models.embedTexts({
      projectId,
      featureKey: TOPIC_WINDOW_EMBEDDINGS_FEATURE_KEY,
      texts: stored.map((row) => row.name),
      onlineEvaluation,
      ...(signal ? { signal } : {}),
    });
    if (embedded.model !== model) return { topics: [], costUsd: embedded.costUsd };
    const names = stored.map((row, index) => ({
      name: row.name,
      vector: fixedSizeEmbedding(embedded.embeddings[index] ?? []),
      p95: row.p95Distance,
    }));
    const topics = rebasedTopicsOf({ items, names }).map((topic) => ({
      name: topic.name,
      centroid: Array.from(topic.centroid),
      p95Distance: topic.p95,
      embeddingsModel: model,
    }));
    return { topics, costUsd: embedded.costUsd };
  }
}
