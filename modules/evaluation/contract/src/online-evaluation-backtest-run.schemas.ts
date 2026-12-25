/**
 * A background backtest of an unsaved online evaluation, as the `evaluations.*` door takes and
 * answers it: started, polled, listed and stopped (ADR-284).
 * @see modules/evaluation/specs/online-evaluation-backtest-run.feature
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

import {
  onlineEvaluationBacktestInputSchema,
  onlineEvaluationTraceBacktestInputSchema,
} from "./evaluation-trpc.schemas.ts";

/** The most past traces, and the most dataset rows, one background backtest judges. */
export const ONLINE_EVALUATION_BACKTEST_RUN_MAX_TRACES = 200;
export const ONLINE_EVALUATION_BACKTEST_RUN_MAX_ROWS = 1000;
/** The rows one page of a run's list holds. */
export const ONLINE_EVALUATION_BACKTEST_RUN_LIST_ROWS = 50;

const datasetShape = onlineEvaluationBacktestInputSchema.shape;
const tracesShape = onlineEvaluationTraceBacktestInputSchema.shape;

const startInputSchemaDefinition = z
  .object({
    projectId: z.string().min(1),
    draft: datasetShape.draft,
    /** The saved evaluation being edited, which finds the run again; null for a new one. */
    monitorId: z.string().min(1).nullable().default(null),
    source: z.discriminatedUnion("kind", [
      z
        .object({
          kind: z.literal("dataset"),
          datasetId: datasetShape.datasetId,
          columns: datasetShape.columns,
          expectedColumn: datasetShape.expectedColumn,
          limit: z.number().int().min(1).max(ONLINE_EVALUATION_BACKTEST_RUN_MAX_ROWS),
        })
        .strict(),
      z
        .object({
          kind: z.literal("traces"),
          window: tracesShape.window,
          limit: z.number().int().min(1).max(ONLINE_EVALUATION_BACKTEST_RUN_MAX_TRACES),
        })
        .strict(),
    ]),
  })
  .strict();
export interface OnlineEvaluationBacktestRunStartInputSchema extends Named<
  typeof startInputSchemaDefinition
> {}
export const onlineEvaluationBacktestRunStartInputSchema: OnlineEvaluationBacktestRunStartInputSchema =
  startInputSchemaDefinition;
export type OnlineEvaluationBacktestRunStartInput = z.input<
  typeof onlineEvaluationBacktestRunStartInputSchema
>;

const startedSchemaDefinition = z.object({
  backtestId: z.string(),
  /** How many rows it will judge: the picked count, or fewer when there are fewer. */
  total: z.number().int().positive(),
});
export interface OnlineEvaluationBacktestRunStartedSchema extends Named<
  typeof startedSchemaDefinition
> {}
export const onlineEvaluationBacktestRunStartedSchema: OnlineEvaluationBacktestRunStartedSchema =
  startedSchemaDefinition;
export type OnlineEvaluationBacktestRunStarted = z.infer<
  typeof onlineEvaluationBacktestRunStartedSchema
>;

const findInputSchemaDefinition = z
  .object({
    projectId: z.string().min(1),
    /** The saved evaluation whose latest run is wanted; null finds the member's own latest. */
    monitorId: z.string().min(1).nullable(),
    /** One run by id, in place of the latest. */
    backtestId: z.string().min(1).optional(),
  })
  .strict();
export interface OnlineEvaluationBacktestRunFindInputSchema extends Named<
  typeof findInputSchemaDefinition
> {}
export const onlineEvaluationBacktestRunFindInputSchema: OnlineEvaluationBacktestRunFindInputSchema =
  findInputSchemaDefinition;
export type OnlineEvaluationBacktestRunFindInput = z.infer<
  typeof onlineEvaluationBacktestRunFindInputSchema
>;

