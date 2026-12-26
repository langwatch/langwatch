/**
 * Keeps a judge's example in line with the correction it was made from (ADR-283): annotation
 * records that one changed or is gone, and evaluation reads it again from its own side.
 * Spec: modules/evaluation/specs/online-evaluation-review.feature
 */
import {
  ANNOTATION_DELETED_EVENT_TYPE,
  ANNOTATION_UPDATED_EVENT_TYPE,
  annotationDeletedEventDataSchema,
  annotationUpdatedEventDataSchema,
} from "@langwatch/annotation-contract";
import {
  defineAggregate,
  defineEventingModule,
  definePipeline,
  type EventingSetup,
  type StaticPipelineDefinition,
} from "@langwatch/eventing";

import type { EvaluationModule } from "../app/evaluation.app.ts";
import type { EvaluationCorrectionService } from "../features/review/services/evaluation-correction.service.ts";
import type { EvaluationRepositories } from "../repositories/evaluation.repositories.ts";

const EVALUATION_CORRECTION_PIPELINE_NAME = "evaluation_correction" as const;

export type EvaluationCorrectionPipeline = StaticPipelineDefinition<never>;

type AnnotationFact = {
  projectId: string;
  annotationId: string;
  anchorKind?: string | null | undefined;
  anchorId?: string | null | undefined;
};

const isOnResult = ({ anchorKind, anchorId }: AnnotationFact): boolean =>
  anchorKind === "evaluation" && Boolean(anchorId);

export function buildEvaluationCorrectionPipeline({
  corrections,
}: {
  corrections: Pick<EvaluationCorrectionService, "followCorrection">;
}): EvaluationCorrectionPipeline {
  // The annotation is read again on delivery, so a repeated or late fact changes nothing more.
  const follow = async (fact: AnnotationFact): Promise<void> => {
    if (!isOnResult(fact) || !fact.anchorId) return;
    const { projectId, annotationId, anchorId: evaluationId } = fact;
    await corrections.followCorrection({ projectId, annotationId, evaluationId });
  };
  const options = { enqueue: { filter: isOnResult } };
  return definePipeline({
    name: EVALUATION_CORRECTION_PIPELINE_NAME,
    // `global`: evaluation appends no events here; it only reacts to annotation's facts.
    aggregate: defineAggregate({ type: "global" }),
  })
    .withEvents([])
    .withPeerSubscriber("evaluationCorrectionUpdated", {
      eventType: ANNOTATION_UPDATED_EVENT_TYPE,
      data: annotationUpdatedEventDataSchema,
      options,
      handle: follow,
    })
    .withPeerSubscriber("evaluationCorrectionDeleted", {
      eventType: ANNOTATION_DELETED_EVENT_TYPE,
      data: annotationDeletedEventDataSchema,
      options,
      handle: follow,
    })
    .build();
}

export const evaluationCorrectionEventing = defineEventingModule({
  pipeline: EVALUATION_CORRECTION_PIPELINE_NAME,
  build: ({ app }: EventingSetup<EvaluationRepositories, EvaluationModule>) =>
    app.correctionPipeline(),
});
