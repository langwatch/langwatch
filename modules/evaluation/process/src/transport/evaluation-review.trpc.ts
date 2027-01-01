/**
 * The server half of `evaluationReviews.*`: a permission and a handler per procedure (ADR-283).
 * A correction is an annotation, so it asks for `annotations:create`; a change to the judge or to
 * a batch asks for `evaluations:update`.
 */
import { defineTrpcRouter, type TrpcRouterDeclaration } from "@langwatch/api/trpc";
import {
  type AddReviewExampleInput,
  type AgreeWithResultInput,
  type CorrectedResult,
  type CorrectResultInput,
  type EvaluationChecks,
  type EvaluationReviews,
  type EvaluationReviewsInput,
  evaluationReviewTrpc,
  type EvaluatorCorrections,
  type EvaluatorCorrectionsInput,
  type RemoveReviewExampleInput,
  type ReviewBatchInput,
  type ReviewCounts,
  type ReviewExamplesHeld,
  type ReviewResult,
  type ReviewResultInput,
  type SetRejudgeInput,
  type StartedReviewBatch,
} from "@langwatch/evaluation-contract";
import { moduleApi } from "@langwatch/module";

type By = Readonly<{ id: string }>;

/** What the review door reaches: corrections of results, and batches of them. */
export interface EvaluationReviewBrowserApi {
  corrections(): {
    getResult(input: ReviewResultInput, by: By): Promise<ReviewResult>;
    correct(input: CorrectResultInput, by: By): Promise<CorrectedResult>;
    addExample(input: AddReviewExampleInput, by: By): Promise<ReviewExamplesHeld>;
    removeExample(input: RemoveReviewExampleInput, by: By): Promise<ReviewExamplesHeld>;
  };
  correctionLists(): {
    getCorrections(input: EvaluatorCorrectionsInput, by: By): Promise<EvaluatorCorrections>;
  };
  reviewBatches(): {
    getReviews(input: EvaluationReviewsInput, by: By): Promise<EvaluationReviews>;
    startBatch(input: EvaluationReviewsInput, by: By): Promise<StartedReviewBatch>;
    agree(input: AgreeWithResultInput, by: By): Promise<ReviewCounts>;
    finishBatch(input: ReviewBatchInput): Promise<ReviewCounts>;
  };
  dailyChecks(): {
    getChecks(input: EvaluationReviewsInput, by: By): Promise<EvaluationChecks>;
    setRejudge(input: SetRejudgeInput, by: By): Promise<EvaluationChecks>;
  };
}

export const EvaluationReviewBrowserApi = moduleApi<EvaluationReviewBrowserApi>()("evaluation");

export const evaluationReviewTrpcTransport: TrpcRouterDeclaration<
  EvaluationReviewBrowserApi,
  typeof evaluationReviewTrpc
> = defineTrpcRouter(EvaluationReviewBrowserApi, evaluationReviewTrpc)
  // `annotations:view` as well: a correction and its note are an annotation.
  .procedure("getResult")
  .withPermission(["evaluations:view", "traces:view", "annotations:view"])
  .handle(({ app, input, actor }) => app.corrections().getResult(input, { id: actor.id }))

  .procedure("correct")
  .withPermission(["annotations:create", "evaluations:view"])
  .handle(({ app, input, actor }) => app.corrections().correct(input, { id: actor.id }))

  // The judged text and the correction with its note are copied onto the judge.
  .procedure("addExample")
  .withPermission(["evaluations:update", "traces:view", "annotations:view"])
  .handle(({ app, input, actor }) => app.corrections().addExample(input, { id: actor.id }))

  .procedure("removeExample")
  .withPermission("evaluations:update")
  .handle(({ app, input, actor }) => app.corrections().removeExample(input, { id: actor.id }))

  // As `addExample`: what it answers is copied onto the judge, the reviewers' notes included.
  .procedure("getCorrections")
  .withPermission(["evaluations:update", "traces:view", "annotations:view"])
  .handle(({ app, input, actor }) => app.correctionLists().getCorrections(input, { id: actor.id }))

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

  .procedure("getChecks")
  .withPermission("evaluations:view")
  .handle(({ app, input, actor }) => app.dailyChecks().getChecks(input, { id: actor.id }))

  .procedure("setRejudge")
  .withPermission("evaluations:update")
  .handle(({ app, input, actor }) => app.dailyChecks().setRejudge(input, { id: actor.id }))
  .build();
