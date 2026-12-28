/** One UTC week's conversations by how their latest topic label resolves. */
export interface TraceClusteringLabelWeekRow {
  weekStartMs: number;
  resolved: number;
  dangling: number;
  empty: number;
  unlabelled: number;
}

/** One trace's latest topic label, with its conversation id when it has one. */
export interface TraceTopicAssignmentRow {
  traceId: string;
  conversationId: string | null;
  topicId: string;
  subtopicId: string | null;
  occurredAtMs: number;
}

/** Reads of the traces' topic labels, over trace's own summaries. */
export abstract class TraceClusteringSampleRepository {
  /** Traces whose latest version carries a topic, OccurredAt descending then TraceId. */
  abstract findAssignedRows(input: {
    tenantId: string;
    windowStartMs: number;
    windowEndMs: number;
    searchAfter?: readonly [number, string];
    limit: number;
  }): Promise<TraceTopicAssignmentRow[]>;

  /** Whether any trace in `[windowStartMs, windowEndMs)` carries a conversation id. */
  abstract hasConversations(input: {
    tenantId: string;
    windowStartMs: number;
    windowEndMs: number;
  }): Promise<boolean>;

  /** Each trace in `[windowStartMs, windowEndMs)` once, at its latest version, by its label. */
  abstract countLabelsByWeek(input: {
    tenantId: string;
    windowStartMs: number;
    windowEndMs: number;
    topicIds: readonly string[];
    subtopicIds: readonly string[];
  }): Promise<TraceClusteringLabelWeekRow[]>;
}
