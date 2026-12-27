/** Reads one evaluation result as a person corrects it, and keeps the correction (ADR-283). */
import type { AnnotationCorrection } from "@langwatch/annotation-contract";

import { savedWordsOf, takenOffWordsOf } from "../model/evaluation-correction.ts";
import { monitorApi } from "./monitor-api.ts";
import { useResultToReview } from "./use-result-to-review.ts";

export type CorrectionToSave = {
  correction: AnnotationCorrection;
  note: string;
  /**
   * What happens to the judge's examples: it gets this one, loses the one it held, or is left as it
   * is. An example it holds then still follows the correction.
   */
  example: "add" | "remove" | "leave";
};

export function useEvaluationCorrection({
  projectId,
  evaluationId,
  onCorrected,
  onSaved,
}: {
  projectId: string;
  evaluationId: string;
  onCorrected: () => void;
  onSaved: (words: string) => void;
}) {
  const utils = monitorApi.useUtils();
  const { query, result } = useResultToReview({ projectId, evaluationId });
  const addExample = monitorApi.evaluationReviews.addExample.useMutation();
  const removeExample = monitorApi.evaluationReviews.removeExample.useMutation();
  const correct = monitorApi.evaluationReviews.correct.useMutation();
  const monitorId = result?.monitorId ?? null;

  const reread = () => {
    void utils.evaluationReviews.getResult.invalidate();
    void utils.evaluationReviews.getReviews.invalidate();
    void utils.evaluationReviews.getCorrections.invalidate({ projectId });
    void utils.evaluators.listVersions.invalidate({ projectId });
  };
  const changeExample = async (annotationId: string, example: CorrectionToSave["example"]) => {
    if (example === "add") {
      return savedWordsOf(await addExample.mutateAsync({ projectId, annotationId }));
    }
    if (example === "leave" || monitorId === null) return savedWordsOf(null);
    return takenOffWordsOf(await removeExample.mutateAsync({ projectId, monitorId, annotationId }));
  };
  // Awaited, not left to a callback of `mutate`: those are dropped once the form is closed.
  const save = async ({ correction, note, example }: CorrectionToSave) => {
    addExample.reset();
    removeExample.reset();
    try {
      const { annotationId } = await correct.mutateAsync({
        projectId,
        evaluationId,
        correction,
        note,
      });
      reread();
      onCorrected();
      const words = await changeExample(annotationId, example);
      reread();
      onSaved(words);
    } catch {
      // Each mutation keeps its own error, which the form shows.
    }
  };
  return {
    result,
    readError: query.error,
    readAgain: () => void query.refetch(),
    save: (input: CorrectionToSave) => void save(input),
    isSaving: correct.isPending || addExample.isPending || removeExample.isPending,
    /** The correction was not kept. */
    correctError: correct.error,
    /** The correction was kept, but the judge did not get it as an example. */
    addError: addExample.error,
    /** The correction was kept, but the judge still holds it as an example. */
    removeError: removeExample.error,
  };
}
