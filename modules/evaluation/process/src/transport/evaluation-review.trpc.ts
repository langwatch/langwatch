/**
 * The server half of `evaluationReviews.*`: a permission and a handler per procedure (ADR-281).
 * A correction is an annotation, so it asks for `annotations:create`; a change to the judge or to
 * a batch asks for `evaluations:update`.
 */
import { defineTrpcRouter, type TrpcRouterDeclaration } from "@langwatch/api/trpc";
import { evaluationReviewTrpc } from "@langwatch/evaluation-contract";
import { moduleApi } from "@langwatch/module";

import type { EvaluationCorrectionService } from "../features/review/services/evaluation-correction.service.ts";
import type { EvaluationReviewBatchService } from "../features/review/services/evaluation-review-batch.service.ts";

/** What the review door reaches: corrections of results, and batches of them. */
export interface EvaluationReviewBrowserApi {
  corrections(): Pick<
    EvaluationCorrectionService,
    "getResult" | "correct" | "addExample" | "removeExample"
  >;
  reviewBatches(): Pick<
    EvaluationReviewBatchService,
    "getReviews" | "startBatch" | "agree" | "finishBatch"
  >;
}

export const EvaluationReviewBrowserApi = moduleApi<EvaluationReviewBrowserApi>()("evaluation");

export const evaluationReviewTrpcTransport: TrpcRouterDeclaration<
  EvaluationReviewBrowserApi,
  typeof evaluationReviewTrpc
> = defineTrpcRouter(EvaluationReviewBrowserApi, evaluationReviewTrpc)
  .procedure("getResult")
  .withPermission(["evaluations:view", "traces:view"])
  .handle(({ app, input, actor }) => app.corrections().getResult(input, { id: actor.id }))

  .procedure("correct")
  .withPermission(["annotations:create", "evaluations:view"])
  .handle(({ app, input, actor }) => app.corrections().correct(input, { id: actor.id }))

  // `traces:view` on top: the judged text is copied onto the judge.
  .procedure("addExample")
  .withPermission(["evaluations:update", "traces:view"])
  .handle(({ app, input, actor }) => app.corrections().addExample(input, { id: actor.id }))

  .procedure("removeExample")
  .withPermission("evaluations:update")
  .handle(({ app, input, actor }) => app.corrections().removeExample(input, { id: actor.id }))

  .procedure("getReviews")
  .withPermission("evaluations:view")
  .handle(({ app, input, actor }) => app.reviewBatches().getReviews(input, { id: actor.id }))

  .procedure("startBatch")
  .withPermission("evaluations:update")
  .handle(({ app, input, actor }) => app.reviewBatches().startBatch(input, { id: actor.id }))

  .procedure("agree")
  .withPermission(["annotations:create", "evaluations:view"])
  .handle(({ app, input, actor }) => app.reviewBatches().agree(input, { id: actor.id }))

  .procedure("finishBatch")
  .withPermission("evaluations:update")
  .handle(({ app, input }) => app.reviewBatches().finishBatch(input))
  .build();