const runSchemaDefinition = z.object({
  backtestId: z.string(),
  source: z.enum(["dataset", "traces"]),
  /** The dataset column each verdict is compared with; null when none was picked. */
  expectedColumn: z.string().nullable(),
  /** `stopping` until the page under way ends. */
  status: z.enum(["running", "stopping", "finished", "stopped", "failed"]),
  /** What ended a stopped run: the budget that ran out, or null when a member stopped it. */
  spentBudget: z.object({ name: z.string(), resumesAt: z.string().nullable() }).nullable(),
  /** Why a failed run ended, as an error code. */
  errorCode: z.string().nullable(),
  total: z.number().int().nonnegative(),
  judged: z.number().int().nonnegative(),
  errors: z.number().int().nonnegative(),
  agreement: z.object({
    matched: z.number().int().nonnegative(),
    compared: z.number().int().nonnegative(),
  }),
  /** The cost of the calls that answered in time; null for a member without `cost:view`. */
  costUsd: z.number().nullable(),
  hasLateCosts: z.boolean(),
  startedAt: z.string(),
  finishedAt: z.string().nullable(),
});
export type OnlineEvaluationBacktestRun = z.infer<typeof runSchemaDefinition>;

const foundSchemaDefinition = z.object({
  /** Null when there is none, or the run was started moments ago and is not kept yet. */
  run: runSchemaDefinition.nullable(),
});
export interface OnlineEvaluationBacktestRunFoundSchema extends Named<
  typeof foundSchemaDefinition
> {}
export const onlineEvaluationBacktestRunFoundSchema: OnlineEvaluationBacktestRunFoundSchema =
  foundSchemaDefinition;
export type OnlineEvaluationBacktestRunFound = z.infer<
  typeof onlineEvaluationBacktestRunFoundSchema
>;

const rowsInputSchemaDefinition = z
  .object({
    projectId: z.string().min(1),
    backtestId: z.string().min(1),
    only: z.enum(["all", "disagrees"]).default("all"),
    page: z.number().int().min(1).default(1),
  })
  .strict();
export interface OnlineEvaluationBacktestRunRowsInputSchema extends Named<
  typeof rowsInputSchemaDefinition
> {}
export const onlineEvaluationBacktestRunRowsInputSchema: OnlineEvaluationBacktestRunRowsInputSchema =
  rowsInputSchemaDefinition;
export type OnlineEvaluationBacktestRunRowsInput = z.input<
  typeof onlineEvaluationBacktestRunRowsInputSchema
>;

const verdictShape = {
  status: z.enum(["processed", "skipped", "error"]),
  passed: z.boolean().nullable(),
  score: z.number().nullable(),
  label: z.string().nullable(),
};

const rowSchema = z.object({
  /** The dataset row's id, or the trace's. */
  rowId: z.string(),
  conversationId: z.string().nullable(),
  ...verdictShape,
  /** The judge's reasoning, the row's first text cut short, and the expected answer. */
  details: z.string().nullable(),
  excerpt: z.string().nullable(),
  expected: z.string().nullable(),
  /** The verdict the saved evaluation stored for the trace. */
  previous: z.object(verdictShape).nullable(),
  agrees: z.boolean().nullable(),
  costUsd: z.number().nullable(),
});
export type OnlineEvaluationBacktestRunRow = z.infer<typeof rowSchema>;

const rowsSchemaDefinition = z.object({
  rows: z.array(rowSchema),
  hasMore: z.boolean(),
});
export interface OnlineEvaluationBacktestRunRowsSchema extends Named<typeof rowsSchemaDefinition> {}
export const onlineEvaluationBacktestRunRowsSchema: OnlineEvaluationBacktestRunRowsSchema =
  rowsSchemaDefinition;
export type OnlineEvaluationBacktestRunRows = z.infer<typeof onlineEvaluationBacktestRunRowsSchema>;

const stopInputSchemaDefinition = z
  .object({ projectId: z.string().min(1), backtestId: z.string().min(1) })
  .strict();
export interface OnlineEvaluationBacktestRunStopInputSchema extends Named<
  typeof stopInputSchemaDefinition
> {}
export const onlineEvaluationBacktestRunStopInputSchema: OnlineEvaluationBacktestRunStopInputSchema =
  stopInputSchemaDefinition;
export type OnlineEvaluationBacktestRunStopInput = z.infer<
  typeof onlineEvaluationBacktestRunStopInputSchema
>;

const stopRequestedSchemaDefinition = z.object({ requested: z.literal(true) });
export interface OnlineEvaluationBacktestRunStopRequestedSchema extends Named<
  typeof stopRequestedSchemaDefinition
> {}
export const onlineEvaluationBacktestRunStopRequestedSchema: OnlineEvaluationBacktestRunStopRequestedSchema =
  stopRequestedSchemaDefinition;
export type OnlineEvaluationBacktestRunStopRequested = z.infer<
  typeof onlineEvaluationBacktestRunStopRequestedSchema
>;
