/**
 * Sample rows made for an unsaved online evaluation whose query matches no trace yet: one text per
 * variable it reads. They are shown and judged in the editor and never stored as traces.
 * @see modules/evaluation/specs/online-evaluation-sample-rows.feature
 */
import type { Named } from "@langwatch/module";
import { z } from "zod";

/** How many rows one request makes. */
export const ONLINE_EVALUATION_SAMPLE_ROWS = 5;

const onlineEvaluationSampleRowsInputSchemaDefinition = z
  .object({
    projectId: z.string().min(1),
    level: z.enum(["trace", "thread", "conversation", "batch"]),
    /** The variables the evaluation reads, each of which gets a value in every row. */
    variables: z.array(z.string().min(1).max(200)).min(1).max(30),
    /** What the evaluation judges on: a prompt, code or a check's choices. */
    judgedOn: z.string().max(20_000),
    /** The query the variables come from, which says what each one holds. */
    query: z.string().max(20_000),
  })
  .strict();
export interface OnlineEvaluationSampleRowsInputSchema extends Named<
  typeof onlineEvaluationSampleRowsInputSchemaDefinition
> {}
export const onlineEvaluationSampleRowsInputSchema: OnlineEvaluationSampleRowsInputSchema =
  onlineEvaluationSampleRowsInputSchemaDefinition;
export type OnlineEvaluationSampleRowsInput = z.infer<typeof onlineEvaluationSampleRowsInputSchema>;

const onlineEvaluationSampleRowsSchemaDefinition = z.object({
  rows: z.array(
    z.object({ id: z.string().min(1), variables: z.record(z.string(), z.unknown()) }).strict(),
  ),
});
export interface OnlineEvaluationSampleRowsSchema extends Named<
  typeof onlineEvaluationSampleRowsSchemaDefinition
> {}
export const onlineEvaluationSampleRowsSchema: OnlineEvaluationSampleRowsSchema =
  onlineEvaluationSampleRowsSchemaDefinition;
export type OnlineEvaluationSampleRows = z.infer<typeof onlineEvaluationSampleRowsSchema>;
