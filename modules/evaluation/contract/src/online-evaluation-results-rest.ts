/**
 * What the REST routes of online evaluation results take: a path id, and a window as the last
 * days or as a start and an end.
 * @see modules/evaluation/specs/online-evaluation-results-api.feature
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

import { ONLINE_EVALUATION_RESULTS_MAX_WINDOW_DAYS } from "./evaluation.performance.ts";

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_WINDOW_DAYS = 7;
/** The last millisecond a ClickHouse DateTime64(3) holds: the end of the year 2299, in UTC. */
const LATEST_READABLE_MS = 10_413_791_999_999;

const onlineEvaluationRestParamsSchemaDefinition = z.object({
  monitorId: z
    .string()
    .min(1)
    .describe("The online evaluation's id, as GET /api/v1/monitors lists it."),
});
export interface OnlineEvaluationRestParamsSchema extends Named<
  typeof onlineEvaluationRestParamsSchemaDefinition
> {}
export const onlineEvaluationRestParamsSchema: OnlineEvaluationRestParamsSchema =
  onlineEvaluationRestParamsSchemaDefinition;

const timeZoneQuery = z
  .string()
  .min(1)
  .max(100)
  .optional()
  .describe("The IANA time zone days are cut in, e.g. Europe/Amsterdam. Default: UTC.");

const onlineEvaluationRestSummariesQuerySchemaDefinition = z.object({ timeZone: timeZoneQuery });
export interface OnlineEvaluationRestSummariesQuerySchema extends Named<
  typeof onlineEvaluationRestSummariesQuerySchemaDefinition
> {}
export const onlineEvaluationRestSummariesQuerySchema: OnlineEvaluationRestSummariesQuerySchema =
  onlineEvaluationRestSummariesQuerySchemaDefinition;

const windowQueryShape = {
  days: z.coerce
    .number()
    .int()
    .min(1)
    .max(ONLINE_EVALUATION_RESULTS_MAX_WINDOW_DAYS)
    .optional()
    .describe(
      `The last days to read, 1 to ${ONLINE_EVALUATION_RESULTS_MAX_WINDOW_DAYS}. Default: ${DEFAULT_WINDOW_DAYS}. Leave out with start and end.`,
    ),
  start: z.coerce.number().int().nonnegative().max(LATEST_READABLE_MS).optional().meta({
    format: "int64",
    description: "The window's start, inclusive, in epoch milliseconds. Needs end.",
  }),
  end: z.coerce.number().int().nonnegative().max(LATEST_READABLE_MS).optional().meta({
    format: "int64",
    description: "The window's end, exclusive, in epoch milliseconds. Needs start.",
  }),
};

type WindowQuery = { days?: number; start?: number; end?: number };

function refuseUnreadableWindow({ days, start, end }: WindowQuery, ctx: z.RefinementCtx): void {
  const refuse = (path: keyof WindowQuery, message: string) =>
    ctx.addIssue({ code: "custom", path: [path], message });
  if (start === undefined && end === undefined) return;
  if (days !== undefined) {
    refuse("days", "Send days, or start and end, not both.");
    return;
  }
  if (start === undefined) return refuse("start", "Send start with end, or send days instead.");
  if (end === undefined) return refuse("end", "Send end with start, or send days instead.");
  if (end <= start)
    return refuse("end", "The window ends before it starts. Send an end after start.");
  if (end - start > ONLINE_EVALUATION_RESULTS_MAX_WINDOW_DAYS * DAY_MS) {
    refuse(
      "start",
      `The window is longer than ${ONLINE_EVALUATION_RESULTS_MAX_WINDOW_DAYS} days. Send a later start.`,
    );
  }
}

/** The window a query names, ending now when it names days or nothing. */
export function onlineEvaluationRestWindowOf({
  query: { days, start, end },
  nowMs,
}: {
  query: WindowQuery;
  nowMs: number;
}): { start: number; end: number } {
  if (start !== undefined && end !== undefined) return { start, end };
  return { start: nowMs - (days ?? DEFAULT_WINDOW_DAYS) * DAY_MS, end: nowMs };
}

const onlineEvaluationRestResultsQuerySchemaDefinition = z
  .object({ ...windowQueryShape, timeZone: timeZoneQuery })
  .superRefine(refuseUnreadableWindow);
export interface OnlineEvaluationRestResultsQuerySchema extends Named<
  typeof onlineEvaluationRestResultsQuerySchemaDefinition
> {}
export const onlineEvaluationRestResultsQuerySchema: OnlineEvaluationRestResultsQuerySchema =
  onlineEvaluationRestResultsQuerySchemaDefinition;

const onlineEvaluationRestLatestQuerySchemaDefinition = z
  .object({
    ...windowQueryShape,
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(50)
      .default(10)
      .describe("How many results, newest first, 1 to 50."),
    failed: z
      .enum(["true", "false"])
      .optional()
      .describe("true lists only results that answered fail or ended with an error."),
  })
  .superRefine(refuseUnreadableWindow);
export interface OnlineEvaluationRestLatestQuerySchema extends Named<
  typeof onlineEvaluationRestLatestQuerySchemaDefinition
> {}
export const onlineEvaluationRestLatestQuerySchema: OnlineEvaluationRestLatestQuerySchema =
  onlineEvaluationRestLatestQuerySchemaDefinition;

const onlineEvaluationRestBatchesQuerySchemaDefinition = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(200)
    .default(50)
    .describe("How many batches, newest first, 1 to 200."),
});
export interface OnlineEvaluationRestBatchesQuerySchema extends Named<
  typeof onlineEvaluationRestBatchesQuerySchemaDefinition
> {}
export const onlineEvaluationRestBatchesQuerySchema: OnlineEvaluationRestBatchesQuerySchema =
  onlineEvaluationRestBatchesQuerySchemaDefinition;

const onlineEvaluationRestTopicsQuerySchemaDefinition = z
  .object({
    ...windowQueryShape,
    outcomeMonitorId: z
      .string()
      .min(1)
      .optional()
      .describe(
        "The evaluation whose pass counts as resolved. Default: the one that judged most of the same items, also when the one sent judged none of them; `outcome` names the one read.",
      ),
  })
  .superRefine(refuseUnreadableWindow);
export interface OnlineEvaluationRestTopicsQuerySchema extends Named<
  typeof onlineEvaluationRestTopicsQuerySchemaDefinition
> {}
export const onlineEvaluationRestTopicsQuerySchema: OnlineEvaluationRestTopicsQuerySchema =
  onlineEvaluationRestTopicsQuerySchemaDefinition;
