/**
 * Every `evaluationReviews.*` procedure, declared once: name, kind, request and answer (ADR-281).
 * Spec: modules/evaluation/specs/online-evaluation-review.feature.
 */
import { defineTrpcContract } from "@langwatch/module";

import {
  addReviewExampleInputSchema,
  agreeWithResultInputSchema,
  correctedResultSchema,
  correctResultInputSchema,
  evaluationReviewsInputSchema,
  evaluationReviewsSchema,
  removeReviewExampleInputSchema,
  reviewBatchInputSchema,
  reviewCountsSchema,
  reviewExamplesHeldSchema,
  reviewResultInputSchema,
  reviewResultSchema,
  startedReviewBatchSchema,
} from "./evaluation-review.schemas.ts";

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

  /** The Review tab: the judge's examples, the open batch and the finished ones. */
  .query("getReviews")
  .withInput(evaluationReviewsInputSchema)
  .withOutput(evaluationReviewsSchema)

  /** Samples recent results into a batch, or answers the one already open. */
  .mutation("startBatch")
  .withInput(evaluationReviewsInputSchema)
  .withOutput(startedReviewBatchSchema)

  /** Reviews one result of the open batch as right; a corrected one stays corrected. */
  .mutation("agree")
  .withInput(agreeWithResultInputSchema)
  .withOutput(reviewCountsSchema)

  .mutation("finishBatch")
  .withInput(reviewBatchInputSchema)
  .withOutput(reviewCountsSchema)
  .build();
