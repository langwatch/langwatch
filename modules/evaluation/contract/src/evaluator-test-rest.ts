import type { Named } from "@langwatch/module";
import { z } from "zod";

import {
  evaluatorTestResultSchema,
  ONLINE_EVALUATION_BACKTEST_MAX_ROWS,
} from "./evaluation-trpc.schemas.ts";
import {
  onlineEvaluationRestDatasetBacktestInputSchema,
  onlineEvaluationRestDatasetBacktestResultSchema,
} from "./online-evaluation-test-rest.ts";
import { refuseUnclearSubject } from "./online-evaluation-test-subject.ts";

const judgeShape = onlineEvaluationRestDatasetBacktestInputSchema.shape;
const spentShape = onlineEvaluationRestDatasetBacktestResultSchema.shape;

/** One row a caller typed: its variables, and the answer it expects. */
const evaluatorRestTestRowSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe("Names the row in the answer. Default: its place, from 1."),
    variables: z
      .record(z.string().min(1), z.unknown())
      .describe('What the evaluator reads, by name, e.g. {"input":"...","output":"..."}.'),
    expected: z
      .string()
      .optional()
      .describe("The answer you expect, such as true, false, a label or a score."),
    traceId: z
      .string()
      .min(1)
      .max(200)
      .optional()
      .describe("The trace the row came from: an LLM judge also gets the files of that trace."),
  })
  .strict();

const evaluatorRestTestInputSchemaDefinition = z
  .object({
    evaluatorId: judgeShape.evaluatorId.describe("A saved evaluator."),
    evaluatorLabel: judgeShape.evaluatorLabel,
    evaluatorVersion: judgeShape.evaluatorVersion,
    evaluator: judgeShape.evaluator,
    rows: z
      .array(evaluatorRestTestRowSchema)
      .min(1)
      .max(ONLINE_EVALUATION_BACKTEST_MAX_ROWS)
      .describe("The rows to judge, 1 to 50."),
    limitUsd: judgeShape.limitUsd,
  })
  .strict()
  .superRefine((body, ctx) => {
    refuseUnclearSubject({ body, ctx, needsQuery: false, needsJudge: true });
    const ids = body.rows.map(({ id }, index) => id ?? String(index + 1));
    if (new Set(ids).size < ids.length) {
      ctx.addIssue({ code: "custom", path: ["rows"], message: "Give each row its own id." });
    }
  });
export interface EvaluatorRestTestInputSchema extends Named<
  typeof evaluatorRestTestInputSchemaDefinition
> {}
export const evaluatorRestTestInputSchema: EvaluatorRestTestInputSchema =
  evaluatorRestTestInputSchemaDefinition;
export type EvaluatorRestTestInput = z.infer<typeof evaluatorRestTestInputSchema>;

const evaluatorRestTestResultSchemaDefinition = z.object({
  ...evaluatorTestResultSchema.shape,
  limitUsd: spentShape.limitUsd,
  totalCostUsd: spentShape.totalCostUsd,
  judgeCalls: spentShape.judgeCalls,
  unknownCostCalls: spentShape.unknownCostCalls,
  stoppedAtLimit: spentShape.stoppedAtLimit,
  hasLateCosts: spentShape.hasLateCosts,
  contentHidden: spentShape.contentHidden,
});
export interface EvaluatorRestTestResultSchema extends Named<
  typeof evaluatorRestTestResultSchemaDefinition
> {}
export const evaluatorRestTestResultSchema: EvaluatorRestTestResultSchema =
  evaluatorRestTestResultSchemaDefinition;
export type EvaluatorRestTestResult = z.infer<typeof evaluatorRestTestResultSchema>;
