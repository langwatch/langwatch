import { maxDailySpend } from "../../rules/topic-move.rules.ts";
import {
  TopicClusteringRepository,
  type TopicClusteringSeedTopicRow,
} from "../topic-clustering.repository.ts";
import type { MemoryClusteringProject, TopicMemoryStore } from "./topic-memory.store.ts";

/**
 * The Prisma clustering repository's observable behaviour over the shared
 * store: the same keyset paging and the same "unknown project answers nothing".
 */
export class MemoryTopicClusteringRepository extends TopicClusteringRepository {
  static create(store: TopicMemoryStore): MemoryTopicClusteringRepository {
    return new MemoryTopicClusteringRepository(store);
  }

  private constructor(private readonly store: TopicMemoryStore) {
    super();
  }

  findMaxDailyClusteringSpend(params: { projectId: string; sinceMs: number }): Promise<number> {
    const rows = this.store.costs
      .filter((cost) => cost.projectId === params.projectId && cost.recordedAtMs >= params.sinceMs)
      .map((cost) => ({ amount: cost.amount, atMs: cost.recordedAtMs }));
    return Promise.resolve(maxDailySpend(rows));
  }

  findTopicModelCursor(projectId: string): Promise<{ id: string; occurredAtMs: number } | null> {
    const project = this.store.clustering.get(projectId);
    const cursorId = project?.topicModelCursorId ?? null;
    return Promise.resolve(
      cursorId === null
        ? null
        : { id: cursorId, occurredAtMs: project?.topicModelCursorOccurredAtMs ?? 0 },
    );
  }

  findSeedTopicRows(projectId: string): Promise<TopicClusteringSeedTopicRow[]> {
    return Promise.resolve([...(this.store.clustering.get(projectId)?.seedTopics ?? [])]);
  }

  findProjectsWithTopicsPage(params: {
    afterId: string | null;
    take: number;
  }): Promise<{ id: string }[]> {
    return Promise.resolve(this.page(params, (project) => project.seedTopics.length > 0));
  }

  findOwnedTopicModelProjectIds(projectIds: string[]): Promise<string[]> {
    return Promise.resolve(
      projectIds.filter((id) => this.store.clustering.get(id)?.topicModelCursorId != null),
    );
  }

  /** Keyset paging, ascending by id and strictly after the cursor. */
  private page(
    params: { afterId: string | null; take: number },
    matches: (project: MemoryClusteringProject) => boolean,
  ): { id: string }[] {
    return [...this.store.clustering.entries()]
      .filter(
        ([id, project]) => matches(project) && (params.afterId === null || id > params.afterId),
      )
      .map(([id]) => id)
      .toSorted()
      .slice(0, params.take)
      .map((id) => ({ id }));
  }
}
