import type { Topic, TopicClusteringRunHistoryEntry } from "@langwatch/topic-contract";

import type {
  TopicClusteringModelRow,
  TopicClusteringSeedTopicRow,
  TopicClusteringTopicIndexRow,
} from "../topic-clustering.repository.ts";
import type { TopicDefaultEvaluationRow } from "../topic-default-evaluation.repository.ts";
import type { TopicClusteringStatusRecord } from "../topic.repository.ts";

/** One project's read rows, as the Prisma repository would read them back. */
export type MemoryTopicProject = Readonly<{
  topics: readonly Topic[];
  clusteringStatus: TopicClusteringStatusRecord["projection"];
  clusteringRunHistory: readonly TopicClusteringRunHistoryEntry[];
}>;

/** One recorded clustering cost row, as the ledger keeps it. */
type MemoryClusteringCost = Readonly<{
  projectId: string;
  amount: number;
  currency: "USD" | "EUR";
  tracesCount: number;
  topicsCount: number;
  subtopicsCount: number;
  isIncremental: boolean;
  /** When the row was recorded, epoch milliseconds. */
  recordedAtMs: number;
}>;

/** One project's clustering rows: the model the runner pages against. */
export type MemoryClusteringProject = {
  exists: boolean;
  eligible: boolean;
  topicModelCursorId: string | null;
  /** Business time of the last record the cursor folded. */
  topicModelCursorOccurredAtMs?: number;
  topicIndex: TopicClusteringTopicIndexRow[];
  modelTopics: TopicClusteringModelRow[];
  modelSubtopics: TopicClusteringModelRow[];
  seedTopics: TopicClusteringSeedTopicRow[];
};

/** The clustering defaults for a project nothing has been seeded for. */
function emptyClusteringProject(): MemoryClusteringProject {
  return {
    exists: true,
    eligible: false,
    topicModelCursorId: null,
    topicIndex: [],
    modelTopics: [],
    modelSubtopics: [],
    seedTopics: [],
  };
}

/**
 * The one store behind every memory-tier topic row, like one Postgres
 * connection serving them: a cost recorded via the clustering repository
 * is what the store answers with; a project seeded once is shared by both.
 */
export class TopicMemoryStore {
  static create(projects: Map<string, MemoryTopicProject> = new Map()): TopicMemoryStore {
    return new TopicMemoryStore(projects);
  }

  readonly clustering = new Map<string, MemoryClusteringProject>();
  readonly costs: MemoryClusteringCost[] = [];
  readonly defaultEvaluations = new Map<string, TopicDefaultEvaluationRow>();

  private constructor(readonly projects: Map<string, MemoryTopicProject>) {}

  /** The project's clustering rows, created empty on first touch. */
  clusteringProject(projectId: string): MemoryClusteringProject {
    const existing = this.clustering.get(projectId);
    if (existing) return existing;

    const created = emptyClusteringProject();
    this.clustering.set(projectId, created);
    return created;
  }
}
