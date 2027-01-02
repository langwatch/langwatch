import type { Named } from "@langwatch/module";
import { z } from "zod";

const performanceMonitorSchemaDefinition = z.object({
  id: z.string(),
  isGuardrail: z.boolean(),
  /** A conversation-level monitor counts each conversation once, by its latest run. */
  latestPerConversation: z.boolean().optional(),
});
export interface PerformanceMonitorSchema extends Named<
  typeof performanceMonitorSchemaDefinition
> {}
export const performanceMonitorSchema: PerformanceMonitorSchema =
  performanceMonitorSchemaDefinition;
export type PerformanceMonitor = z.infer<typeof performanceMonitorSchema>;

const monitorPerformanceQuerySchemaDefinition = z.object({
  tenantId: z.string(),
  monitors: z.array(performanceMonitorSchema),
  previousStartMs: z.number().int(),
  currentStartMs: z.number().int(),
  endMs: z.number().int(),
  timeZone: z.string(),
});
export interface MonitorPerformanceQuerySchema extends Named<
  typeof monitorPerformanceQuerySchemaDefinition
> {}
export const monitorPerformanceQuerySchema: MonitorPerformanceQuerySchema =
  monitorPerformanceQuerySchemaDefinition;
export type MonitorPerformanceQuery = z.infer<typeof monitorPerformanceQuerySchema>;

/** One label a category evaluator produced, and its part of the period. */
const labelShareSchemaDefinition = z.object({
  label: z.string(),
  count: z.number().int(),
  /** Fraction of the period's labelled results, 0 to 1. */
  share: z.number(),
  /** True for the entry grouping every label past the ones shown. */
  grouped: z.boolean(),
});
export interface LabelShareSchema extends Named<typeof labelShareSchemaDefinition> {}
export const labelShareSchema: LabelShareSchema = labelShareSchemaDefinition;
export type LabelShare = z.infer<typeof labelShareSchema>;

const averagedPerformanceSchemaDefinition = z.object({
  monitorId: z.string(),
  metric: z.enum(["score", "pass_rate"]),
  points: z.array(z.number()),
  current: z.number().nullable(),
  previous: z.number().nullable(),
});

/**
 * A classifier writes only labels, so its period reads as a distribution.
 * `current` and `previous` are the leading label's share; `points` stays empty.
 */
const labelPerformanceSchemaDefinition = z.object({
  monitorId: z.string(),
  metric: z.literal("label"),
  labels: z.array(labelShareSchema),
  points: z.array(z.number()),
  current: z.number().nullable(),
  previous: z.number().nullable(),
});

const onlineEvaluationPerformanceSchemaDefinition = z.discriminatedUnion("metric", [
  averagedPerformanceSchemaDefinition,
  labelPerformanceSchemaDefinition,
]);
export interface OnlineEvaluationPerformanceSchema extends Named<
  typeof onlineEvaluationPerformanceSchemaDefinition
> {}
export const onlineEvaluationPerformanceSchema: OnlineEvaluationPerformanceSchema =
  onlineEvaluationPerformanceSchemaDefinition;
export type OnlineEvaluationPerformance = z.infer<typeof onlineEvaluationPerformanceSchema>;

/** The seven-day trend of a project's monitors, in the reader's own time zone. */
const monitorPerformanceForProjectInputSchemaDefinition = z.object({
  projectId: z.string(),
  timeZone: z.string().min(1).max(100).optional(),
});
export interface MonitorPerformanceForProjectInputSchema extends Named<
  typeof monitorPerformanceForProjectInputSchemaDefinition
> {}
export const monitorPerformanceForProjectInputSchema: MonitorPerformanceForProjectInputSchema =
  monitorPerformanceForProjectInputSchemaDefinition;
export type MonitorPerformanceForProjectInput = z.infer<
  typeof monitorPerformanceForProjectInputSchema
>;

/**
 * What the online evaluations list (S1) and an evaluation's Results tab (S4) read: runs, the
 * result and cost over a window, from the evaluation runs an online evaluation recorded.
 * @see dev/docs/adr/245-online-evaluation-results.md
 */
