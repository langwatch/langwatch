/**
 * The query on an online evaluation: one LangWatchQL statement, the level it runs at, when a
 * conversation ends, when a batch runs, the daily spend cap and the match plan derived from them.
 * Behind release_online_evaluations_editor. ADR-235.
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

/** The levels an online evaluation runs at; `conversation` was stored and sent as `thread`. */
export const MONITOR_QUERY_LEVELS = ["trace", "conversation", "batch"] as const;
export const monitorQueryLevelSchema = z.enum(MONITOR_QUERY_LEVELS);
export type MonitorQueryLevel = z.infer<typeof monitorQueryLevelSchema>;

/** What a writer may send: the query levels, plus the legacy `thread` read as `conversation`. */
export const monitorLevelInputSchema = z.enum(["trace", "thread", "conversation", "batch"]);
export type MonitorLevelInput = z.infer<typeof monitorLevelInputSchema>;

/** The statement as stored: no LIMIT and no time bounds, which the runtime adds per run. */
export const monitorQueryStatementSchema = z
  .string()
  .trim()
  .min(1, "Write a query.")
  .max(20_000, "A query can be at most 20,000 characters. Shorten it and save again.");

/**
 * When a conversation ends: the reserved span attribute `langwatch.conversation.ended`, a
 * condition on an arriving trace, or minutes with no new trace. At least one is required.
 */
const monitorEndRuleSchemaDefinition = z
  .object({
    onEndedAttribute: z.boolean(),
    /** One LangWatchQL condition over `traces`, such as `Attributes['metadata.status'] = 'x'`. */
    alsoEndsWhen: z.string().trim().min(1).max(4_000).nullable(),
    quietMinutes: z.number().int().min(1).max(10_080).nullable(),
  })
  .strict();
export interface MonitorEndRuleSchema extends Named<typeof monitorEndRuleSchemaDefinition> {}
export const monitorEndRuleSchema: MonitorEndRuleSchema = monitorEndRuleSchemaDefinition;
export type MonitorEndRule = z.infer<typeof monitorEndRuleSchema>;

/** The range of each cron field, in order: minute, hour, day of month, month, day of week. */
const CRON_FIELDS: readonly Readonly<{ min: number; max: number; names?: readonly string[] }>[] = [
  { min: 0, max: 59 },
  { min: 0, max: 23 },
  { min: 1, max: 31 },
  {
    min: 1,
    max: 12,
    names: ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"],
  },
  { min: 0, max: 7, names: ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] },
];

function cronValue(text: string, field: (typeof CRON_FIELDS)[number]): number {
  const named = field.names?.indexOf(text.toLowerCase()) ?? -1;
  if (named >= 0) return named + field.min;
  return /^\d+$/.test(text) ? Number(text) : Number.NaN;
}

/** One list item of a field: `*`, `n`, `a-b`, each optionally `/step`. */
function isCronPart(part: string, field: (typeof CRON_FIELDS)[number]): boolean {
  const [range = "", step, extra] = part.split("/");
  if (extra !== undefined) return false;
  if (step !== undefined && !(/^\d+$/.test(step) && Number(step) > 0)) return false;
  if (range === "*") return true;
  const [from = "", to, more] = range.split("-");
  if (more !== undefined) return false;
  const bounds = [from, ...(to === undefined ? [] : [to])].map((text) => cronValue(text, field));
  const inRange = bounds.every((value) => value >= field.min && value <= field.max);
  return inRange && (bounds.length === 1 || (bounds[0] ?? 0) <= (bounds[1] ?? 0));
}

/** Whether a string is five cron fields, each in its own range. */
export function isFiveFieldCron(cron: string): boolean {
  const fields = cron.split(/\s+/);
  return (
    fields.length === CRON_FIELDS.length &&
    fields.every((text, index) => {
      const field = CRON_FIELDS[index];
      return field !== undefined && text.split(",").every((part) => isCronPart(part, field));
    })
  );
}

