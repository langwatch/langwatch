/**
 * What a person reads and says when they review what an online evaluation answered: corrections,
 * the examples a judge learns from and review batches.
 * @see dev/docs/adr/283-judge-corrections-and-review-batches.md
 */
import { judgeExampleSchema } from "@langwatch/evaluator-contract";
import type { Named } from "@langwatch/module";
import { z } from "zod";

/** The most results one review batch samples. */
export const REVIEW_BATCH_SIZE = 40;
/** The reviews that finish a batch; a smaller batch needs all of its results reviewed. */
export const REVIEW_BATCH_REQUIRED = 20;
/** How far back a batch samples results. */
export const REVIEW_BATCH_DAYS = 30;
/** The results of the day before that a stronger model judges again, at most. */
export const REJUDGE_RESULTS_PER_DAY = 20;
/** The characters a person's note on a correction may hold. */
export const REVIEW_NOTE_MAX = 2_000;

/** The answer a result gave. */
const reviewedAnswerSchemaDefinition = z.object({
  passed: z.boolean().nullable(),
  score: z.number().nullable(),
  label: z.string().nullable(),
});
export interface ReviewedAnswerSchema extends Named<typeof reviewedAnswerSchemaDefinition> {}
export const reviewedAnswerSchema: ReviewedAnswerSchema = reviewedAnswerSchemaDefinition;
export type ReviewedAnswer = z.infer<typeof reviewedAnswerSchema>;

/**
 * What the result should have been, at least one field, as the annotation that keeps it reads it.
 * Written here because annotation's contract depends on user's, and so on this one.
 */
const reviewCorrectionSchemaDefinition = z
  .object({
    passed: z.boolean().optional(),
    label: z.string().min(1).max(500).optional(),
    score: z.number().optional(),
  })
  .strict()
  .refine(({ passed, label, score }) => [passed, label, score].some((it) => it !== undefined), {
    message: "A correction names the answer the result should have had.",
  });
export interface ReviewCorrectionSchema extends Named<typeof reviewCorrectionSchemaDefinition> {}
export const reviewCorrectionSchema: ReviewCorrectionSchema = reviewCorrectionSchemaDefinition;
export type ReviewCorrection = z.infer<typeof reviewCorrectionSchema>;

/** Which part of the answer a person corrects. */
export const REVIEW_ANSWER_KINDS = ["pass_fail", "category", "score"] as const;
export const reviewAnswerKindSchema = z.enum(REVIEW_ANSWER_KINDS);
export type ReviewAnswerKind = z.infer<typeof reviewAnswerKindSchema>;

const reviewResultInputSchemaDefinition = z.object({
  projectId: z.string(),
  evaluationId: z.string().min(1),
});
export interface ReviewResultInputSchema extends Named<typeof reviewResultInputSchemaDefinition> {}
export const reviewResultInputSchema: ReviewResultInputSchema = reviewResultInputSchemaDefinition;
export type ReviewResultInput = z.infer<typeof reviewResultInputSchema>;

/** Whether a correction of the result can become an example on the judge that gave it. */
const reviewExampleRoomSchemaDefinition = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("available"), held: z.number(), max: z.number() }),
  z.object({ kind: z.literal("full"), max: z.number() }),
  z.object({ kind: z.literal("unavailable") }),
]);
export interface ReviewExampleRoomSchema extends Named<typeof reviewExampleRoomSchemaDefinition> {}
export const reviewExampleRoomSchema: ReviewExampleRoomSchema = reviewExampleRoomSchemaDefinition;
export type ReviewExampleRoom = z.infer<typeof reviewExampleRoomSchema>;

/** One result as a person reviews it. */
const reviewResultSchemaDefinition = z.object({
  evaluationId: z.string(),
  traceId: z.string().nullable(),
  /** The online evaluation that gave it; null for a result of anything else. */
  monitorId: z.string().nullable(),
  answer: reviewedAnswerSchema,
  /** What a correction names; null when the result has no answer to correct. */
  kind: reviewAnswerKindSchema.nullable(),
  /** The labels a category judge can give; empty when any text can be the label. */
  labels: z.array(z.string()),
  /** The scores its judge gives, lowest and highest; null when any number can be the score. */
  range: z.object({ min: z.number(), max: z.number() }).nullable(),
  /** The judge's reasoning; null when there is none or the caller may not read content. */
  reasoning: z.string().nullable(),
  example: reviewExampleRoomSchema,
  /** The caller's own correction of this result. */
  correction: z
    .object({
      annotationId: z.string(),
      correction: reviewCorrectionSchema,
      note: z.string(),
      /** Whether the judge holds it as an example now. */
      isExample: z.boolean(),
    })
    .nullable(),
  /** Another person's correction of it: while it stands, the caller cannot agree. */
  otherCorrection: z
    .object({
      annotationId: z.string(),
      by: z.string().nullable(),
      correction: reviewCorrectionSchema,
      note: z.string(),
    })
    .nullable(),
});
export interface ReviewResultSchema extends Named<typeof reviewResultSchemaDefinition> {}
export const reviewResultSchema: ReviewResultSchema = reviewResultSchemaDefinition;
export type ReviewResult = z.infer<typeof reviewResultSchema>;

