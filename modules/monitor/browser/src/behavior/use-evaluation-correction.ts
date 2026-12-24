/** Reads one evaluation result as a person corrects it, and keeps the correction (ADR-283). */
import type { AnnotationCorrection } from "@langwatch/annotation-contract";

import { savedWordsOf } from "../model/evaluation-correction.ts";
import { monitorApi } from "./monitor-api.ts";

export type CorrectionToSave = {
  correction: AnnotationCorrection;
  note: string;
  /** Whether the judge gets it as an example too. */
  teach: boolean;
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
  const result = monitorApi.evaluationReviews.getResult.useQuery({ projectId, evaluationId });
  const addExample = monitorApi.evaluationReviews.addExample.useMutation({
    onSuccess: (held) => {
      void utils.evaluationReviews.getReviews.invalidate();
      onSaved(savedWordsOf(held));
    },
  });
  const correct = monitorApi.evaluationReviews.correct.useMutation();
  return {
    result,
    save: ({ correction, note, teach }: CorrectionToSave) => {
      addExample.reset();
      correct.mutate(
        { projectId, evaluationId, correction, note },
        {
          onSuccess: ({ annotationId }) => {
            void utils.evaluationReviews.getResult.invalidate({ projectId, evaluationId });
            void utils.evaluationReviews.getReviews.invalidate();
            onCorrected();
            if (teach) addExample.mutate({ projectId, annotationId });
            else onSaved(savedWordsOf(null));
          },
        },
      );
    },
    isSaving: correct.isPending || addExample.isPending,
    /** The correction was not kept. */
    correctError: correct.error,
    /** The correction was kept, but the judge did not get it as an example. */
    exampleError: addExample.error,
  };
}
