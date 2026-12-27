import { nowInstant } from "@langwatch/time";
import type {
  TraceConversationPresence,
  TraceTopicAssignmentPage,
  TraceTopicAssignmentPageInput,
  TraceTopicLabelCounts,
  TraceTopicLabelCountsInput,
} from "@langwatch/trace-contract";

import type { TraceClusteringSampleRepository } from "../repositories/trace-clustering-sample.repository.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Labels are counted over the hot tier. */
const LABEL_WINDOW_DAYS = 49;

/** The topic labels of a project's traces, read from trace's own summaries. */
export class TraceTopicClusteringReadService {
  static create(options: {
    repository: TraceClusteringSampleRepository;
    now?: () => number;
  }): TraceTopicClusteringReadService {
    return new TraceTopicClusteringReadService(
      options.repository,
      options.now ?? (() => nowInstant().epochMilliseconds),
    );
  }

  private constructor(
    private readonly repository: TraceClusteringSampleRepository,
    private readonly now: () => number,
  ) {}

  /** The hot tier's conversations by how their topic label resolves. */
  async readLabelCounts(input: TraceTopicLabelCountsInput): Promise<TraceTopicLabelCounts> {
    const windowEndMs = this.now();
    const windowStartMs = windowEndMs - LABEL_WINDOW_DAYS * DAY_MS;
    const counted = await this.repository.countLabelsByWeek({
      tenantId: input.projectId,
      windowStartMs,
      windowEndMs,
      topicIds: input.topicIds,
      subtopicIds: input.subtopicIds,
    });
    const byWeek = new Map(counted.map((week) => [week.weekStartMs, week]));
    const weeks = TraceTopicClusteringReadService.weekStartsOf({ windowStartMs, windowEndMs }).map(
      (weekStartMs) =>
        byWeek.get(weekStartMs) ?? {
          weekStartMs,
          resolved: 0,
          dangling: 0,
          empty: 0,
          unlabelled: 0,
        },
    );
    return { windowStartMs, windowEndMs, weeks };
  }

  /** Every UTC Monday whose week touches the window, so a quiet week reads as zeros. */
  private static weekStartsOf({
    windowStartMs,
    windowEndMs,
  }: {
    windowStartMs: number;
    windowEndMs: number;
  }): number[] {
    const startDay = Math.floor(windowStartMs / DAY_MS);
    // Epoch day 0 was a Thursday, three days after a Monday.
    const mondayOffset = (startDay + 3) % 7;
    const starts: number[] = [];
    for (let at = (startDay - mondayOffset) * DAY_MS; at < windowEndMs; at += 7 * DAY_MS) {
      starts.push(at);
    }
    return starts;
  }

  /** One page of the traces that carry a topic, newest first; a full page names the next. */
  async readAssignmentPage(
    input: TraceTopicAssignmentPageInput,
  ): Promise<TraceTopicAssignmentPage> {
    const rows = await this.repository.findAssignedRows({
      tenantId: input.projectId,
      windowStartMs: input.occurredSinceMs,
      windowEndMs: input.occurredBeforeMs,
      ...(input.after ? { searchAfter: input.after } : {}),
      limit: input.limit,
    });
    const last = rows.at(-1);
    return {
      assignments: rows,
      next: last && rows.length >= input.limit ? [last.occurredAtMs, last.traceId] : undefined,
    };
  }

  async readConversationPresence(input: {
    projectId: string;
    occurredSinceMs: number;
    occurredBeforeMs: number;
  }): Promise<TraceConversationPresence> {
    const hasConversations = await this.repository.hasConversations({
      tenantId: input.projectId,
      windowStartMs: input.occurredSinceMs,
      windowEndMs: input.occurredBeforeMs,
    });
    return { hasConversations };
  }
}
