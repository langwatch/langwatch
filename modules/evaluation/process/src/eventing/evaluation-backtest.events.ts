/**
 * What a background backtest of an unsaved online evaluation records (ADR-281): the draft and the
 * picks once, then ids and verdicts per page. No event holds a row's text or a judge's reasoning.
 * @see modules/evaluation/specs/online-evaluation-backtest-run.feature
 */
import { onlineEvaluationBacktestInputSchema } from "@langwatch/evaluation-contract";
import { EventSchema } from "@langwatch/eventing";
import { z } from "zod";

export const EVALUATION_BACKTEST_PIPELINE_NAME = "evaluation_backtest" as const;
export const EVALUATION_BACKTEST_AGGREGATE_TYPE = "evaluation_backtest" as const;
export const EVALUATION_BACKTEST_EVENT_VERSION = "2026-12-24" as const;
export const EVALUATION_BACKTEST_EVENT_TYPES = {
  STARTED: "lw.evaluation.backtest.started",
  PAGE_JUDGED: "lw.evaluation.backtest.page_judged",
  STOP_REQUESTED: "lw.evaluation.backtest.stop_requested",
  FINISHED: "lw.evaluation.backtest.finished",
} as const;

const draftInputShape = onlineEvaluationBacktestInputSchema.shape;

/** What a run judges, fixed when it starts: a page is found again from this alone. */
export const evaluationBacktestDefinitionSchema = z.object({
  draft: draftInputShape.draft,
  source: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("dataset"),
      datasetId: z.string(),
      columns: z.record(z.string(), z.string()),
      expectedColumn: z.string().nullable(),
    }),
    z.object({
      kind: z.literal("traces"),
      /** The window the start read, as two instants. */
      window: z.object({ from: z.string(), to: z.string() }),
      picks: z.array(z.object({ traceId: z.string(), conversationId: z.string().optional() })),
    }),
  ]),
});
export type EvaluationBacktestDefinition = z.infer<typeof evaluationBacktestDefinitionSchema>;

export const evaluationBacktestStartedDataSchema = z.object({
  backtestId: z.string(),
  definition: evaluationBacktestDefinitionSchema,
  /** The saved evaluation being edited; null for a new one. */
  monitorId: z.string().nullable(),
  userId: z.string(),
  total: z.number().int().positive(),
  pages: z.number().int().positive(),
});
export type EvaluationBacktestStarted = z.infer<typeof evaluationBacktestStartedDataSchema>;

export const evaluationBacktestPageJudgedDataSchema = z.object({
  backtestId: z.string(),
  page: z.number().int().positive(),
  rows: z.array(
    z.object({
      rowId: z.string(),
      status: z.enum(["processed", "skipped", "error"]),
      passed: z.boolean().nullable(),
      score: z.number().nullable(),
      agrees: z.boolean().nullable(),
      costUsd: z.number().nullable(),
    }),
  ),
  /** Whether a call of the page may have cost money the rows do not show. */
  hasLateCosts: z.boolean(),
});
export type EvaluationBacktestPageJudged = z.infer<typeof evaluationBacktestPageJudgedDataSchema>;

export const evaluationBacktestStopRequestedDataSchema = z.object({ backtestId: z.string() });
export type EvaluationBacktestStopRequested = z.infer<
  typeof evaluationBacktestStopRequestedDataSchema
>;

export const evaluationBacktestSpentBudgetSchema = z.object({
  name: z.string(),
  resumesAt: z.string().nullable(),
});
export type EvaluationBacktestSpentBudget = z.infer<typeof evaluationBacktestSpentBudgetSchema>;

export const evaluationBacktestFinishedDataSchema = z.object({
  backtestId: z.string(),
  outcome: z.enum(["finished", "stopped", "failed"]),
  /** The budget that ended a stopped run; null when a member stopped it. */
  spentBudget: evaluationBacktestSpentBudgetSchema.nullable(),
  /** Why a failed run ended, as an error code. */
  errorCode: z.string().nullable(),
});
export type EvaluationBacktestFinished = z.infer<typeof evaluationBacktestFinishedDataSchema>;

const version = z.literal(EVALUATION_BACKTEST_EVENT_VERSION);
export const evaluationBacktestStartedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(EVALUATION_BACKTEST_EVENT_TYPES.STARTED),
  version,
  data: evaluationBacktestStartedDataSchema,
});
export const evaluationBacktestPageJudgedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(EVALUATION_BACKTEST_EVENT_TYPES.PAGE_JUDGED),
  version,
  data: evaluationBacktestPageJudgedDataSchema,
});
export const evaluationBacktestStopRequestedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(EVALUATION_BACKTEST_EVENT_TYPES.STOP_REQUESTED),
  version,
  data: evaluationBacktestStopRequestedDataSchema,
});
export const evaluationBacktestFinishedEventSchema = z.object({
  ...EventSchema.shape,
  type: z.literal(EVALUATION_BACKTEST_EVENT_TYPES.FINISHED),
  version,
  data: evaluationBacktestFinishedDataSchema,
});

export type EvaluationBacktestEvent =
  | z.infer<typeof evaluationBacktestStartedEventSchema>
  | z.infer<typeof evaluationBacktestPageJudgedEventSchema>
  | z.infer<typeof evaluationBacktestStopRequestedEventSchema>
  | z.infer<typeof evaluationBacktestFinishedEventSchema>;