const DAY_MS = 24 * 60 * 60 * 1000;

/** The longest window the Results tab reads at once. */
export const ONLINE_EVALUATION_RESULTS_MAX_WINDOW_DAYS = 400;

/** Epoch milliseconds, published as a 64-bit integer: a generated client's int may hold 32. */
const epochMillisecondsSchema = z.number().int().meta({ format: "int64" });

const timeZoneSchema = z.string().min(1).max(100);

/** What an answer leaves out for this reader; each is absent when nothing is hidden. */
const hiddenFieldsSchema = z.object({
  /** Details, error text and reasons are left out: the reader may not see captured content. */
  contentHidden: z.literal(true).optional(),
  /** Every cost reads null: the reader lacks `cost:view`. */
  costHidden: z.literal(true).optional(),
});

/** Which result the list and the chart lead with; null before the evaluation judged anything. */
const resultMetricSchema = z.enum(["pass_rate", "score", "label"]).nullable();

/** A window's runs and their result. Rates and means are null where nothing was counted. */
const resultTotalsSchema = z.object({
  /** Runs that judged and answered. */
  runs: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  passed: z.number().int().nonnegative(),
  /** Runs that answered pass or fail. */
  passCount: z.number().int().nonnegative(),
  /** Runs labelled Matched, counted before labels are grouped: a deterministic match (ADR-247). */
  matched: z.number().int().nonnegative(),
  passRate: z.number().min(0).max(1).nullable(),
  scoreCount: z.number().int().nonnegative(),
  meanScore: z.number().nullable(),
  /** Most common first; the tail past the ones shown grouped as one entry. */
  labels: z.array(labelShareSchema),
  /** Null when no run in the window recorded a cost, or the caller lacks `cost:view`. */
  costUsd: z.number().nonnegative().nullable(),
});

const resultPointSchema = z.object({
  ...resultTotalsSchema.shape,
  /** The bucket's start, epoch milliseconds, in the window's time zone. */
  start: epochMillisecondsSchema,
});

const onlineEvaluationSummarySchema = z.object({
  monitorId: z.string(),
  metric: resultMetricSchema,
  /** The whole window. */
  totals: resultTotalsSchema,
  /** One point per day of the window, oldest first; a day without runs counts zero. */
  days: z.array(resultPointSchema),
  runsPerDay: z.number().nonnegative(),
  /** Null when no run recorded a cost, or the caller lacks `cost:view`. */
  costPerDayUsd: z.number().nonnegative().nullable(),
  /**
   * The share of its LLM judge's input tokens the prompt cache served (ADR-249); null when no
   * run recorded judge tokens.
   */
  promptCacheShare: z.number().min(0).max(1).nullable(),
  /** When it runs again after a daily cap or budget stop; null while not stopped (ADR-275). */
  cappedUntil: epochMillisecondsSchema.nullable(),
  /**
   * Whether only a raise ends the stop, as its budget never resets by itself. Left out while not
   * stopped, when the budget could not be read, or by a previous release.
   */
  stopWaitsForRaise: z.boolean().optional(),
  /** When it last judged a trace of the window, epoch ms; null if never. Older servers omit it. */
  lastRunAt: epochMillisecondsSchema.nullable().optional(),
  /**
   * While it judged nothing: the project's traces that arrived too late to be judged. Left out
   * when it does not judge arriving traces, or by a previous release.
   */
  lateTraces: z.number().int().nonnegative().optional(),
  /** The stored text of its most common skip when it skipped everything it ran; else null. */
  topSkipReason: z.string().nullable().optional(),
  /** The code that skip was stored with; null for a row older than the code. */
  topSkipCode: z.string().nullable().optional(),
});

const resultWindowSchema = z.object({
  start: epochMillisecondsSchema,
  end: epochMillisecondsSchema,
  timeZone: timeZoneSchema,
});

const onlineEvaluationSummariesInputSchemaDefinition = z.object({
  projectId: z.string(),
  timeZone: timeZoneSchema.optional(),
});
export interface OnlineEvaluationSummariesInputSchema extends Named<
  typeof onlineEvaluationSummariesInputSchemaDefinition
