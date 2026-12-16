import type {
  ProjectionStoreContext,
  StateProjectionStore,
  StoredProjection,
  StoredProjectionRead,
} from "@langwatch/eventing";
import { generate } from "@langwatch/ksuid";
import { Temporal } from "@langwatch/time";

import type { TopicModelData } from "../../eventing/topic-model.projection.ts";
import type { TopicMemoryStore } from "./topic-memory.store.ts";

/**
 * The memory twin of `PrismaTopicModelProjectionRepository`: it writes through to the rows the
 * clustering repository reads, cursor last, as the Postgres store does.
 */
export class MemoryTopicModelProjectionRepository implements StateProjectionStore<TopicModelData> {
  static create(store: TopicMemoryStore): MemoryTopicModelProjectionRepository {
    return new MemoryTopicModelProjectionRepository(store);
  }

  readonly #rows = new Map<string, StoredProjection<TopicModelData>>();

  private constructor(private readonly memory: TopicMemoryStore) {}

  async get(
    _projectionKey: string,
    context: ProjectionStoreContext,
  ): Promise<StoredProjectionRead<TopicModelData>> {
    const projection = this.#rows.get(String(context.tenantId));
    return projection ? { kind: "folded", projection } : { kind: "empty" };
  }

  async store(
    projection: StoredProjection<TopicModelData>,
    context: ProjectionStoreContext,
  ): Promise<void> {
    const projectId = String(context.tenantId);
    this.#rows.set(projectId, projection);
    const rows = this.memory.clusteringProject(projectId);
    const topics = projection.state.Topics;
    rows.topicIndex = topics.map((topic) => ({
      id: topic.id,
      parentId: topic.parentId,
      createdAt: Temporal.Instant.fromEpochMilliseconds(topic.firstRecordedAt),
    }));
    const modelRows = topics.map((topic) => ({
      id: topic.id,
      name: topic.name,
      centroid: topic.centroid,
      p95Distance: topic.p95Distance,
      parentId: topic.parentId,
    }));
    rows.modelTopics = modelRows.filter((topic) => topic.parentId === null);
    rows.modelSubtopics = modelRows.filter((topic) => topic.parentId !== null);
    rows.topicModelCursorId ??= generate("topicmodel").toString();
    rows.topicModelCursorOccurredAtMs = projection.occurredAt;
  }
}
