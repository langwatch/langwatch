/**
 * An online evaluation's backfill over the traces a project already stores: what the member sees
 * before starting it, what they confirm and how it goes. Times are epoch milliseconds. ADR-277.
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

/** The most traces one backfill sends to the judge. */
export const ONLINE_EVALUATION_BACKFILL_MAX_JUDGED = 100_000;

export const onlineEvaluationBackfillStatusSchema = z.enum(["running", "done", "stopped"]);
export type OnlineEvaluationBackfillStatus = z.infer<typeof onlineEvaluationBackfillStatusSchema>;

/**
 * Why a backfill ended before the start date: a member, the confirmed amount, a spent budget, the
 * evaluation changed, errors in a row, the row limit, online evaluations turned off for the
 * project, the evaluation turned off or deleted, or nothing moved for a while.
 */
export const onlineEvaluationBackfillStopReasonSchema = z.enum([
  "user",
  "amount",
  "budget",
  "changed",
  "errors",
  "limit",
  "not_enabled",
  "off",
  "removed",
  "stalled",
]);
export type OnlineEvaluationBackfillStopReason = z.infer<
  typeof onlineEvaluationBackfillStopReasonSchema
>;

/** Why an evaluation cannot be backfilled. */
export const onlineEvaluationBackfillRefusalSchema = z.enum([
  "off",
  "not_on_arrival",
  "no_query",
  "outdated_query",
  "batch_level",
  "runs_after_another",
  "pii_price_not_accepted",
]);
export type OnlineEvaluationBackfillRefusal = z.infer<typeof onlineEvaluationBackfillRefusalSchema>;

const onlineEvaluationBackfillPreviewInputSchemaDefinition = z.object({
  projectId: z.string(),
  monitorId: z.string().min(1),
  from: z.number().int().nonnegative(),
});
export interface OnlineEvaluationBackfillPreviewInputSchema extends Named<
  typeof onlineEvaluationBackfillPreviewInputSchemaDefinition
> {}
export const onlineEvaluationBackfillPreviewInputSchema: OnlineEvaluationBackfillPreviewInputSchema =
  onlineEvaluationBackfillPreviewInputSchemaDefinition;
export type OnlineEvaluationBackfillPreviewInput = z.infer<
  typeof onlineEvaluationBackfillPreviewInputSchema
>;

/** `fewer_than` when a sample found too few matches to scale up: `count` is then a bound. */
export const onlineEvaluationBackfillPrecisionSchema = z.enum(["exact", "about", "fewer_than"]);
export type OnlineEvaluationBackfillPrecision = z.infer<
  typeof onlineEvaluationBackfillPrecisionSchema
>;

const onlineEvaluationBackfillPreviewSchemaDefinition = z.object({
  /** The start asked for, moved up to the oldest trace the project keeps. */
  from: z.number().int(),
  to: z.number().int(),
  /** The evaluation as it was counted; a start names it, and is refused once it changed. */
  revision: z.string().min(1),
  /** What one judge call covers. */
  unit: z.enum(["trace", "conversation"]),
  /** The project's stored traces in the range, matching or not. */
  storedTraces: z.number().int().nonnegative(),
  /** How many will be judged, and how sure that is. */
  toJudge: z.object({
    count: z.number().int().nonnegative(),
    precision: onlineEvaluationBackfillPrecisionSchema,
  }),
  /** Matching ones left alone, as they have a result from this version. */
  alreadyJudged: z.number().int().nonnegative(),
  /** Most of `toJudge` have a good result from another version and are judged again. */
  mostlyJudgedByAnotherVersion: z.boolean(),
  /** Whether judging costs anything; without a cost no amount is asked. */
  paysJudge: z.boolean(),
  costPerCallUsd: z.number().nonnegative().nullable(),
  estimatedCostUsd: z.number().nonnegative().nullable(),
  /** The range holds more than one backfill judges: it stops at the limit, newest traces first. */
  isOverLimit: z.boolean(),
});
export interface OnlineEvaluationBackfillPreviewSchema extends Named<
  typeof onlineEvaluationBackfillPreviewSchemaDefinition
> {}
export const onlineEvaluationBackfillPreviewSchema: OnlineEvaluationBackfillPreviewSchema =
  onlineEvaluationBackfillPreviewSchemaDefinition;
export type OnlineEvaluationBackfillPreview = z.infer<typeof onlineEvaluationBackfillPreviewSchema>;