> {}
export const onlineEvaluationSummariesInputSchema: OnlineEvaluationSummariesInputSchema =
  onlineEvaluationSummariesInputSchemaDefinition;
export type OnlineEvaluationSummariesInput = z.infer<typeof onlineEvaluationSummariesInputSchema>;

/** The list's last seven days: the evaluations in the project's monitor order. */
const onlineEvaluationSummariesSchemaDefinition = z.object({
  window: resultWindowSchema,
  evaluations: z.array(onlineEvaluationSummarySchema),
  ...hiddenFieldsSchema.shape,
});
export interface OnlineEvaluationSummariesSchema extends Named<
  typeof onlineEvaluationSummariesSchemaDefinition
> {}
export const onlineEvaluationSummariesSchema: OnlineEvaluationSummariesSchema =
  onlineEvaluationSummariesSchemaDefinition;
export type OnlineEvaluationSummaries = z.infer<typeof onlineEvaluationSummariesSchema>;

/** One online evaluation over any window up to 400 days, `start` inclusive, `end` exclusive. */
const onlineEvaluationResultsInputSchemaDefinition = z
  .object({
    projectId: z.string(),
    monitorId: z.string().min(1),
    start: z.number().int().nonnegative(),
    end: z.number().int().nonnegative(),
    timeZone: timeZoneSchema.optional(),
  })
  .superRefine((input, ctx) => {
    if (input.end <= input.start) {
      ctx.addIssue({ code: "custom", path: ["end"], message: "The window ends before it starts." });
      return;
    }
    if (input.end - input.start > ONLINE_EVALUATION_RESULTS_MAX_WINDOW_DAYS * DAY_MS) {
      ctx.addIssue({
        code: "custom",
        path: ["start"],
        message: `The window is longer than ${ONLINE_EVALUATION_RESULTS_MAX_WINDOW_DAYS} days.`,
      });
    }
  });
export interface OnlineEvaluationResultsInputSchema extends Named<
  typeof onlineEvaluationResultsInputSchemaDefinition
> {}
export const onlineEvaluationResultsInputSchema: OnlineEvaluationResultsInputSchema =
  onlineEvaluationResultsInputSchemaDefinition;
export type OnlineEvaluationResultsInput = z.infer<typeof onlineEvaluationResultsInputSchema>;

/** How many results the window has under one stored error text or skip text. */
const onlineEvaluationFailureReasonSchema = z.object({
  status: z.enum(["error", "skipped"]),
  message: z.string(),
  count: z.number().int().positive(),
  /** The code a skip was stored with; left out for an error and for a row older than the code. */
  skipCode: z.string().optional(),
});
export type OnlineEvaluationFailureReason = z.infer<typeof onlineEvaluationFailureReasonSchema>;

/** The Results tab: totals, the chart split by evaluator version, and the score spread. */
const onlineEvaluationResultsSchemaDefinition = z.object({
  monitorId: z.string(),
  window: z.object({
    ...resultWindowSchema.shape,
    granularity: z.enum(["hour", "day", "week"]),
  }),
  metric: resultMetricSchema,
  totals: resultTotalsSchema,
  /** Every bucket of the window, oldest first, all versions together. */
  series: z.array(resultPointSchema),
  /** Each version that judged in the window, oldest first; null for runs that named none. */
  versions: z.array(
    z.object({
      version: z.number().int().positive().nullable(),
      firstRunAt: epochMillisecondsSchema,
      lastRunAt: epochMillisecondsSchema,
      totals: resultTotalsSchema,
      /** Only the buckets this version judged in. */
      series: z.array(resultPointSchema),
    }),
  ),
  /** Ten equal bins between the lowest and highest score; null when nothing scored. */
  scoreHistogram: z
    .object({
      min: z.number(),
      max: z.number(),
      bins: z.array(
        z.object({ from: z.number(), to: z.number(), count: z.number().int().nonnegative() }),
      ),
    })
    .nullable(),
  /**
   * Why results failed or were skipped: each kind's most frequent stored texts, most frequent
   * first. Optional on the wire, as a previous release answers without it.
   */
  failureReasons: z.array(onlineEvaluationFailureReasonSchema).optional(),
  /** The project's traces in the window that arrived too late to be judged; optional likewise. */
  lateTraces: z.number().int().nonnegative().optional(),
  ...hiddenFieldsSchema.shape,
});
export interface OnlineEvaluationResultsSchema extends Named<
  typeof onlineEvaluationResultsSchemaDefinition
