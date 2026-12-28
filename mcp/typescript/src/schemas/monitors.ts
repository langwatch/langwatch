import { z } from "zod";

/** The words an agent sets up an online evaluation with; the same names the REST API takes. */

export const monitorLevelSchema = z
  .enum(["trace", "conversation", "thread", "batch"])
  .describe(
    'What one judged item is: "trace" (default), "conversation" once it ended ("thread" is its older name), or "batch", every item of a period judged on a schedule (send `schedule`).',
  );

export const monitorEndRuleInputSchema = z
  .object({
    onEndedAttribute: z
      .boolean()
      .default(true)
      .describe("The span attribute langwatch.conversation.ended ends the conversation."),
    alsoEndsWhen: z
      .string()
      .nullable()
      .default(null)
      .describe(
        "One LangWatchQL condition over traces that ends it, e.g. Attributes['metadata.status'] = 'resolved'.",
      ),
    quietMinutes: z
      .number()
      .int()
      .min(1)
      .max(10_080)
      .nullable()
      .default(30)
      .describe("Minutes with no new trace that end it; null for never."),
  })
  .describe(
    "When a conversation counts as ended, at level conversation. Left out on create: the ended attribute or 30 quiet minutes. Sent, it replaces the saved one as a whole.",
  );

export const monitorScheduleInputSchema = z
  .object({
    cron: z.string().describe('A five-field cron, e.g. "0 9 * * 1" for every Monday at 09:00.'),
    timezone: z.string().default("UTC").describe("An IANA time zone, e.g. Europe/Amsterdam."),
    windowDays: z
      .number()
      .int()
      .min(1)
      .max(90)
      .optional()
      .describe("Days each batch looks back; left out, one period of the cron."),
  })
  .describe("When a batch runs. Needed at level batch, refused at the others.");

export const monitorPreconditionsInputSchema = z.array(
  z.object({
    field: z.string().describe("A trace field, such as input or metadata.labels"),
    rule: z.enum(["is", "contains", "not_contains", "matches_regex"]),
    value: z.string().min(1).max(500),
    key: z.string().optional().describe('The key of metadata.value to read, such as "plan"'),
    subkey: z.string().optional(),
  }),
);

export const MONITOR_PRECONDITIONS_DESCRIPTION =
  'Judge a match only when it meets all of these conditions, such as { "field": "metadata.labels", "rule": "contains", "value": "vip" }. Fields: input, output, traces.origin, traces.error, metadata.user_id, metadata.thread_id, metadata.customer_id, metadata.labels, metadata.prompt_ids, metadata.value, spans.type, spans.model, topics.topics, events.event_type, annotations.hasAnnotation. Not read at level batch.';

export const MONITOR_UPDATE_END_RULE_DESCRIPTION =
  "When a conversation counts as ended; it replaces the saved rule as a whole. Left out keeps the saved one, null clears it. Leaving level conversation clears it.";

export const MONITOR_UPDATE_SCHEDULE_DESCRIPTION =
  "When a batch runs; it replaces the saved schedule as a whole. Left out keeps the saved one, null clears it. Leaving level batch clears it.";

export const MONITOR_QUERY_DESCRIPTION = [
  "One LangWatchQL statement choosing what to judge. It selects TraceId, plus one expression AS name for each {{name}} the evaluator reads. No LIMIT.",
  "The examples keep application traffic only, leaving simulations, experiments and other tests out; AND further conditions to them.",
  "Trace: SELECT TraceId, CapturedInput AS input, CapturedOutput AS output FROM traces WHERE Attributes['langwatch.origin'] IN ('', 'application').",
  "Conversation, which also selects ConversationId: SELECT TraceId, ConversationId, conversation(ConversationId) AS conversation FROM conversations WHERE Origin IN ('', 'application'). AND TraceCount >= 2 keeps the ones with two or more turns; a turn is one trace.",
  "Batch, bounded by its window: SELECT TraceId, CapturedInput AS input, CapturedOutput AS output FROM traces WHERE OccurredAt >= {dashboard_context_period_start:DateTime64(3)} AND OccurredAt < {dashboard_context_period_end:DateTime64(3)} AND Attributes['langwatch.origin'] IN ('', 'application').",
].join("\n");

export const MONITOR_DAILY_CAP_DESCRIPTION = "The most to spend judging in a UTC day, in USD.";

export const MONITOR_EVALUATOR_LABEL_DESCRIPTION =
  "Run the evaluator version this deploy label points at, e.g. production.";
