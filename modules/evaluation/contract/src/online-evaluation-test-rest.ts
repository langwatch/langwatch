/**
 * What the REST routes that preview, test and backtest an online evaluation take and answer: a
 * saved evaluation by id, or a query with an evaluator, and the spending limit of a paid run.
 * @see modules/evaluation/specs/online-evaluation-test-api.feature
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

import {
  ONLINE_EVALUATION_BACKTEST_MAX_ROWS,
  ONLINE_EVALUATION_TEST_MAX_TRACES,
  onlineEvaluationBacktestInputSchema,
  onlineEvaluationBacktestResultSchema,
  onlineEvaluationTestInputSchema,
  onlineEvaluationTestPreviewSchema,
  onlineEvaluationTestResultSchema,
  onlineEvaluationTraceBacktestResultSchema,
} from "./evaluation-trpc.schemas.ts";

const draftShape = onlineEvaluationTestInputSchema.shape.draft.shape;

/** The most one request may be allowed to spend, in USD. */
const TEST_LIMIT_MAX_USD = 1_000;

const subjectShape = {
  monitorId: z
    .string()
    .min(1)
    .optional()
    .describe(
      "A saved online evaluation, as GET /api/v1/monitors lists it. The other fields change what is tested; nothing is saved.",
    ),
  query: draftShape.query
    .optional()
    .describe(
      "The LangWatchQL query that picks the traces; its aliased selections are the evaluator's variables. Needed without monitorId.",
    ),
  level: draftShape.level
    .optional()
    .describe("What one result is about: trace, conversation or batch. Default: trace."),
  schedule: draftShape.schedule.describe(
    "At batch level, the schedule whose latest closed window is read. Default: the last day.",
  ),
  preconditions: draftShape.preconditions.describe(
    "Conditions a matched trace must also meet, as POST /api/v1/monitors takes them.",
  ),
  evaluatorId: z
    .string()
    .min(1)
    .optional()
    .describe("A saved evaluator, in place of the online evaluation's own."),
  evaluatorLabel: z
    .string()
    .min(1)
    .max(64)
    .optional()
    .describe("The evaluator's deploy label to run. Default: its latest version."),
  evaluatorVersion: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("The evaluator's version to run, in place of a label."),
  evaluator: z
    .object({
      evaluatorType: z
        .string()
        .min(1)
        .describe("A built-in evaluator, e.g. langevals/llm_boolean."),
      settings: z
        .record(z.string(), z.unknown())
        .default({})
        .describe("Its settings, such as model and prompt."),
    })
    .strict()
    .optional()
    .describe("An evaluator that is not saved, in place of evaluatorId."),
};

type Subject = Readonly<{
  monitorId?: string | undefined;
  query?: string | undefined;
  evaluatorId?: string | undefined;
  evaluatorLabel?: string | undefined;
  evaluatorVersion?: number | undefined;
  evaluator?: unknown;
}>;

/** Refuses a body that names no query or judge, or names a judge twice, with what to send. */
function refuseUnclearSubject({
  body,
  ctx,
  needsQuery,
  needsJudge,
}: {
  body: Subject;
  ctx: z.RefinementCtx;
  needsQuery: boolean;
  needsJudge: boolean;
}): void {
  const refuse = (path: keyof Subject, message: string) =>
    ctx.addIssue({ code: "custom", path: [path], message });
  const isSaved = body.monitorId !== undefined;
  if (needsQuery && !isSaved && body.query === undefined) {
    refuse("query", "Send monitorId for a saved online evaluation, or a query.");
  }
  const isNamed = body.evaluatorId !== undefined;
  const isInline = body.evaluator !== undefined;
  if (isNamed && isInline) refuse("evaluator", "Send evaluatorId or evaluator, not both.");
  if (needsJudge && !isSaved && !isNamed && !isInline) {
    refuse("evaluatorId", "Send evaluatorId for a saved evaluator, or evaluator to describe one.");
  }
  const { evaluatorLabel, evaluatorVersion } = body;
  if (evaluatorLabel !== undefined && evaluatorVersion !== undefined) {
    refuse("evaluatorVersion", "Send evaluatorLabel or evaluatorVersion, not both.");
  }
  const picksVersion = evaluatorLabel !== undefined || evaluatorVersion !== undefined;
  if (picksVersion && (isInline || (!isNamed && !isSaved))) {
    refuse("evaluatorId", "A label or a version needs a saved evaluator. Send evaluatorId.");
  }
}

const limitUsd = z
  .number()
  .positive()
  .max(TEST_LIMIT_MAX_USD)
  .optional()
  .describe(
    "The spending limit of this request, in USD. Needed for every evaluator that can cost money. No judge call starts once the calls made and running are expected to go over it. A call can cost more than its estimate, and the first call on a dataset has no estimate, so the total can end above the limit. It cannot stop calls whose cost LangWatch cannot read, such as a workflow's, custom code's, the organization's own decision model's or a model's with no known price: there the number of rows is the only cap.",
  );

