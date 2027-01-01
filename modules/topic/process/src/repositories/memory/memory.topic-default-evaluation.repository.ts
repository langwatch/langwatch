import type {
  TopicDefaultEvaluationDraft,
  TopicDefaultEvaluationRepository,
  TopicDefaultEvaluationRow,
  TopicDefaultEvaluationSave,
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

  create(row: TopicDefaultEvaluationDraft): Promise<boolean> {
    if (this.store.defaultEvaluations.has(row.projectId)) return Promise.resolve(false);
    this.store.defaultEvaluations.set(row.projectId, { ...row, version: 0 });
    return Promise.resolve(true);
  }

  save(row: TopicDefaultEvaluationRow): Promise<TopicDefaultEvaluationSave> {
    const current = this.store.defaultEvaluations.get(row.projectId);
    if (current?.version !== row.version) return Promise.resolve({ saved: false });
    const next = {
      ...current,
      evaluatorId: row.evaluatorId,
      monitorId: row.monitorId,
      monitorCreated: row.monitorCreated,
      backfillAfter: row.backfillAfter,
      movedAtMs: row.movedAtMs,
      version: row.version + 1,
    };
    this.store.defaultEvaluations.set(row.projectId, next);
    return Promise.resolve({ saved: true, row: next });
  }

  findProjectIdsPage(input: { afterId: string | null; take: number }): Promise<string[]> {
    const after = input.afterId ?? "";
    const ids = [...this.store.defaultEvaluations.keys()].filter((id) => id > after);
    return Promise.resolve(ids.toSorted().slice(0, input.take));
  }
}
