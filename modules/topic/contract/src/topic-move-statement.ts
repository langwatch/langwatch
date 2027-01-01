/** Where a topic evaluation's text is one trace's input: the variable and the column it reads. */
export const TOPIC_TRACE_INPUT = { name: "input", column: "CapturedInput" } as const;

/**
 * One item per trace with its input as the text, over the window the batch binds. It reads what the
 * daily clustering reads, so its topics say no more than those did (ADR-266).
 */
export const TOPIC_TRACE_STATEMENT = [
  "SELECT TraceId,",
  `  ${TOPIC_TRACE_INPUT.column} AS ${TOPIC_TRACE_INPUT.name}`,
  "FROM traces",
  "WHERE OccurredAt >= {dashboard_context_period_start:DateTime64(3)}",
  "  AND OccurredAt < {dashboard_context_period_end:DateTime64(3)}",
].join("\n");

/** One item per conversation with its transcript as the text, over the same window. */
export const TOPIC_CONVERSATION_STATEMENT = [
  "SELECT TraceId,",
  "  ConversationId,",
  "  conversation(ConversationId) AS conversation",
  "FROM conversations",
  "WHERE LastTraceAt >= {dashboard_context_period_start:DateTime64(3)}",
  "  AND LastTraceAt < {dashboard_context_period_end:DateTime64(3)}",
].join("\n");