const windowField = onlineEvaluationTestInputSchema.shape.window.describe(
  "The last days, or from and to as ISO 8601 instants, 90 days at most. Default: the last 7 days, or a batch's latest window.",
);

const tracesShape = {
  traceIds: onlineEvaluationTestInputSchema.shape.traceIds.describe(
    "Judge these traces of the preview in place of the latest matches. One the query does not match is left out.",
  ),
  conversationIds: onlineEvaluationTestInputSchema.shape.conversationIds.describe(
    "At conversation level, the conversations of the traces in traceIds.",
  ),
};

const onlineEvaluationRestPreviewInputSchemaDefinition = z
  .object({
    ...subjectShape,
    limit: z
      .number()
      .int()
      .min(1)
      .max(ONLINE_EVALUATION_TEST_MAX_TRACES)
      .default(5)
      .describe("How many traces to list, newest first, 1 to 50."),
    window: windowField,
  })
  .strict()
  .superRefine((body, ctx) =>
    refuseUnclearSubject({ body, ctx, needsQuery: true, needsJudge: false }),
  );
export interface OnlineEvaluationRestPreviewInputSchema extends Named<
  typeof onlineEvaluationRestPreviewInputSchemaDefinition
> {}
export const onlineEvaluationRestPreviewInputSchema: OnlineEvaluationRestPreviewInputSchema =
  onlineEvaluationRestPreviewInputSchemaDefinition;
export type OnlineEvaluationRestPreviewInput = z.infer<
  typeof onlineEvaluationRestPreviewInputSchema
>;

const onlineEvaluationRestTestInputSchemaDefinition = z
  .object({
    ...subjectShape,
    ...tracesShape,
    limitUsd,
    limit: z
      .number()
      .int()
      .min(1)
      .max(ONLINE_EVALUATION_TEST_MAX_TRACES)
      .default(5)
      .describe(
        "How many traces to judge, newest first, 1 to 50. Not read with traceIds, which are all judged. A topic evaluation groups up to 100 texts, whatever the limit.",
      ),
    window: windowField,
  })
  .strict()
  .superRefine((body, ctx) =>
    refuseUnclearSubject({ body, ctx, needsQuery: true, needsJudge: true }),
  );
export interface OnlineEvaluationRestTestInputSchema extends Named<
  typeof onlineEvaluationRestTestInputSchemaDefinition
> {}
export const onlineEvaluationRestTestInputSchema: OnlineEvaluationRestTestInputSchema =
  onlineEvaluationRestTestInputSchemaDefinition;
export type OnlineEvaluationRestTestInput = z.infer<typeof onlineEvaluationRestTestInputSchema>;

const onlineEvaluationRestBacktestInputSchemaDefinition = z
  .object({
    ...subjectShape,
    ...tracesShape,
    limitUsd,
    limit: z
      .number()
      .int()
      .min(1)
      .max(ONLINE_EVALUATION_TEST_MAX_TRACES)
      .default(20)
      .describe(
        "How many past traces to judge, newest first, 1 to 50. Not read with traceIds, which are all judged.",
      ),
    window: onlineEvaluationTestInputSchema.shape.window.describe(
      "The last days, or from and to as ISO 8601 instants, 90 days at most. Default: the last 7 days.",
    ),
  })
  .strict()
  .superRefine((body, ctx) =>
    refuseUnclearSubject({ body, ctx, needsQuery: true, needsJudge: true }),
  );
export interface OnlineEvaluationRestBacktestInputSchema extends Named<
  typeof onlineEvaluationRestBacktestInputSchemaDefinition
> {}
export const onlineEvaluationRestBacktestInputSchema: OnlineEvaluationRestBacktestInputSchema =
  onlineEvaluationRestBacktestInputSchemaDefinition;
export type OnlineEvaluationRestBacktestInput = z.infer<
  typeof onlineEvaluationRestBacktestInputSchema
>;

const datasetShape = onlineEvaluationBacktestInputSchema.shape;
const onlineEvaluationRestDatasetBacktestInputSchemaDefinition = z
  .object({
    monitorId: subjectShape.monitorId,
    evaluatorId: subjectShape.evaluatorId,
    evaluatorLabel: subjectShape.evaluatorLabel,
    evaluatorVersion: subjectShape.evaluatorVersion,
    evaluator: subjectShape.evaluator,
    datasetId: datasetShape.datasetId.describe("The dataset's id or slug."),
    columns: datasetShape.columns.describe(
      "The dataset column each of the evaluator's variables reads, by variable name.",
    ),
    expectedColumn: datasetShape.expectedColumn.describe(
      "The column with the expected answer. Left out, nothing is compared.",
    ),
    limitUsd,
    limit: z
      .number()
      .int()
      .min(1)
      .max(ONLINE_EVALUATION_BACKTEST_MAX_ROWS)
      .default(20)
      .describe("How many rows to judge, from the first, 1 to 50."),
  })
  .strict()
  .superRefine((body, ctx) =>
    refuseUnclearSubject({ body, ctx, needsQuery: false, needsJudge: true }),
  );
