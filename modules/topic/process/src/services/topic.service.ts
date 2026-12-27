import {
  topicClusteringStatusSchema,
  topicNamesInputSchema,
  topicProjectInputSchema,
  type Topic,
  topicClusteringRunHistoryPageInputSchema,
  type TopicClusteringRunHistoryEntry,
  type TopicClusteringRunHistoryPage,
  type TopicClusteringRunHistoryPageInput,
  type TopicClusteringStatus,
  type TopicDefaultEvaluation,
  type TopicNamesInput,
  type TopicProjectInput,
  TOPIC_CLUSTERING_STALE_RUN_MS,
} from "@langwatch/topic-contract";

import type { TopicRepository } from "../repositories/topic.repository.ts";

type ActiveEvaluations = (input: TopicProjectInput) => Promise<TopicDefaultEvaluation[]>;
type NextEvaluations = (input: {
  projectId: string;
  hasTopics: boolean;
}) => Promise<TopicDefaultEvaluation[]>;

export class TopicService {
  static create(options: {
    repository: TopicRepository;
    /** The evaluation the project's topics come from (ADR-266). */
    activeEvaluations?: ActiveEvaluations;
    /** The evaluations the topics will come from once they report their first result. */
    nextEvaluations?: NextEvaluations;
    now?: () => number;
  }): TopicService {
    return new TopicService({
      repository: options.repository,
      activeEvaluations: options.activeEvaluations ?? (() => Promise.resolve([])),
      nextEvaluations: options.nextEvaluations ?? (() => Promise.resolve([])),
      now: options.now ?? Date.now,
    });
  }

  private readonly repository: TopicRepository;
  private readonly activeEvaluations: ActiveEvaluations;
  private readonly nextEvaluations: NextEvaluations;
  private readonly now: () => number;

  private constructor(deps: {
    repository: TopicRepository;
    activeEvaluations: ActiveEvaluations;
    nextEvaluations: NextEvaluations;
    now: () => number;
  }) {
    this.repository = deps.repository;
    this.activeEvaluations = deps.activeEvaluations;
    this.nextEvaluations = deps.nextEvaluations;
    this.now = deps.now;
  }

  getAll(input: TopicProjectInput): Promise<Topic[]> {
    return this.repository.findAll(topicProjectInputSchema.parse(input));
  }

  getNamesByIds(input: TopicNamesInput): Promise<Map<string, string>> {
    return this.repository.findNamesByIds(topicNamesInputSchema.parse(input));
  }

  async getClusteringStatus(input: TopicProjectInput): Promise<TopicClusteringStatus> {
    const parsed = topicProjectInputSchema.parse(input);
    const [result, evaluations] = await Promise.all([
      this.repository.findClusteringStatus(parsed),
      this.topicEvaluations(parsed),
    ]);
    const { projection } = result;
    const isInProgress =
      projection?.inProgressRunId !== null &&
      projection?.inProgressRunId !== undefined &&
      this.now() - (projection.inProgressStartedAt ?? projection.occurredAt) <
        TOPIC_CLUSTERING_STALE_RUN_MS;
    const status = {
      lastRequestedAt: projection?.lastRequestedAt ?? null,
      lastRequestTrigger: projection?.lastRequestTrigger ?? null,
      lastRunAt: projection?.lastRunAt ?? null,
      lastRunOutcome: projection?.lastRunOutcome ?? null,
      lastRunMode: projection?.lastRunMode ?? null,
      lastRunSkippedReason: projection?.lastRunSkippedReason ?? null,
      lastRunErrorCode: projection?.lastRunErrorCode ?? null,
      isLastRunErrorUserActionable: projection?.lastRunErrorUserActionable ?? false,
      lastRunTracesProcessed: projection?.lastRunTracesProcessed ?? 0,
      lastRunTopicsCount: projection?.lastRunTopicsCount ?? 0,
      lastRunSubtopicsCount: projection?.lastRunSubtopicsCount ?? 0,
      isInProgress,
      topicsEvaluationId: evaluations[0]?.monitorId ?? null,
    };

    return topicClusteringStatusSchema.parse(status);
  }

  private async topicEvaluations(input: TopicProjectInput): Promise<TopicDefaultEvaluation[]> {
    const active = await this.activeEvaluations(input);
    if (active.length > 0) return active;
    const topics = await this.repository.findAll(input);
    return this.nextEvaluations({ ...input, hasTopics: topics.length > 0 });
  }

  async getClusteringRunHistory(
    input: TopicProjectInput,
  ): Promise<TopicClusteringRunHistoryEntry[]> {
    return this.readRunHistory(topicProjectInputSchema.parse(input));
  }

  /**
   * The next page after `cursor`, the run id of the previous page's last entry. The position is
   * found by that id in the retained list, so a run finishing since the last read changes nothing,
   * and a run the projection has trimmed away answers `cursor_expired`.
   */
  async getClusteringRunHistoryPage(
    input: TopicClusteringRunHistoryPageInput,
  ): Promise<TopicClusteringRunHistoryPage> {
    const { projectId, cursor, limit } = topicClusteringRunHistoryPageInputSchema.parse(input);
    const history = await this.readRunHistory({ projectId });
    const cursorAt = cursor === void 0 ? -1 : history.findIndex((run) => run.runId === cursor);
    if (cursor !== void 0 && cursorAt === -1) return { outcome: "cursor_expired" };

    const start = cursorAt + 1;
    const entries = history.slice(start, start + limit);
    const hasMore = start + limit < history.length;

    return {
      outcome: "page",
      entries,
      hasMore,
      nextCursor: hasMore ? (entries.at(-1)?.runId ?? null) : null,
    };
  }

  private async readRunHistory(
    input: TopicProjectInput,
  ): Promise<TopicClusteringRunHistoryEntry[]> {
    const runs = await this.repository.findClusteringRunHistory(input);

    return runs.map((run) =>
      run.outcome === "running" && this.now() - run.startedAt >= TOPIC_CLUSTERING_STALE_RUN_MS
        ? { ...run, outcome: "abandoned" }
        : run,
    );
  }
}