const correctResultInputSchemaDefinition = z.object({
  projectId: z.string(),
  evaluationId: z.string().min(1),
  correction: reviewCorrectionSchema,
  note: z.string().trim().max(REVIEW_NOTE_MAX).default(""),
});
export interface CorrectResultInputSchema extends Named<
  typeof correctResultInputSchemaDefinition
> {}
export const correctResultInputSchema: CorrectResultInputSchema =
  correctResultInputSchemaDefinition;
export type CorrectResultInput = z.infer<typeof correctResultInputSchema>;

const correctedResultSchemaDefinition = z.object({ annotationId: z.string() });
export interface CorrectedResultSchema extends Named<typeof correctedResultSchemaDefinition> {}
export const correctedResultSchema: CorrectedResultSchema = correctedResultSchemaDefinition;
export type CorrectedResult = z.infer<typeof correctedResultSchema>;

const addReviewExampleInputSchemaDefinition = z.object({
  projectId: z.string(),
  annotationId: z.string().min(1),
});
export interface AddReviewExampleInputSchema extends Named<
  typeof addReviewExampleInputSchemaDefinition
> {}
export const addReviewExampleInputSchema: AddReviewExampleInputSchema =
  addReviewExampleInputSchemaDefinition;
export type AddReviewExampleInput = z.infer<typeof addReviewExampleInputSchema>;

const removeReviewExampleInputSchemaDefinition = z.object({
  projectId: z.string(),
  monitorId: z.string().min(1),
  annotationId: z.string().min(1),
});
export interface RemoveReviewExampleInputSchema extends Named<
  typeof removeReviewExampleInputSchemaDefinition
> {}
export const removeReviewExampleInputSchema: RemoveReviewExampleInputSchema =
  removeReviewExampleInputSchemaDefinition;
export type RemoveReviewExampleInput = z.infer<typeof removeReviewExampleInputSchema>;

const evaluatorCorrectionsInputSchemaDefinition = z.object({
  projectId: z.string(),
  evaluatorId: z.string().min(1),
});
export interface EvaluatorCorrectionsInputSchema extends Named<
  typeof evaluatorCorrectionsInputSchemaDefinition
> {}
export const evaluatorCorrectionsInputSchema: EvaluatorCorrectionsInputSchema =
  evaluatorCorrectionsInputSchemaDefinition;
export type EvaluatorCorrectionsInput = z.infer<typeof evaluatorCorrectionsInputSchema>;

/** The newest corrections of an evaluator's results, each as the example its judge would keep. */
const evaluatorCorrectionsSchemaDefinition = z.object({
  examples: z.array(judgeExampleSchema),
  /** Whether older corrections were left out, of this evaluator's or before the ones looked at. */
  hasMore: z.boolean(),
});
export interface EvaluatorCorrectionsSchema extends Named<
  typeof evaluatorCorrectionsSchemaDefinition
> {}
export const evaluatorCorrectionsSchema: EvaluatorCorrectionsSchema =
  evaluatorCorrectionsSchemaDefinition;
export type EvaluatorCorrections = z.infer<typeof evaluatorCorrectionsSchema>;

/** The examples the judge holds after a change. */
const reviewExamplesHeldSchemaDefinition = z.object({
  count: z.number(),
  max: z.number(),
  /** The evaluator version that holds them; null when the evaluator has none. */
  version: z.number().nullable(),
  /** The deploy label that keeps the online evaluation on an older version, when one does. */
  heldOnLabel: z.string().nullable(),
});
export interface ReviewExamplesHeldSchema extends Named<
  typeof reviewExamplesHeldSchemaDefinition
> {}
export const reviewExamplesHeldSchema: ReviewExamplesHeldSchema =
  reviewExamplesHeldSchemaDefinition;
