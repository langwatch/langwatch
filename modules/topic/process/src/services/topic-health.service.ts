import { pMapLimited } from "@langwatch/eventing";
import {
  topicHealthInputSchema,
  topicHealthSchema,
  type TopicHealth,
  type TopicHealthInput,
} from "@langwatch/topic-contract";
import type { TraceApi, TraceTopicLabelTally } from "@langwatch/trace-contract";

import type { TopicService } from "./topic.service.ts";

/** Projects read at once, so one staff page never floods ClickHouse. */
const PROJECTS_IN_FLIGHT = 4;

/**
 * Topic health for a staff investigation (ADR-202): the stored topics counted, the labels counted
 * by trace against their ids, and the last run. Ids and counts only, never a topic's name.
 * Spec: modules/topic/specs/topic-health.feature
 */
export class TopicHealthService {
  static create(options: {
    topics: Pick<TopicService, "getAll" | "getClusteringStatus">;
    traces: Pick<TraceApi, "readTopicLabelCounts">;
  }): TopicHealthService {
    return new TopicHealthService(options.topics, options.traces);
  }

  private constructor(
    private readonly topics: Pick<TopicService, "getAll" | "getClusteringStatus">,
    private readonly traces: Pick<TraceApi, "readTopicLabelCounts">,
  ) {}

  async findHealth(input: TopicHealthInput): Promise<TopicHealth[]> {
    const { projectIds } = topicHealthInputSchema.parse(input);
    const byProject = new Map<string, TopicHealth>();
    await pMapLimited({
      items: [...new Set(projectIds)],
      concurrency: PROJECTS_IN_FLIGHT,
      fn: async (projectId) => {
        byProject.set(projectId, await this.projectHealth({ projectId }));
      },
    });
    return projectIds.flatMap((projectId) => {
      const health = byProject.get(projectId);
      return health ? [health] : [];
    });
  }

  private async projectHealth({ projectId }: { projectId: string }): Promise<TopicHealth> {
    const [stored, status] = await Promise.all([
      this.topics.getAll({ projectId }),
      this.topics.getClusteringStatus({ projectId }),
    ]);
    const topicIds = stored.filter((topic) => topic.parentId === null).map((topic) => topic.id);
    const subtopicIds = stored.filter((topic) => topic.parentId !== null).map((topic) => topic.id);
    const counts = await this.traces.readTopicLabelCounts({ projectId, topicIds, subtopicIds });
    const labels = counts.weeks.reduce<TraceTopicLabelTally>(
      (sum, week) => ({
        resolved: sum.resolved + week.resolved,
        dangling: sum.dangling + week.dangling,
        empty: sum.empty + week.empty,
        unlabelled: sum.unlabelled + week.unlabelled,
      }),
      { resolved: 0, dangling: 0, empty: 0, unlabelled: 0 },
    );
    return topicHealthSchema.parse({
      projectId,
      topics: topicIds.length,
      subtopics: subtopicIds.length,
      windowStartMs: counts.windowStartMs,
      windowEndMs: counts.windowEndMs,
      labels,
      weeks: counts.weeks.map((week) => ({
        weekStartMs: week.weekStartMs,
        resolved: week.resolved,
        dangling: week.dangling,
        empty: week.empty,
        unlabelled: week.unlabelled,
      })),
      lastRunAt: status.lastRunAt,
      lastRunOutcome: status.lastRunOutcome,
      lastRunMode: status.lastRunMode,
      lastRunErrorCode: status.lastRunErrorCode,
      isRunInProgress: status.isInProgress,
    });
  }
}