/** Every value the field at `index` of a valid five-field cron names. */
function cronValuesAt({ fields, index }: { fields: string[]; index: number }): number[] {
  const field = CRON_FIELDS[index];
  if (!field) return [];
  const values = (fields[index] ?? "*").split(",").flatMap((part) => {
    const [range = "*", step] = part.split("/");
    const [first = "", last] = range.split("-");
    const from = range === "*" ? field.min : cronValue(first, field);
    const isOpen = range === "*" || (last === undefined && step !== undefined);
    const to = isOpen ? field.max : cronValue(last ?? first, field);
    const every = Number(step ?? 1);
    return Array.from(
      { length: Math.floor((to - from) / every) + 1 },
      (_, at) => from + at * every,
    );
  });
  return [...new Set(values)];
}

/** The days of each month in a mean year. */
const MONTH_DAYS = [31, 28.2425, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/**
 * How many times a valid five-field cron fires in a mean year, so two schedules compare the same
 * whatever day they are read on. A day of month and a weekday together name either, as cron does.
 */
export function cronRunsPerYear(cron: string): number {
  const fields = cron.trim().split(/\s+/);
  const valuesAt = (index: number) => cronValuesAt({ fields, index });
  const weekdayShare = new Set(valuesAt(4).map((day) => day % 7)).size / 7;
  const daysInMonth = (month: number): number => {
    const length = MONTH_DAYS[month - 1] ?? 0;
    if (fields[2] === "*") return length * weekdayShare;
    const parts = valuesAt(2).map((day) => Math.min(1, Math.max(0, length - day + 1)));
    const named = parts.reduce((sum, part) => sum + part, 0);
    return fields[4] === "*" ? named : named + (length - named) * weekdayShare;
  };
  const days = valuesAt(3).reduce((sum, month) => sum + daysInMonth(month), 0);
  return days * valuesAt(1).length * valuesAt(0).length;
}

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

/**
 * When a batch runs: a five-field cron in a time zone. Each window runs from the previous slot to
 * the slot that just passed; `windowDays`, when sent, sets its length back from the slot. ADR-261.
 */
const monitorScheduleSchemaDefinition = z
  .object({
    cron: z.string().trim().refine(isFiveFieldCron, "Write a five-field cron, such as 0 9 * * 1."),
    timezone: z.string().refine(isTimeZone, "Name an IANA time zone, such as Europe/Amsterdam."),
    windowDays: z.number().int().min(1).max(90).optional(),
  })
  .strict();
export interface MonitorScheduleSchema extends Named<typeof monitorScheduleSchemaDefinition> {}
export const monitorScheduleSchema: MonitorScheduleSchema = monitorScheduleSchemaDefinition;
export type MonitorSchedule = z.infer<typeof monitorScheduleSchema>;

/** An enabled batch-level evaluation the batch clock reads, across projects. ADR-261. */
export type MonitorBatchSchedule = Readonly<{
  id: string;
  projectId: string;
  schedule: MonitorSchedule;
  /** Where its first window starts, when set at creation (ADR-266). */
  batchStartsAtMs?: number | null;
}>;

/** Where a monitor is, for a clock that walks every project's. */
export type MonitorPlace = Readonly<{ id: string; projectId: string }>;

/** The periods the editor offers, each one cron; a window is one period long. ADR-261. */
export const MONITOR_BATCH_PERIODS = {
  hourly: "0 * * * *",
  daily: "0 0 * * *",
  weekly: "0 0 * * 1",
} as const;
export type MonitorBatchPeriod = keyof typeof MONITOR_BATCH_PERIODS;

/** The period a stored cron is, when it is one the editor offers; "custom" for any other cron. */
export function monitorBatchPeriodOf(cron: string): MonitorBatchPeriod | "custom" {
  const normalised = cron.trim().split(/\s+/).join(" ");
  const entry = Object.entries(MONITOR_BATCH_PERIODS).find(([, value]) => value === normalised);
  return entry ? (entry[0] as MonitorBatchPeriod) : "custom";
}

/** The most an online evaluation may spend in a UTC day; null spends without a cap. */
export const monitorDailyCapUsdSchema = z
  .number()
  .positive("A daily cap is more than 0 USD. Clear it, or send null, for no cap.")
  .max(100_000, "A daily cap is at most 100,000 USD.");

/** What a condition needs read to be decided. */
export const MONITOR_MATCH_READS = [
  "trace",
  "trace_content",
  "spans",
  "span_content",
  "evaluations",
] as const;
export const monitorMatchReadSchema = z.enum(MONITOR_MATCH_READS);
export type MonitorMatchRead = z.infer<typeof monitorMatchReadSchema>;

/** The filter vocabulary: each condition a plain-words editor writes; `custom` for the rest. */
export const MONITOR_CONDITION_KINDS = [
  "attribute",
  "trace_field",
  "model",
  "text_contains",
  "span",
  "evaluation",
  "period",
  "custom",
] as const;
export const monitorConditionKindSchema = z.enum(MONITOR_CONDITION_KINDS);
export type MonitorConditionKind = z.infer<typeof monitorConditionKindSchema>;

/**
 * Where a condition is decided: on the arriving trace (its own spans and results, bounded by
 * tenant and trace id), in a one-minute batch of settled trace ids, over the ended
 * conversation, or over a scheduled window.
 */
export const monitorConditionRunsOnSchema = z.enum([
  "arriving_trace",
  "trace_microbatch",
  "conversation",
  "window",
]);
export type MonitorConditionRunsOn = z.infer<typeof monitorConditionRunsOnSchema>;

const monitorMatchConditionSchemaDefinition = z
  .object({
    text: z.string(),
    kind: monitorConditionKindSchema,
    reads: z.array(monitorMatchReadSchema),
    runsOn: monitorConditionRunsOnSchema,
    /** The monitor whose result an `evaluation` condition reads. */
    dependsOn: z.string().nullable(),
    /**
     * The condition in the trace filter language, checked on the arriving trace (ADR-239): empty
     * when it always holds there, null when that language cannot say it exactly. Absent on a
     * plan a release before ADR-239 derived.
     */
    filter: z.string().nullable().optional(),
  })
  .strict();
export interface MonitorMatchConditionSchema extends Named<
  typeof monitorMatchConditionSchemaDefinition
> {}
export const monitorMatchConditionSchema: MonitorMatchConditionSchema =
  monitorMatchConditionSchemaDefinition;
export type MonitorMatchCondition = z.infer<typeof monitorMatchConditionSchema>;

/**
 * Where a trace-level variable is read from on the arriving trace, without ClickHouse (ADR-239):
 * the captured input or output, the trace or conversation id, or the LLM-readable digest.
 */
export const MONITOR_VARIABLE_SOURCES = [
  "trace_input",
  "trace_output",
  "trace_id",
  "conversation_id",
  "trace_digest",
] as const;
export const monitorVariableSourceSchema = z.enum(MONITOR_VARIABLE_SOURCES);
export type MonitorVariableSource = z.infer<typeof monitorVariableSourceSchema>;

/** The plan version this release derives; version 1 plans carry no filters and no sources. */
export const MONITOR_MATCH_PLAN_VERSION = 2;

/** Derived on every write from the query, the level and the end rule; never written by a caller. */
const monitorMatchPlanSchemaDefinition = z
  .object({
    /** One literal list, so the OpenAPI document reads `enum: [1, 2]`. */
    version: z.literal([1, MONITOR_MATCH_PLAN_VERSION]),
    mode: z.enum(["streaming", "microbatch", "conversation_end", "scheduled"]),
    conditions: z.array(monitorMatchConditionSchema),
    end: z
      .object({
        onEndedAttribute: z.boolean(),
        quietMinutes: z.number().int().nullable(),
        conditions: z.array(monitorMatchConditionSchema),
      })
      .strict()
      .nullable(),
    reads: z.array(monitorMatchReadSchema),
    dependsOn: z.array(z.string()),
    /**
     * The evaluations a trace-level query waits for, so it runs when their result lands rather
     * than when the trace settles (ADR-254). Absent on a plan a release before ADR-254 derived.
     */
    runsAfter: z.array(z.string()).optional(),
    variables: z.array(
      z
        .object({
          name: z.string(),
          appFunction: z.string().nullable(),
          text: z.string(),
          /** Null when only a ClickHouse pass can compute it; absent on a version 1 plan. */
          source: monitorVariableSourceSchema.nullable().optional(),
        })
        .strict(),
    ),
  })
  .strict();
export interface MonitorMatchPlanSchema extends Named<typeof monitorMatchPlanSchemaDefinition> {}
export const monitorMatchPlanSchema: MonitorMatchPlanSchema = monitorMatchPlanSchemaDefinition;
export type MonitorMatchPlan = z.infer<typeof monitorMatchPlanSchema>;

/** The query fields a writer sends; every one left out keeps what the monitor has. */
const monitorQueryWriteSchemaDefinition = z
  .object({
    query: monitorQueryStatementSchema.nullable().optional(),
    endRule: monitorEndRuleSchema.nullable().optional(),
    schedule: monitorScheduleSchema.nullable().optional(),
    dailyCapUsd: monitorDailyCapUsdSchema.nullable().optional(),
  })
  .strict();
export interface MonitorQueryWriteSchema extends Named<typeof monitorQueryWriteSchemaDefinition> {}
export const monitorQueryWriteSchema: MonitorQueryWriteSchema = monitorQueryWriteSchemaDefinition;
export type MonitorQueryWrite = z.infer<typeof monitorQueryWriteSchema>;

/** Asking what a draft query means, before it is saved. */
const monitorDescribeQueryInputSchemaDefinition = z
  .object({
    projectId: z.string().min(1),
    level: monitorLevelInputSchema,
    query: monitorQueryStatementSchema,
    endRule: monitorEndRuleSchema.nullable().optional(),
    schedule: monitorScheduleSchema.nullable().optional(),
  })
  .strict();
export interface MonitorDescribeQueryInputSchema extends Named<
  typeof monitorDescribeQueryInputSchemaDefinition
> {}
export const monitorDescribeQueryInputSchema: MonitorDescribeQueryInputSchema =
  monitorDescribeQueryInputSchemaDefinition;
export type MonitorDescribeQueryInput = z.infer<typeof monitorDescribeQueryInputSchema>;

/** One reason a query cannot be saved, on the field that carries it. */
const monitorQueryIssueSchemaDefinition = z
  .object({
    field: z.enum(["query", "level", "endRule", "schedule", "dailyCapUsd"]),
    code: z.string(),
    message: z.string(),
    at: z.object({ line: z.number(), column: z.number() }).strict().optional(),
  })
  .strict();
export interface MonitorQueryIssueSchema extends Named<typeof monitorQueryIssueSchemaDefinition> {}
export const monitorQueryIssueSchema: MonitorQueryIssueSchema = monitorQueryIssueSchemaDefinition;
export type MonitorQueryIssue = z.infer<typeof monitorQueryIssueSchema>;

/** The longest change "Edit with Langy" reads. */
export const MONITOR_QUERY_REQUEST_MAX = 2_000;

/** A name the project's traces carry, which a rewrite spells as the project does. */
const monitorProjectNameSchema = z.string().min(1).max(300);

/** Asking Langy to change a draft query, in plain words; nothing is saved. */
const monitorRewriteQueryInputSchemaDefinition = z
  .object({
    projectId: z.string().min(1),
    level: monitorLevelInputSchema,
    query: monitorQueryStatementSchema,
    schedule: monitorScheduleSchema.nullable().optional(),
    request: z.string().trim().min(1).max(MONITOR_QUERY_REQUEST_MAX),
    spanNames: z.array(monitorProjectNameSchema).max(200).optional(),
    metadataKeys: z.array(monitorProjectNameSchema).max(200).optional(),
  })
  .strict();
export interface MonitorRewriteQueryInputSchema extends Named<
  typeof monitorRewriteQueryInputSchemaDefinition
> {}
export const monitorRewriteQueryInputSchema: MonitorRewriteQueryInputSchema =
  monitorRewriteQueryInputSchemaDefinition;
export type MonitorRewriteQueryInput = z.infer<typeof monitorRewriteQueryInputSchema>;

/** The new query, checked as describe checks one; or why the draft stays as it was. */
const monitorQueryRewriteSchemaDefinition = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("rewritten"), query: z.string().min(1) }).strict(),
  z
    .object({ outcome: z.literal("unchanged"), reason: z.enum(["already_asked", "not_possible"]) })
    .strict(),
  z
    .object({ outcome: z.literal("refused"), issues: z.array(monitorQueryIssueSchema).min(1) })
    .strict(),
]);
export interface MonitorQueryRewriteSchema extends Named<
  typeof monitorQueryRewriteSchemaDefinition