export type ReviewExamplesHeld = z.infer<typeof reviewExamplesHeldSchema>;

const evaluationReviewsInputSchemaDefinition = z.object({
  projectId: z.string(),
  monitorId: z.string().min(1),
});
export interface EvaluationReviewsInputSchema extends Named<
  typeof evaluationReviewsInputSchemaDefinition
> {}
export const evaluationReviewsInputSchema: EvaluationReviewsInputSchema =
  evaluationReviewsInputSchemaDefinition;
export type EvaluationReviewsInput = z.infer<typeof evaluationReviewsInputSchema>;

export const REVIEW_OUTCOMES = ["agreed", "corrected"] as const;
export const reviewOutcomeSchema = z.enum(REVIEW_OUTCOMES);
export type ReviewOutcome = z.infer<typeof reviewOutcomeSchema>;

/** A result in a batch, by its ids and the answer it gave; its text is read from the trace. */
const reviewBatchItemSchemaDefinition = z.object({
  evaluationId: z.string(),
  traceId: z.string(),
  passed: z.boolean().nullable(),
  score: z.number().nullable(),
  label: z.string().nullable(),
});
export interface ReviewBatchItemSchema extends Named<typeof reviewBatchItemSchemaDefinition> {}
export const reviewBatchItemSchema: ReviewBatchItemSchema = reviewBatchItemSchemaDefinition;
export type ReviewBatchItem = z.infer<typeof reviewBatchItemSchema>;

const reviewCountsShape = {
  size: z.number(),
  reviewed: z.number(),
  agreed: z.number(),
  corrected: z.number(),
  /** The reviews that finish it; an unreviewed result that no longer exists is not waited for. */
  required: z.number(),
};
const reviewCountsSchemaDefinition = z.object(reviewCountsShape);
export interface ReviewCountsSchema extends Named<typeof reviewCountsSchemaDefinition> {}
export const reviewCountsSchema: ReviewCountsSchema = reviewCountsSchemaDefinition;
export type ReviewCounts = z.infer<typeof reviewCountsSchema>;

const reviewBatchSummarySchemaDefinition = z.object({
  id: z.string(),
  /** The evaluator version it samples; null when the evaluator has none. */
  evaluatorVersion: z.number().nullable(),
  createdAt: z.number(),
  closedAt: z.number().nullable(),
  /** The names of the people who reviewed, the one who started it first. */
  people: z.array(z.string()),
  ...reviewCountsShape,
});
export interface ReviewBatchSummarySchema extends Named<
  typeof reviewBatchSummarySchemaDefinition
> {}
export const reviewBatchSummarySchema: ReviewBatchSummarySchema =
  reviewBatchSummarySchemaDefinition;
export type ReviewBatchSummary = z.infer<typeof reviewBatchSummarySchema>;

const reviewBatchSchemaDefinition = z.object({
  ...reviewBatchSummarySchemaDefinition.shape,
  items: z.array(
    z.object({
      ...reviewBatchItemSchemaDefinition.shape,
      review: z
        .object({
          outcome: reviewOutcomeSchema,
          by: z.string().nullable(),
          /** Whether the caller gave it, who alone may take a correction back by agreeing. */
          isOwn: z.boolean(),
        })
        .nullable(),
      /** Whether it has no review and no longer exists, so it can get none. */
      isGone: z.boolean(),
    }),
  ),
});
export interface ReviewBatchSchema extends Named<typeof reviewBatchSchemaDefinition> {}
export const reviewBatchSchema: ReviewBatchSchema = reviewBatchSchemaDefinition;
export type ReviewBatch = z.infer<typeof reviewBatchSchema>;

/** The Review tab of one online evaluation. */
const evaluationReviewsSchemaDefinition = z.object({
  /** Whether its evaluator is a judge, which alone learns from examples. */
  learns: z.boolean(),
  /** The latest version's examples; without the judged text for a caller who may not read it. */
  examples: z.array(judgeExampleSchema),
  /** The version that holds them, which adding and removing change; null when there is none. */
  examplesVersion: z.number().nullable(),
  /** The version the online evaluation runs. */
  runningVersion: z.number().nullable(),
  /** The deploy label that keeps it on an older version, when one does. */
  heldOnLabel: z.string().nullable(),
  maxExamples: z.number(),
  openBatch: reviewBatchSchema.nullable(),
  /** The finished batches, newest first; the first one is the agreement number shown. */
  finishedBatches: z.array(reviewBatchSummarySchema),
});
export interface EvaluationReviewsSchema extends Named<typeof evaluationReviewsSchemaDefinition> {}
export const evaluationReviewsSchema: EvaluationReviewsSchema = evaluationReviewsSchemaDefinition;
export type EvaluationReviews = z.infer<typeof evaluationReviewsSchema>;

