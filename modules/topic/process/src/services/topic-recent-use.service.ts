import { createLogger } from "@langwatch/observability";
import type { TraceApi } from "@langwatch/trace-contract";

import { TOPIC_MOVE_BACKFILL_DAYS } from "../rules/topic-move.rules.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const logger = createLogger("langwatch:topic:recent-use");

/** Whether a trace of the last 30 days has a topic; `unreadable` is never read as either. */
export type TopicRecentUse = "used" | "unused" | "unreadable";

type TopicRecentUseDeps = Readonly<{
  traces: Pick<TraceApi, "readTopicAssignmentPage">;
  now: () => number;
}>;

/**
 * Whether a project's topics are in use: only a clustering that ran and succeeded gives a trace a
 * topic, while `Topic` rows stay forever. ADR-266, decision 11.
 * @see modules/topic/specs/topic-move-to-evaluation.feature
 */
export class TopicRecentUseService {
  static create(deps: TopicRecentUseDeps): TopicRecentUseService {
    return new TopicRecentUseService(deps);
  }

  private constructor(private readonly deps: TopicRecentUseDeps) {}

  async read({ projectId }: { projectId: string }): Promise<TopicRecentUse> {
    const now = this.deps.now();
    try {
      const { assignments } = await this.deps.traces.readTopicAssignmentPage({
        projectId,
        occurredSinceMs: now - TOPIC_MOVE_BACKFILL_DAYS * DAY_MS,
        occurredBeforeMs: now,
        limit: 1,
      });
      return assignments.length > 0 ? "used" : "unused";
    } catch (error) {
      logger.warn({ error, projectId }, "could not read the project's recent topics");
      return "unreadable";
    }
  }
}
