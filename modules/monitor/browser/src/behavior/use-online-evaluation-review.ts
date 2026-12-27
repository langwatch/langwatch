/** The Review tab's data: its batches and examples, and what a person does with them (ADR-283). */
import type { ReviewResult } from "@langwatch/evaluation-contract";

import { removedWordsOf } from "../model/evaluation-correction.ts";
import { useMonitorHost } from "../model/monitor-host.ts";
import { monitorApi } from "./monitor-api.ts";
import { useResultToReview } from "./use-result-to-review.ts";

export function useOnlineEvaluationReview({
  projectId,
  monitorId,
}: {
  projectId: string;
  monitorId: string;
}) {
  const host = useMonitorHost();
  const utils = monitorApi.useUtils();
  const evaluation = { projectId, monitorId };
  const settled = (fallbackTitle: string) => ({
    onError: (error: unknown) => host.failed({ error, fallbackTitle }),
    // What a result reads as depends on the examples held and on who reviewed it.
    onSettled: () =>
      Promise.all([
        utils.evaluationReviews.getReviews.invalidate(evaluation),
        utils.evaluationReviews.getResult.invalidate(),
        utils.evaluationReviews.getCorrections.invalidate({ projectId }),
        // Taking an example off the judge appends a version of its evaluator.
        utils.evaluators.listVersions.invalidate({ projectId }),
      ]),
  });
  const reviews = monitorApi.evaluationReviews.getReviews.useQuery(evaluation);
  const start = monitorApi.evaluationReviews.startBatch.useMutation(
    settled("Couldn't start a review batch"),
  );
  const agree = monitorApi.evaluationReviews.agree.useMutation(
    settled("Couldn't keep your review"),
  );
  const finish = monitorApi.evaluationReviews.finishBatch.useMutation(
    settled("Couldn't finish the review batch"),
  );
  const remove = monitorApi.evaluationReviews.removeExample.useMutation({
    ...settled("Couldn't remove the example"),
    onSuccess: (held) => {
      const description = removedWordsOf(held);
      if (description) host.succeeded({ title: "Example removed", description });
    },
  });
  return {
    reviews,
    startBatch: () => start.mutate(evaluation),
    isStarting: start.isPending,
    /** Names the corrections shown, so one the person never saw is neither deleted nor kept. */
    agree: ({
      batchId,
      shown: { evaluationId, correction, otherCorrection },
      onDone,
    }: {
      batchId: string;
      shown: ReviewResult;
      onDone: () => void;
    }) =>
      agree.mutate(
        {
          projectId,
          batchId,
          evaluationId,
          ownCorrectionId: correction?.annotationId ?? null,
          otherCorrectionId: otherCorrection?.annotationId ?? null,
        },
        { onSuccess: onDone },
      ),
    isAgreeing: agree.isPending,
    finishBatch: (batchId: string) => finish.mutate({ projectId, batchId }),
    isFinishing: finish.isPending,
    removeExample: (annotationId: string) => remove.mutate({ ...evaluation, annotationId }),
    isRemoving: remove.isPending,
  };
}

/** What one result judged and why it answered so, read when a person opens it to review. */
export function useReviewedResult({
  projectId,
  evaluationId,
}: {
  projectId: string;
  evaluationId: string;
}) {
  const input = { projectId, evaluationId };
  const canReadReview = useMonitorHost().hasPermission("annotations:view");
  const { query, result } = useResultToReview({ ...input, enabled: canReadReview });
  const inputs = monitorApi.evaluations.getEvaluationInputs.useQuery(input);
  return {
    result,
    /** Whether the person may read what others said of it, which reviewing it needs. */
    canReadReview,
    inputs: inputs.data ?? undefined,
    isReading: !query.error && !inputs.error && ((canReadReview && !result) || inputs.isLoading),
    error: query.error ?? inputs.error,
    readAgain: () => {
      if (canReadReview) void query.refetch();
      void inputs.refetch();
    },
  };
}