> {}
export const onlineEvaluationResultsSchema: OnlineEvaluationResultsSchema =
  onlineEvaluationResultsSchemaDefinition;
export type OnlineEvaluationResults = z.infer<typeof onlineEvaluationResultsSchema>;
export type OnlineEvaluationResultTotals = OnlineEvaluationResults["totals"];
export type OnlineEvaluationResultPoint = OnlineEvaluationResults["series"][number];

/** One online evaluation's newest results in a window, `start` inclusive, `end` exclusive. */
const onlineEvaluationLatestResultsInputSchemaDefinition = z
  .object({
    projectId: z.string(),
    monitorId: z.string().min(1),
    start: z.number().int().nonnegative(),
    end: z.number().int().nonnegative(),
    limit: z.number().int().min(1).max(50).default(10),
    /** Only results that answered fail or ended with an error. */
    failedOnly: z.boolean().optional(),
  })
  .superRefine((input, ctx) => {
    if (input.end <= input.start) {
      ctx.addIssue({ code: "custom", path: ["end"], message: "The window ends before it starts." });
      return;
    }
    if (input.end - input.start > ONLINE_EVALUATION_RESULTS_MAX_WINDOW_DAYS * DAY_MS) {
      ctx.addIssue({
        code: "custom",
        path: ["start"],
        message: `The window is longer than ${ONLINE_EVALUATION_RESULTS_MAX_WINDOW_DAYS} days.`,
      });
    }
  });
export interface OnlineEvaluationLatestResultsInputSchema extends Named<
  typeof onlineEvaluationLatestResultsInputSchemaDefinition
> {}
export const onlineEvaluationLatestResultsInputSchema: OnlineEvaluationLatestResultsInputSchema =
  onlineEvaluationLatestResultsInputSchemaDefinition;
export type OnlineEvaluationLatestResultsInput = z.infer<
  typeof onlineEvaluationLatestResultsInputSchema
>;

/** One result at its latest revision; `details` is redacted and cut at 200 characters. */
const onlineEvaluationLatestResultSchemaDefinition = z.object({
  evaluationId: z.string(),
  traceId: z.string(),
  /** The trace's name; null when it has none or the trace is not found. */
  traceName: z.string().nullable(),
  /** The trace's duration in milliseconds; null when the trace is not found. */
  durationMs: z.number().nullable(),
  conversationId: z.string().nullable(),
  /** When the run was scheduled, epoch milliseconds. */
  occurredAt: epochMillisecondsSchema,
  status: z.enum(["processed", "error", "skipped"]),
  passed: z.boolean().nullable(),
  score: z.number().nullable(),
  label: z.string().nullable(),
  /** The details when judged, the error text when it errored, the skip details when skipped. */
  details: z.string().nullable(),
  /** The code a skip was stored with; left out for any other result and for older rows. */
  skipCode: z.string().optional(),
  /** Why an error failed, as the code it was stored with; left out for any other result. */
  failureCause: z.string().optional(),
});
export interface OnlineEvaluationLatestResultSchema extends Named<
  typeof onlineEvaluationLatestResultSchemaDefinition
> {}
export const onlineEvaluationLatestResultSchema: OnlineEvaluationLatestResultSchema =
  onlineEvaluationLatestResultSchemaDefinition;
export type OnlineEvaluationLatestResult = z.infer<typeof onlineEvaluationLatestResultSchema>;

const onlineEvaluationLatestResultsSchemaDefinition = z.object({
  /** Newest first. */
  results: z.array(onlineEvaluationLatestResultSchemaDefinition),
  contentHidden: hiddenFieldsSchema.shape.contentHidden,
});
export interface OnlineEvaluationLatestResultsSchema extends Named<
  typeof onlineEvaluationLatestResultsSchemaDefinition
