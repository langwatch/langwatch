/**
 * What the online evaluations list (S1) and an evaluation's Results tab (S4) read: runs, the
 * result and cost over a window, from the evaluation runs an online evaluation recorded.
 * @see dev/docs/adr/245-online-evaluation-results.md
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

import { labelShareSchema } from "./evaluation.performance.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

/** The longest window the Results tab reads at once. */
export const ONLINE_EVALUATION_RESULTS_MAX_WINDOW_DAYS = 400;

const timeZoneSchema = z.string().min(1).max(100);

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
  passRate: z.number().min(0).max(1).nullable(),
  scoreCount: z.number().int().nonnegative(),
  meanScore: z.number().nullable(),
  /** Most common first; the tail past the ones shown grouped as one entry. */
  labels: z.array(labelShareSchema),
  /** Null when no run in the window recorded a cost. */
  costUsd: z.number().nonnegative().nullable(),
});

const resultPointSchema = z.object({
  ...resultTotalsSchema.shape,
  /** The bucket's start, epoch milliseconds, in the window's time zone. */
  start: z.number().int(),
});

const onlineEvaluationSummarySchema = z.object({
  monitorId: z.string(),
  metric: resultMetricSchema,
  /** The whole window. */
  totals: resultTotalsSchema,
  /** One point per day of the window, oldest first; a day without runs counts zero. */
  days: z.array(resultPointSchema),
  runsPerDay: z.number().nonnegative(),
  costPerDayUsd: z.number().nonnegative().nullable(),
  /** When it runs again after reaching its daily cap; null while it is not capped (ADR-241). */
  cappedUntil: z.number().int().nullable(),
});

const resultWindowSchema = z.object({
  start: z.number().int(),
  end: z.number().int(),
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
      firstRunAt: z.number().int(),
      lastRunAt: z.number().int(),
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
});
export interface OnlineEvaluationResultsSchema extends Named<
  typeof onlineEvaluationResultsSchemaDefinition
> {}
export const onlineEvaluationResultsSchema: OnlineEvaluationResultsSchema =
  onlineEvaluationResultsSchemaDefinition;
export type OnlineEvaluationResults = z.infer<typeof onlineEvaluationResultsSchema>;
export type OnlineEvaluationResultTotals = OnlineEvaluationResults["totals"];
export type OnlineEvaluationResultPoint = OnlineEvaluationResults["series"][number];
