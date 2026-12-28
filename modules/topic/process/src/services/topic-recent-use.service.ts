import {
  INDEFINITE_RETENTION_DAYS,
  type DataRetentionApi,
} from "@langwatch/data-retention-contract";
import { createLogger } from "@langwatch/observability";
import type { TraceApi } from "@langwatch/trace-contract";

import { TOPIC_MOVE_BACKFILL_DAYS } from "../rules/topic-move.rules.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const logger = createLogger("langwatch:topic:recent-use");

/** Whether a trace of the last 30 days has a topic; `idle` is a project with no trace at all. */
type TopicRecentUse = "used" | "unused" | "idle" | "unreadable";

/** Whether a trace since a moment had a topic; `unknown` when some may have been deleted since. */
type TopicUseSince = "used" | "unused" | "unknown" | "unreadable";

type TopicRecentUseDeps = Readonly<{
  traces: Pick<TraceApi, "readTopicPresence">;
  retention: Pick<DataRetentionApi, "getResolvedForProject">;
  now: () => number;
}>;

/**
 * Whether a project's topics are in use: only a clustering that ran and succeeded gives a trace a
 * topic, while `Topic` rows stay forever. ADR-266, decisions 11 and 12.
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
      const { hasTraces, hasTopics } = await this.deps.traces.readTopicPresence({
        projectId,
        occurredSinceMs: now - TOPIC_MOVE_BACKFILL_DAYS * DAY_MS,
        occurredBeforeMs: now,
      });
      if (hasTopics) return "used";
      return hasTraces ? "unused" : "idle";
    } catch (error) {
      logger.warn({ error, projectId }, "could not read the project's recent topics");
      return "unreadable";
    }
  }

  /**
   * The same since `sinceMs`. `unused` needs proof that no trace of that time was deleted: the
   * retention of today reaches back to it, and a trace from before it is still there, which a
   * shorter retention in between would have deleted.
   */
  async readSince({
    projectId,
    sinceMs,
  }: {
    projectId: string;
    sinceMs: number;
  }): Promise<TopicUseSince> {
    const now = this.deps.now();
    try {
      const { hasTopics } = await this.deps.traces.readTopicPresence({
        projectId,
        occurredSinceMs: sinceMs,
        occurredBeforeMs: now,
      });
      if (hasTopics) return "used";
      const { traces: days } = await this.deps.retention.getResolvedForProject({ projectId });
      if (days !== INDEFINITE_RETENTION_DAYS && now - sinceMs >= days * DAY_MS) return "unknown";
      const before = await this.deps.traces.readTopicPresence({
        projectId,
        occurredSinceMs: 0,
        occurredBeforeMs: sinceMs,
      });
      return before.hasTraces ? "unused" : "unknown";
    } catch (error) {
      logger.warn({ error, projectId }, "could not read the project's earlier topics");
      return "unreadable";
    }
  }
}
