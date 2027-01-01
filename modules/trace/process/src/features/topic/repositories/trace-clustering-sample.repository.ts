/** One trace_summaries row at its latest version, as topic clustering pages them. */
export interface TraceClusteringSampleRow {
  traceId: string;
  computedInput: string | null;
  topicId: string | null;
  subtopicId: string | null;
  occurredAtMs: number;
}

export interface TraceClusteringSampleCounts {
  total: number;
  recent: number;
  assigned: number;
}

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

/** The trace reads topic clustering runs, over trace's own summaries. */
export abstract class TraceClusteringSampleRepository {
  abstract countTraces(input: {
    tenantId: string;
    recentSinceMs: number;
    windowStartMs: number;
  }): Promise<TraceClusteringSampleCounts>;

  /** At most 2000 traces, unordered: the caller sorts, because the query must not buffer. */
  abstract findPageRows(input: {
    tenantId: string;
    windowStartMs: number;
    /** Exclusive upper bound on OccurredAt; now when absent. */
    windowEndMs?: number;
    unassignedFrom?: { topicIds: readonly string[]; subtopicIds: readonly string[] };
    /** Only traces labelled with a missing topic; takes the place of `unassignedFrom`. */
    danglingFrom?: { topicIds: readonly string[]; subtopicIds: readonly string[] };
    /** Rows per page; 2000 when absent. */
    limit?: number;
    searchAfter?: readonly [number, string];
  }): Promise<TraceClusteringSampleRow[]>;

  /** Traces whose latest version carries a topic, OccurredAt descending then TraceId. */
  abstract findAssignedRows(input: {
    tenantId: string;
    windowStartMs: number;
    windowEndMs: number;
    searchAfter?: readonly [number, string];
    limit: number;
  }): Promise<TraceTopicAssignmentRow[]>;

  /** Whether `[windowStartMs, windowEndMs)` has any trace that is not removed. */
  abstract hasTraces(input: {
    tenantId: string;
    windowStartMs: number;
    windowEndMs: number;
  }): Promise<boolean>;

  /** Whether any trace in `[windowStartMs, windowEndMs)` has a topic at its latest version. */
  abstract hasTopics(input: {
    tenantId: string;
    windowStartMs: number;
    windowEndMs: number;
  }): Promise<boolean>;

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