const onlineEvaluationBackfillStartInputSchemaDefinition = z.object({
  projectId: z.string(),
  monitorId: z.string().min(1),
  from: z.number().int().nonnegative(),
  /** The preview's count, which the progress is read against. */
  expected: z.number().int().nonnegative().max(ONLINE_EVALUATION_BACKFILL_MAX_JUDGED),
  /** The preview's revision. */
  revision: z.string().min(1),
  /** The most it may spend; required when judging costs anything. */
  limitUsd: z.number().positive().max(1_000_000).nullable(),
});
export interface OnlineEvaluationBackfillStartInputSchema extends Named<
  typeof onlineEvaluationBackfillStartInputSchemaDefinition
> {}
export const onlineEvaluationBackfillStartInputSchema: OnlineEvaluationBackfillStartInputSchema =
  onlineEvaluationBackfillStartInputSchemaDefinition;
export type OnlineEvaluationBackfillStartInput = z.infer<
  typeof onlineEvaluationBackfillStartInputSchema
>;

const onlineEvaluationBackfillStopInputSchemaDefinition = z.object({
  projectId: z.string(),
  monitorId: z.string().min(1),
  backfillId: z.string().min(1),
});
export interface OnlineEvaluationBackfillStopInputSchema extends Named<
  typeof onlineEvaluationBackfillStopInputSchemaDefinition
> {}
export const onlineEvaluationBackfillStopInputSchema: OnlineEvaluationBackfillStopInputSchema =
  onlineEvaluationBackfillStopInputSchemaDefinition;
export type OnlineEvaluationBackfillStopInput = z.infer<
  typeof onlineEvaluationBackfillStopInputSchema
>;

const onlineEvaluationBackfillStateInputSchemaDefinition = z.object({
  projectId: z.string(),
  monitorId: z.string().min(1),
});
export interface OnlineEvaluationBackfillStateInputSchema extends Named<
  typeof onlineEvaluationBackfillStateInputSchemaDefinition
> {}
export const onlineEvaluationBackfillStateInputSchema: OnlineEvaluationBackfillStateInputSchema =
  onlineEvaluationBackfillStateInputSchemaDefinition;
export type OnlineEvaluationBackfillStateInput = z.infer<
  typeof onlineEvaluationBackfillStateInputSchema
>;

const onlineEvaluationBackfillSchemaDefinition = z.object({
  id: z.string(),
  status: onlineEvaluationBackfillStatusSchema,
  stopReason: onlineEvaluationBackfillStopReasonSchema.nullable(),
  /** The budget that stopped it by name, or the last error after 50 in a row. */
  stopDetail: z.string().nullable(),
  from: z.number().int(),
  to: z.number().int(),
  /** The time of the last trace read; null before the first page. */
  reachedAt: z.number().int().nullable(),
  expected: z.number().int().nonnegative(),
  alreadyJudged: z.number().int().nonnegative(),
  sent: z.number().int().nonnegative(),
  judged: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  /** Null for a member who cannot see costs. */
  spentUsd: z.number().nonnegative().nullable(),
  limitUsd: z.number().nonnegative().nullable(),
  startedAt: z.number().int(),
  finishedAt: z.number().int().nullable(),
});
export interface OnlineEvaluationBackfillSchema extends Named<
  typeof onlineEvaluationBackfillSchemaDefinition
> {}
export const onlineEvaluationBackfillSchema: OnlineEvaluationBackfillSchema =
  onlineEvaluationBackfillSchemaDefinition;
export type OnlineEvaluationBackfill = z.infer<typeof onlineEvaluationBackfillSchema>;

const onlineEvaluationBackfillStateSchemaDefinition = z.object({
  /** The newest backfill, running or not; null when none was started. */
  backfill: onlineEvaluationBackfillSchemaDefinition.nullable(),
  /** Why the evaluation cannot be backfilled; null when it can. */
  refusal: onlineEvaluationBackfillRefusalSchema.nullable(),
});
export interface OnlineEvaluationBackfillStateSchema extends Named<
  typeof onlineEvaluationBackfillStateSchemaDefinition
> {}
export const onlineEvaluationBackfillStateSchema: OnlineEvaluationBackfillStateSchema =
  onlineEvaluationBackfillStateSchemaDefinition;
export type OnlineEvaluationBackfillState = z.infer<typeof onlineEvaluationBackfillStateSchema>;
