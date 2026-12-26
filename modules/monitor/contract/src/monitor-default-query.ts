/**
 * What a new online evaluation reads when its writer sends no query: the live application's
 * traffic at the level asked for. Shared by the editor and `GET /api/v1/monitors/defaults`.
 * @see modules/monitor/specs/online-evaluation-query-api.feature
 */
import { onlineEvaluationEstimateEngineSchema } from "@langwatch/evaluation-contract";
import { applicationTrafficConditionOf } from "@langwatch/evaluator-contract";
import type { Named } from "@langwatch/module";
import { z } from "zod";

import {
  monitorEndRuleSchema,
  monitorLevelInputSchema,
  monitorQueryLevelOf,
  monitorQueryLevelSchema,
  storedMonitorLevel,
  type MonitorEndRule,
  type MonitorLevelInput,
} from "./monitor-query.ts";

/** What one judged item is: a row of the `traces` view or of the `conversations` view. */
export type MonitorQueryItem = "trace" | "conversation";

/** One aliased selection: what the judge reads as `{{name}}`. */
export type MonitorQueryVariable = Readonly<{ name: string; expression: string }>;

/** The variables a new online evaluation gives its judge, by the item it judges. */
export const MONITOR_DEFAULT_VARIABLES: Readonly<
  Record<MonitorQueryItem, readonly MonitorQueryVariable[]>
> = {
  trace: [
    { name: "input", expression: "CapturedInput" },
    { name: "output", expression: "CapturedOutput" },
  ],
  conversation: [{ name: "conversation", expression: "conversation(ConversationId)" }],
};

/** A new conversation-level evaluation ends on the reserved attribute or after 30 quiet minutes. */
export const MONITOR_DEFAULT_QUIET_MINUTES = 30;
export const MONITOR_DEFAULT_END_RULE: MonitorEndRule = {
  onEndedAttribute: true,
  alsoEndsWhen: null,
  quietMinutes: MONITOR_DEFAULT_QUIET_MINUTES,
};

/**
 * The conditions the editor says in words, one of each kind an item offers, for whoever writes a
 * statement on a member's behalf. The editor's tests read every one back.
 */
export const MONITOR_CONDITION_EXAMPLES: Readonly<
  Record<MonitorQueryItem, readonly Readonly<{ asks: string; text: string }>[]>
> = {
  trace: [
    { asks: "a metadata key", text: "Attributes['metadata.plan'] = 'enterprise'" },
    { asks: "a model", text: "has(Models, 'openai/gpt-5')" },
    { asks: "the trace's name", text: "TraceName = 'checkout'" },
    { asks: "cost in USD", text: "TotalCost > 0.5" },
    { asks: "duration in milliseconds", text: "TotalDurationMs > 10000" },
    { asks: "words in the input", text: "positionCaseInsensitive(CapturedInput, 'refund') > 0" },
    { asks: "words in the output", text: "positionCaseInsensitive(CapturedOutput, 'sorry') > 0" },
    { asks: "a span", text: "TraceId IN (SELECT TraceId FROM spans WHERE SpanName = 'search')" },
    {
      asks: "a tool called",
      text: "TraceId IN (SELECT TraceId FROM spans WHERE SpanAttributes['langwatch.span.type'] = 'tool' AND SpanName = 'transfer_to_human')",
    },
    {
      asks: "another evaluation that failed, or Passed = 1 for one that passed",
      text: "TraceId IN (SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Passed = 0)",
    },
    {
      asks: "another evaluation's category",
      text: "TraceId IN (SELECT TraceId FROM evaluations WHERE EvaluatorId = 'monitor_1' AND Label = 'angry')",
    },
  ],
  conversation: [
    {
      asks: "a metadata key",
      text: "TraceId IN (SELECT TraceId FROM traces WHERE Attributes['metadata.plan'] = 'enterprise')",
    },
    { asks: "a model", text: "has(Models, 'openai/gpt-5')" },
    { asks: "how many traces it has", text: "TraceCount > 5" },
    { asks: "a user", text: "UserId = 'user_1'" },
    { asks: "a customer", text: "CustomerId = 'customer_1'" },
    { asks: "a label", text: "has(Labels, 'vip')" },
    { asks: "that it had an error", text: "HasError = 1" },
  ],
};

/** The two conditions that bound a batch statement by its window. */
export function monitorPeriodConditionsOf(item: MonitorQueryItem): readonly string[] {
  // A trace is in a window by its own time, a conversation by its last trace's.
  const column = item === "conversation" ? "LastTraceAt" : "OccurredAt";
  return [
    `${column} >= {dashboard_context_period_start:DateTime64(3)}`,
    `${column} < {dashboard_context_period_end:DateTime64(3)}`,
  ];
}