export interface OnlineEvaluationRestDatasetBacktestInputSchema extends Named<
  typeof onlineEvaluationRestDatasetBacktestInputSchemaDefinition
> {}
export const onlineEvaluationRestDatasetBacktestInputSchema: OnlineEvaluationRestDatasetBacktestInputSchema =
  onlineEvaluationRestDatasetBacktestInputSchemaDefinition;
export type OnlineEvaluationRestDatasetBacktestInput = z.infer<
  typeof onlineEvaluationRestDatasetBacktestInputSchema
>;

/** Set when the project's captured content is hidden from the key. */
const contentHidden = z
  .literal(true)
  .optional()
  .describe("true when the project hides captured content from this key.");

const spendingShape = {
  limitUsd: z
    .number()
    .nullable()
    .describe("The spending limit that was sent; null for an evaluator that costs nothing."),
  totalCostUsd: z
    .number()
    .nullable()
    .describe(
      "What the calls that answered cost, in USD. null when no call's cost could be read; with some unread, unknownCostCalls counts them.",
    ),
  judgeCalls: z.number().int().nonnegative().describe("How many judge calls were started."),
  unknownCostCalls: z
    .number()
    .int()
    .nonnegative()
    .describe("Calls that may have cost money and answered no cost. They are not in totalCostUsd."),
  stoppedAtLimit: z
    .boolean()
    .describe("Whether rows were left unjudged, as skipped, because of limitUsd."),
  hasLateCosts: z
    .boolean()
    .describe(
      "Whether a call was still running when the 60 seconds of the request ended. Its cost is recorded once it finishes.",
    ),
  contentHidden,
};
export type OnlineEvaluationRestSpending = z.infer<z.ZodObject<typeof spendingShape>>;

const onlineEvaluationRestPreviewSchemaDefinition = z.object({
  ...onlineEvaluationTestPreviewSchema.shape,
  contentHidden,
});
export interface OnlineEvaluationRestPreviewSchema extends Named<
  typeof onlineEvaluationRestPreviewSchemaDefinition
> {}
export const onlineEvaluationRestPreviewSchema: OnlineEvaluationRestPreviewSchema =
  onlineEvaluationRestPreviewSchemaDefinition;
export type OnlineEvaluationRestPreview = z.infer<typeof onlineEvaluationRestPreviewSchema>;

const onlineEvaluationRestTestResultSchemaDefinition = z.object({
  ...onlineEvaluationTestResultSchema.shape,
  ...spendingShape,
});
export interface OnlineEvaluationRestTestResultSchema extends Named<
  typeof onlineEvaluationRestTestResultSchemaDefinition
> {}
export const onlineEvaluationRestTestResultSchema: OnlineEvaluationRestTestResultSchema =
  onlineEvaluationRestTestResultSchemaDefinition;
export type OnlineEvaluationRestTestResult = z.infer<typeof onlineEvaluationRestTestResultSchema>;

const onlineEvaluationRestBacktestResultSchemaDefinition = z.object({
  ...onlineEvaluationTraceBacktestResultSchema.shape,
  ...spendingShape,
});
export interface OnlineEvaluationRestBacktestResultSchema extends Named<
  typeof onlineEvaluationRestBacktestResultSchemaDefinition
> {}
export const onlineEvaluationRestBacktestResultSchema: OnlineEvaluationRestBacktestResultSchema =
  onlineEvaluationRestBacktestResultSchemaDefinition;
export type OnlineEvaluationRestBacktestResult = z.infer<
  typeof onlineEvaluationRestBacktestResultSchema
>;

const onlineEvaluationRestDatasetBacktestResultSchemaDefinition = z.object({
  ...onlineEvaluationBacktestResultSchema.shape,
  ...spendingShape,
});
export interface OnlineEvaluationRestDatasetBacktestResultSchema extends Named<
  typeof onlineEvaluationRestDatasetBacktestResultSchemaDefinition
> {}
export const onlineEvaluationRestDatasetBacktestResultSchema: OnlineEvaluationRestDatasetBacktestResultSchema =
  onlineEvaluationRestDatasetBacktestResultSchemaDefinition;
export type OnlineEvaluationRestDatasetBacktestResult = z.infer<
  typeof onlineEvaluationRestDatasetBacktestResultSchema
>;