const reviewBatchInputSchemaDefinition = z.object({
  projectId: z.string(),
  batchId: z.string().min(1),
});
export interface ReviewBatchInputSchema extends Named<typeof reviewBatchInputSchemaDefinition> {}
export const reviewBatchInputSchema: ReviewBatchInputSchema = reviewBatchInputSchemaDefinition;
export type ReviewBatchInput = z.infer<typeof reviewBatchInputSchema>;

const agreeWithResultInputSchemaDefinition = z.object({
  projectId: z.string(),
  batchId: z.string().min(1),
  evaluationId: z.string().min(1),
  /** The caller's own correction the page showed, which agreeing deletes; null when it had none. */
  ownCorrectionId: z.string().nullable(),
  /** Another person's correction the page showed: the review keeps it, as theirs. */
  otherCorrectionId: z.string().nullable(),
});
export interface AgreeWithResultInputSchema extends Named<
  typeof agreeWithResultInputSchemaDefinition
> {}
export const agreeWithResultInputSchema: AgreeWithResultInputSchema =
  agreeWithResultInputSchemaDefinition;
export type AgreeWithResultInput = z.infer<typeof agreeWithResultInputSchema>;

const evaluationRejudgeSchemaDefinition = z.object({
  isOn: z.boolean(),
  /** Whether results are judged again as the evaluation is set up now. Off works without it. */
  isOffered: z.boolean(),
  /** The stronger model that judges; null when the project has none set. */
  model: z.string().nullable(),
  resultsPerDay: z.number(),
  /** About what a day costs; null when the price is not known or the caller may not see costs. */
  costPerDayUsd: z.number().nullable(),
  /** The UTC day it last ran, YYYY-MM-DD. */
  lastDay: z.string().nullable(),
  /** Why the last run ended early: a cap or budget, failed calls, no model, or nothing to judge. */
  stoppedBy: z.enum(["budget", "errors", "no_model", "no_results"]).nullable(),
  /** The running version's answers of the last days that were compared, and those the same. */
  compared: z.number(),
  agreed: z.number(),
});
export interface EvaluationRejudgeSchema extends Named<typeof evaluationRejudgeSchemaDefinition> {}
export const evaluationRejudgeSchema: EvaluationRejudgeSchema = evaluationRejudgeSchemaDefinition;
export type EvaluationRejudge = z.infer<typeof evaluationRejudgeSchema>;

/** What the daily checks of one online evaluation's judge found. */
const evaluationChecksSchemaDefinition = z.object({
  /** Whether it is checked each day: it is on, and runs on arriving traces. */
  isChecked: z.boolean(),
  /** The traces with a thumbs down it gave a pass or fail, and those it failed. */
  thumbs: z.object({ day: z.string(), compared: z.number(), agreed: z.number() }).nullable(),
  /** Null when its answers cannot be judged again, unless it is still switched on. */
  rejudge: evaluationRejudgeSchema.nullable(),
});
export interface EvaluationChecksSchema extends Named<typeof evaluationChecksSchemaDefinition> {}
export const evaluationChecksSchema: EvaluationChecksSchema = evaluationChecksSchemaDefinition;
export type EvaluationChecks = z.infer<typeof evaluationChecksSchema>;

const setRejudgeInputSchemaDefinition = z.object({
  projectId: z.string(),
  monitorId: z.string().min(1),
  isOn: z.boolean(),
});
export interface SetRejudgeInputSchema extends Named<typeof setRejudgeInputSchemaDefinition> {}
export const setRejudgeInputSchema: SetRejudgeInputSchema = setRejudgeInputSchemaDefinition;
export type SetRejudgeInput = z.infer<typeof setRejudgeInputSchema>;

const startedReviewBatchSchemaDefinition = z.object({ batchId: z.string(), size: z.number() });
export interface StartedReviewBatchSchema extends Named<
  typeof startedReviewBatchSchemaDefinition
> {}
export const startedReviewBatchSchema: StartedReviewBatchSchema =
  startedReviewBatchSchemaDefinition;
export type StartedReviewBatch = z.infer<typeof startedReviewBatchSchema>;