/** The statement of these parts: the ids first, then each variable, and one condition a line. */
export function printMonitorQuery(input: {
  item: MonitorQueryItem;
  variables: readonly MonitorQueryVariable[];
  conditions: readonly string[];
  isBatch?: boolean;
}): string {
  const isConversation = input.item === "conversation";
  const selections = [
    "TraceId",
    ...(isConversation ? ["ConversationId"] : []),
    ...input.variables.map((variable) => `${variable.expression} AS ${variable.name}`),
  ];
  const conditions = [
    ...(input.isBatch ? monitorPeriodConditionsOf(input.item) : []),
    ...input.conditions,
  ];
  return [
    `SELECT ${selections.join(",\n  ")}`,
    `FROM ${isConversation ? "conversations" : "traces"}`,
    ...conditions.map((text, index) => `${index === 0 ? "WHERE" : "  AND"} ${text}`),
  ].join("\n");
}

const monitorEvaluatorReadsSchemaDefinition = z
  .object({
    checkType: z.string().describe("The checkType an online evaluation running it is saved with."),
    variables: z
      .array(z.string())
      .describe("The names it reads, which the query must select as AS name."),
    needsAll: z
      .boolean()
      .describe("Whether it needs every name; false when one of them is enough."),
    missingVariables: z
      .array(z.string())
      .describe("The names it reads that the default query above does not select."),
    engine: onlineEvaluationEstimateEngineSchema.describe(
      "The engine to send to POST /api/v1/monitors/estimate to price it.",
    ),
  })
  .strict();
export interface MonitorEvaluatorReadsSchema extends Named<
  typeof monitorEvaluatorReadsSchemaDefinition
> {}
export const monitorEvaluatorReadsSchema: MonitorEvaluatorReadsSchema =
  monitorEvaluatorReadsSchemaDefinition;
/** The names an evaluator reads from the query of the online evaluation running it. */
export type MonitorEvaluatorReads = z.infer<typeof monitorEvaluatorReadsSchema>;

const monitorQueryDefaultsSchemaDefinition = z
  .object({
    level: monitorQueryLevelSchema,
    isAvailable: z
      .boolean()
      .describe("Whether online evaluations on this project can carry a query yet."),
    query: z
      .string()
      .describe(
        "The LangWatchQL statement a new online evaluation starts with: application traffic only.",
      ),
    variables: z
      .array(z.string())
      .describe("The names the query selects, which a judge's prompt reads as {{name}}."),
    endRule: monitorEndRuleSchema
      .nullable()
      .describe("When a conversation counts as ended, at level conversation; null at the others."),
    evaluator: monitorEvaluatorReadsSchema
      .nullable()
      .describe("What the evaluator asked about reads from a query; null when none was asked."),
  })
  .strict();
export interface MonitorQueryDefaultsSchema extends Named<
  typeof monitorQueryDefaultsSchemaDefinition
> {}
export const monitorQueryDefaultsSchema: MonitorQueryDefaultsSchema =
  monitorQueryDefaultsSchemaDefinition;
export type MonitorQueryDefaults = z.infer<typeof monitorQueryDefaultsSchema>;

const monitorRestDefaultsQuerySchemaDefinition = z.object({
  level: monitorLevelInputSchema
    .default("trace")
    .describe("trace, conversation (or thread, its older name), or batch."),
  evaluatorId: z
    .string()
    .min(1)
    .optional()
    .describe("An evaluator to answer for: its checkType and the names it reads from the query."),
});
export interface MonitorRestDefaultsQuerySchema extends Named<
  typeof monitorRestDefaultsQuerySchemaDefinition
> {}
export const monitorRestDefaultsQuerySchema: MonitorRestDefaultsQuerySchema =
  monitorRestDefaultsQuerySchemaDefinition;

/** The names an evaluator reads that a query selecting `selected` does not give it. */
export function missingMonitorVariablesOf(input: {
  reads: Pick<MonitorEvaluatorReads, "variables" | "needsAll">;
  selected: readonly string[];
}): string[] {
  const missing = input.reads.variables.filter((name) => !input.selected.includes(name));
  const isEnough = !input.reads.needsAll && missing.length < input.reads.variables.length;
  return isEnough ? [] : missing;
}

/** The query and end rule a new online evaluation starts with; a batch reads traces. */
export function monitorQueryDefaultsOf(
  input: MonitorLevelInput,
): Omit<MonitorQueryDefaults, "isAvailable" | "evaluator"> {
  const level = monitorQueryLevelOf(storedMonitorLevel(input));
  const item: MonitorQueryItem = level === "conversation" ? "conversation" : "trace";
  const variables = MONITOR_DEFAULT_VARIABLES[item];
  return {
    level,
    query: printMonitorQuery({
      item,
      variables,
      conditions: [applicationTrafficConditionOf(item)],
      isBatch: level === "batch",
    }),
    variables: variables.map((variable) => variable.name),
    endRule: level === "conversation" ? MONITOR_DEFAULT_END_RULE : null,
  };
}