> {}
export const onlineEvaluationLatestResultsSchema: OnlineEvaluationLatestResultsSchema =
  onlineEvaluationLatestResultsSchemaDefinition;
export type OnlineEvaluationLatestResults = z.infer<typeof onlineEvaluationLatestResultsSchema>;

/** The batches of one batch-level online evaluation (ADR-261). */
const onlineEvaluationBatchesInputSchemaDefinition = z.object({
  projectId: z.string(),
  monitorId: z.string().min(1),
  limit: z.number().int().min(1).max(200).default(50),
});
export interface OnlineEvaluationBatchesInputSchema extends Named<
  typeof onlineEvaluationBatchesInputSchemaDefinition
> {}
export const onlineEvaluationBatchesInputSchema: OnlineEvaluationBatchesInputSchema =
  onlineEvaluationBatchesInputSchemaDefinition;
export type OnlineEvaluationBatchesInput = z.infer<typeof onlineEvaluationBatchesInputSchema>;

/** How a batch window ended: every item sent, the daily cap, the item bound, or an error. */
export const onlineEvaluationBatchStatusSchema = z.enum([
  "running",
  "judged",
  "capped",
  "limited",
  "failed",
]);
export type OnlineEvaluationBatchStatus = z.infer<typeof onlineEvaluationBatchStatusSchema>;

/** One window of a batch: its items matched, sent, and how they were judged so far. */
const onlineEvaluationBatchSchemaDefinition = z.object({
  periodStart: epochMillisecondsSchema,
  periodEnd: epochMillisecondsSchema,
  status: onlineEvaluationBatchStatusSchema,
  matched: z.number().int().nonnegative(),
  sent: z.number().int().nonnegative(),
  judged: z.number().int().nonnegative(),
  capped: z.number().int().nonnegative(),
  /** Items skipped for a reason other than the daily cap, such as no content to judge. */
  skipped: z.number().int().nonnegative(),
  /** Items whose run ended with an error. */
  failed: z.number().int().nonnegative(),
  error: z.string().nullable(),
  startedAt: epochMillisecondsSchema,
  finishedAt: epochMillisecondsSchema.nullable(),
  /** Its items were sent, but no run of them is kept any more, so nothing can be counted. */
  resultsGone: z.boolean().optional(),
  /** What its counts are in, as it ran; left out for a window that ran before this was kept. */
  item: z.enum(["trace", "conversation"]).optional(),
});
export interface OnlineEvaluationBatchSchema extends Named<
  typeof onlineEvaluationBatchSchemaDefinition
> {}
export const onlineEvaluationBatchSchema: OnlineEvaluationBatchSchema =
  onlineEvaluationBatchSchemaDefinition;
export type OnlineEvaluationBatch = z.infer<typeof onlineEvaluationBatchSchema>;

const onlineEvaluationBatchesSchemaDefinition = z.object({
  monitorId: z.string(),
  /** Newest window first. */
  batches: z.array(onlineEvaluationBatchSchemaDefinition),
  contentHidden: hiddenFieldsSchema.shape.contentHidden,
});
export interface OnlineEvaluationBatchesSchema extends Named<
  typeof onlineEvaluationBatchesSchemaDefinition
> {}
export const onlineEvaluationBatchesSchema: OnlineEvaluationBatchesSchema =
  onlineEvaluationBatchesSchemaDefinition;
export type OnlineEvaluationBatches = z.infer<typeof onlineEvaluationBatchesSchema>;

/** The label a topic clustering result carries when its item fits no topic (ADR-262). */
export const OTHER_TOPIC_LABEL = "Other";

