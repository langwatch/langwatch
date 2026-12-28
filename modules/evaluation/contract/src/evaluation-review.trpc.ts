/**
 * Every `evaluationReviews.*` procedure, declared once: name, kind, request and answer (ADR-283).
 * Spec: modules/evaluation/specs/online-evaluation-review.feature.
 */
import { defineTrpcContract } from "@langwatch/module";

import {
  addReviewExampleInputSchema,
  agreeWithResultInputSchema,
  correctedResultSchema,
  correctResultInputSchema,
  evaluationChecksSchema,
  evaluationReviewsInputSchema,
  evaluationReviewsSchema,
  evaluatorCorrectionsInputSchema,
  evaluatorCorrectionsSchema,
  removeReviewExampleInputSchema,
  reviewBatchInputSchema,
  reviewCountsSchema,
  reviewExamplesHeldSchema,
  reviewResultInputSchema,
  reviewResultSchema,
  setRejudgeInputSchema,
  startedReviewBatchSchema,
} from "./evaluation-review.schemas.ts";

/** Named as text: annotation's contract depends on user's, and so on this one. */
const CORRECTION_CHANGED = [
  { event: "lw.annotation.updated", scope: "projectId" },
  { event: "lw.annotation.deleted", scope: "projectId" },
] as const;

export const evaluationReviewTrpc = defineTrpcContract("evaluationReviews")
  /** One result as the caller reviews it: what can be corrected and their own correction. */
  .query("getResult")
  .withInput(reviewResultInputSchema)
  .withOutput(reviewResultSchema)

  /** Keeps the caller's correction as an annotation on the result; a second one replaces it. */
  .mutation("correct")
  .withInput(correctResultInputSchema)
  .withOutput(correctedResultSchema)

  /** Copies a correction onto the judge as an example, with the text that was judged. */
  .mutation("addExample")
  .withInput(addReviewExampleInputSchema)
  .withOutput(reviewExamplesHeldSchema)

  .mutation("removeExample")
  .withInput(removeReviewExampleInputSchema)
  .withOutput(reviewExamplesHeldSchema)

  /** What people corrected of an evaluator's results, to pick examples from in its editor. */
  .query("getCorrections", {
    invalidatedBy: [{ event: "lw.annotation.created", scope: "projectId" }, ...CORRECTION_CHANGED],
  })
  .withInput(evaluatorCorrectionsInputSchema)
  .withOutput(evaluatorCorrectionsSchema)

  // An example follows its correction in the worker, so these events make the listed ones stale.
  .query("getReviews", { invalidatedBy: CORRECTION_CHANGED })
  .withInput(evaluationReviewsInputSchema)
  .withOutput(evaluationReviewsSchema)

  /** Samples recent results into a batch, or answers the one already open. */
  .mutation("startBatch")
  .withInput(evaluationReviewsInputSchema)
  .withOutput(startedReviewBatchSchema)

  /** Reviews one result of the open batch as right, or keeps another person's correction shown. */
  .mutation("agree")
  .withInput(agreeWithResultInputSchema)
  .withOutput(reviewCountsSchema)

  .mutation("finishBatch")
  .withInput(reviewBatchInputSchema)
  .withOutput(reviewCountsSchema)

  /** What the daily checks found: the users' thumbs down, and a stronger model where it is on. */
  .query("getChecks")
  .withInput(evaluationReviewsInputSchema)
  .withOutput(evaluationChecksSchema)

  /** Switches judging results again on or off; it stays off without a stronger model. */
  .mutation("setRejudge")
  .withInput(setRejudgeInputSchema)
  .withOutput(evaluationChecksSchema)
  .build();
