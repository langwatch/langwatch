import type {
  TopicDefaultEvaluationRepository,
  TopicDefaultEvaluationRow,
} from "../topic-default-evaluation.repository.ts";
import type { TopicMemoryStore } from "./topic-memory.store.ts";

/** The Prisma repository's behaviour over the shared memory store: one row per project. */
export class MemoryTopicDefaultEvaluationRepository implements TopicDefaultEvaluationRepository {
  static create(store: TopicMemoryStore): MemoryTopicDefaultEvaluationRepository {
    return new MemoryTopicDefaultEvaluationRepository(store);
  }

  private constructor(private readonly store: TopicMemoryStore) {}

  find(input: { projectId: string }): Promise<TopicDefaultEvaluationRow | null> {
    return Promise.resolve(this.store.defaultEvaluations.get(input.projectId) ?? null);
  }

  save(row: TopicDefaultEvaluationRow): Promise<void> {
    this.store.defaultEvaluations.set(row.projectId, { ...row });
    return Promise.resolve();
  }
}