> {}
export const monitorQueryRewriteSchema: MonitorQueryRewriteSchema =
  monitorQueryRewriteSchemaDefinition;
export type MonitorQueryRewrite = z.infer<typeof monitorQueryRewriteSchema>;

/** A draft's plan, or why it has none. */
const monitorQueryDescriptionSchemaDefinition = z.discriminatedUnion("valid", [
  z
    .object({
      valid: z.literal(true),
      matchPlan: monitorMatchPlanSchema,
      /** What a deterministic check (ADR-247) would refuse on top, such as no TraceId output. */
      deterministicIssues: z.array(monitorQueryIssueSchema).optional(),
    })
    .strict(),
  z.object({ valid: z.literal(false), issues: z.array(monitorQueryIssueSchema).min(1) }).strict(),
]);
export interface MonitorQueryDescriptionSchema extends Named<
  typeof monitorQueryDescriptionSchemaDefinition
> {}
export const monitorQueryDescriptionSchema: MonitorQueryDescriptionSchema =
  monitorQueryDescriptionSchemaDefinition;
export type MonitorQueryDescription = z.infer<typeof monitorQueryDescriptionSchema>;

/** How a level is stored: `conversation` stays `thread`, which the previous release reads. */
export function storedMonitorLevel(level: MonitorLevelInput): "trace" | "thread" | "batch" {
  return level === "conversation" ? "thread" : level;
}

/** The level as the query fields name it; an unknown stored value reads as `trace`. */
export function monitorQueryLevelOf(stored: string): MonitorQueryLevel {
  if (stored === "thread" || stored === "conversation") return "conversation";
  return stored === "batch" ? "batch" : "trace";
}

/** Whether a stored monitor runs a conversation-level query, so it judges conversation ends. */
export function monitorRunsConversationQuery(input: {
  level: string;
  query?: string | null;
}): boolean {
  return monitorQueryLevelOf(input.level) === "conversation" && !!input.query;
}

/**
 * Whether a conversation-level query checks its end on each arriving trace: on the reserved
 * attribute or an "Also ends when" condition, rather than only after quiet minutes. ADR-260.
 */
export function monitorEndsOnArrival(input: {
  level: string;
  query?: string | null;
  endRule?: unknown;
}): boolean {
  if (!monitorRunsConversationQuery(input)) return false;
  const parsed = monitorEndRuleSchema.safeParse(input.endRule);
  return parsed.success && (parsed.data.onEndedAttribute || parsed.data.alsoEndsWhen !== null);
}

/** A stored JSON query setting a later release may have written in a shape this one cannot read. */
export type MonitorStoredQuerySetting = "endRule" | "schedule";