/** One topic clustering evaluation's topics over a window, and the outcome they join (ADR-262). */
const onlineEvaluationTopicsInputSchemaDefinition = z
  .object({
    projectId: z.string(),
    monitorId: z.string().min(1),
    start: z.number().int().nonnegative(),
    end: z.number().int().nonnegative(),
    /** The evaluation whose verdict reads as Resolved; the one sharing most items when unset. */
    outcomeMonitorId: z.string().min(1).optional(),
  })
  .superRefine((input, ctx) => {
    if (input.end <= input.start) {
      ctx.addIssue({ code: "custom", path: ["end"], message: "The window ends before it starts." });
      return;
    }
    if (input.end - input.start > ONLINE_EVALUATION_RESULTS_MAX_WINDOW_DAYS * DAY_MS) {
      ctx.addIssue({
        code: "custom",
        path: ["start"],
        message: `The window is longer than ${ONLINE_EVALUATION_RESULTS_MAX_WINDOW_DAYS} days.`,
      });
    }
  });
export interface OnlineEvaluationTopicsInputSchema extends Named<
  typeof onlineEvaluationTopicsInputSchemaDefinition
> {}
export const onlineEvaluationTopicsInputSchema: OnlineEvaluationTopicsInputSchema =
  onlineEvaluationTopicsInputSchemaDefinition;
export type OnlineEvaluationTopicsInput = z.infer<typeof onlineEvaluationTopicsInputSchema>;

/** An evaluation with a verdict that judged some of the topics' items. */
const onlineEvaluationTopicOutcomeSchemaDefinition = z.object({
  monitorId: z.string(),
  name: z.string(),
  /** The topics' items this evaluation has a verdict on. */
  sharedItems: z.number().int().nonnegative(),
});
export interface OnlineEvaluationTopicOutcomeSchema extends Named<
  typeof onlineEvaluationTopicOutcomeSchemaDefinition
> {}
export const onlineEvaluationTopicOutcomeSchema: OnlineEvaluationTopicOutcomeSchema =
  onlineEvaluationTopicOutcomeSchemaDefinition;
export type OnlineEvaluationTopicOutcome = z.infer<typeof onlineEvaluationTopicOutcomeSchema>;

/** One topic: its items, its share of the window's items, and how many of them resolved. */
const onlineEvaluationTopicSchemaDefinition = z.object({
  name: z.string(),
  /** Conversations, or traces where an item has no conversation, at this topic last. */
  items: z.number().int().nonnegative(),
  /** Fraction of the window's items, 0 to 1. */
  share: z.number(),
  /** Null when no outcome is named or none of the topic's items has its verdict. */
  resolved: z
    .object({
      /** Items whose latest outcome passed, over the items it judged, 0 to 1. */
      share: z.number(),
      passed: z.number().int().nonnegative(),
      judged: z.number().int().nonnegative(),
    })
    .nullable(),
});
export interface OnlineEvaluationTopicSchema extends Named<
  typeof onlineEvaluationTopicSchemaDefinition
> {}
export const onlineEvaluationTopicSchema: OnlineEvaluationTopicSchema =
  onlineEvaluationTopicSchemaDefinition;
export type OnlineEvaluationTopic = z.infer<typeof onlineEvaluationTopicSchema>;

const onlineEvaluationTopicsSchemaDefinition = z.object({
  monitorId: z.string(),
  /** Every item counted once, at its latest topic. */
  totalItems: z.number().int().nonnegative(),
  /** Of those, the items that are conversations; the rest are traces outside any. */
  conversationItems: z.number().int().nonnegative(),
  /** Largest first, Other last. */
  topics: z.array(onlineEvaluationTopicSchemaDefinition),
  /** The evaluation Resolved reads; null when none shares an item with the topics. */
  outcome: onlineEvaluationTopicOutcomeSchemaDefinition.nullable(),
  /** Every evaluation with a verdict sharing items, most shared first. */
  outcomes: z.array(onlineEvaluationTopicOutcomeSchemaDefinition),
});
export interface OnlineEvaluationTopicsSchema extends Named<
  typeof onlineEvaluationTopicsSchemaDefinition
> {}
export const onlineEvaluationTopicsSchema: OnlineEvaluationTopicsSchema =
  onlineEvaluationTopicsSchemaDefinition;
export type OnlineEvaluationTopics = z.infer<typeof onlineEvaluationTopicsSchema>;
