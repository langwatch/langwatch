import { describeAnnotationCorrection } from "@langwatch/annotation-contract";

import { useIsReadOnlyTrace } from "../../../../../behavior/explorer/context/trace-viewer-context.tsx";
import { useTraceQueryArgs } from "../../../../../behavior/explorer/use-trace-query-args.ts";
import { useTraceHost } from "../../../../../behavior/trace-host.ts";
import { useAnchoredAnnotations } from "../../../../../features/annotation/behavior/use-anchored-annotations.ts";
import { useAnnotationInvalidation } from "../../../use-annotation-invalidation.ts";
import { type EvalEntry, isNoVerdict } from "./utils.ts";

/** A correction as the card reads it: "Corrected by Ann: Fail". */
type CorrectionLine = { id: string; words: string; note: string };

/**
 * What people said about one result, and whether the reader may disagree with it (ADR-283).
 * Spec: modules/trace/specs/trace-evaluation-correction.feature
 */
export function useEvalReview({ eval_ }: { eval_: EvalEntry }) {
  const { projectId, tenantId, traceId } = useTraceQueryArgs();
  const host = useTraceHost();
  const isReadOnly = useIsReadOnlyTrace();
  const annotations = useAnchoredAnnotations();
  const onCorrected = useAnnotationInvalidation({ traceId: traceId ?? "" });

  const { evaluationId } = eval_;
  const corrections = (
    evaluationId ? annotations.commentsAt({ anchorKind: "evaluation", anchorId: evaluationId }) : []
  ).flatMap((annotation): CorrectionLine[] => {
    if (!annotation.correction) return [];
    const by = annotation.user?.name ?? annotation.email;
    const answer = describeAnnotationCorrection(annotation.correction);
    return [
      {
        id: annotation.id,
        words: `Corrected${by ? ` by ${by}` : ""}: ${answer}`,
        note: annotation.comment ?? "",
      },
    ];
  });
  // On an aggregate the result belongs to the member, which its own drawer corrects.
  const canCorrect =
    !isReadOnly && tenantId === null && !isNoVerdict(eval_.status) && !!evaluationId;
  // The form reads the result before it saves, so it needs those permissions too.
  const mayCorrect = (
    ["annotations:create", "annotations:view", "evaluations:view", "traces:view"] as const
  ).every((permission) => host.hasPermission(permission));
  return {
    projectId,
    corrections,
    correctable: canCorrect && mayCorrect ? { evaluationId } : undefined,
    canTeach: host.hasPermission("evaluations:update"),
    onCorrected,
  };
}
