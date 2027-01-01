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

const MONITOR_TEST_MAX_ROWS = 50;

/** What a preview or a test runs on: a saved online evaluation, changes to it, or a new one. */
export const monitorPreviewFields = {
  monitorId: z
    .string()
    .optional()
    .describe(
      "A saved online evaluation, from platform_list_monitors. The other fields change what is run; nothing is saved.",
    ),
  query: z
    .string()
    .optional()
    .describe(
      "The LangWatchQL query, as platform_check_monitor_query takes it. Needed without monitorId.",
    ),
  level: monitorLevelSchema.optional(),
  schedule: monitorScheduleInputSchema.optional(),
  preconditions: monitorPreconditionsInputSchema
    .optional()
    .describe(
      `${MONITOR_PRECONDITIONS_DESCRIPTION} With monitorId, they replace the saved ones for this run.`,
    ),
  days: z.number().int().min(1).max(90).optional().describe("The last days to read (default: 7)"),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MONITOR_TEST_MAX_ROWS)
    .optional()
    .describe("How many of the newest to read (default: 5)"),
};

const judgeFields = {
  evaluatorLabel: z.string().optional().describe("The evaluator's deploy label to run"),
  evaluatorVersion: z.number().int().positive().optional().describe("The version to run"),
  evaluator: z
    .object({
      evaluatorType: z.string().describe("A built-in evaluator, e.g. langevals/llm_boolean"),
      settings: z.record(z.string(), z.unknown()).optional().describe("E.g. model and prompt"),
    })
    .optional()
    .describe("An evaluator that is not saved, in place of evaluatorId"),
};

/** The fields of a run that judges, on top of a preview's. */
export const monitorTestFields = {
  ...monitorPreviewFields,
  limit: monitorPreviewFields.limit.describe(
    "How many to judge: the newest traces (default: 5), or with datasetId the first rows (default: 20). traceIds are all judged, and a topic test groups up to 100 texts, whatever limit says",
  ),
  evaluatorId: z
    .string()
    .optional()
    .describe("A saved evaluator, in place of the online evaluation's own"),
  ...judgeFields,
  limitUsd: z
    .number()
    .positive()
    .max(1000)
    .optional()
    .describe(
      "The spending limit of this call, in USD. Needed when the evaluator can cost money. Ask the user for the amount. A call can cost more than its estimate, so the total can end above it. It cannot stop calls that answer no cost, such as a workflow's, custom code's, the organization's own decision model's or a model's with no known price: there only the number of rows caps the run.",
    ),
  traceIds: z
    .array(z.string())
    .min(1)
    .max(MONITOR_TEST_MAX_ROWS)
    .optional()
    .describe("Judge these traces of the preview, in place of the newest matches"),
  conversationIds: z
    .array(z.string())
    .min(1)
    .max(MONITOR_TEST_MAX_ROWS)
    .optional()
    .describe("At level conversation, the conversations of traceIds"),
  datasetId: z
    .string()
    .optional()
    .describe("Judge this dataset's rows in place of traces: its id or slug"),
  columns: z
    .record(z.string(), z.string())
    .optional()
    .describe(
      'With datasetId, the column each variable of the evaluator reads, e.g. {"input":"question"}',
    ),
  expectedColumn: z
    .string()
    .optional()
    .describe("With datasetId, the column with the expected answer"),
};

/** An evaluator on rows the agent sends. */
export const evaluatorTestFields = {
  evaluatorId: z
    .string()
    .optional()
    .describe("A saved evaluator, from platform_list_evaluators. Or send evaluator"),
  ...judgeFields,
  rows: z
    .array(
      z.object({
        id: z.string().optional().describe("Names the row in the answer (default: its place)"),
        variables: z
          .record(z.string(), z.unknown())
          .describe('What the evaluator reads, by name, e.g. {"input":"...","output":"..."}'),
        expected: z
          .string()
          .optional()
          .describe("The answer you expect: true, false, a label or a score"),
      }),
    )
    .min(1)
    .max(MONITOR_TEST_MAX_ROWS)
    .describe("The rows to judge, 1 to 50"),
  limitUsd: z
    .number()
    .positive()
    .max(1000)
    .optional()
    .describe(
      "The spending limit of this call, in USD. Needed when the evaluator can cost money. Ask the user for the amount. A call can cost more than its estimate, so the total can end above it. It cannot stop calls that answer no cost, such as a workflow's, custom code's, the organization's own decision model's or a model's with no known price: there only the number of rows caps the run.",
    ),
};

/** Said on each paid tool: a retry is judged and paid again. */
export const MONITOR_PAID_RUN_DESCRIPTION =
  "The judge calls are paid. If the call times out or the connection drops, do not call it again on your own: it may have run, and a second call is a new paid run. Tell the user and ask first.";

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
