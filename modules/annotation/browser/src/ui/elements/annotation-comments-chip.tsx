import { type AnnotationWithUser, describeAnnotationRemark } from "@langwatch/annotation-contract";
import { MessageCircle } from "lucide-react";

import { AnnotationHoverChip } from "./annotation-hover-chip.tsx";

export function AnnotationCommentsChip({
  annotations,
  traceId,
}: {
  annotations: AnnotationWithUser[];
  traceId: string;
}) {
  return (
    <AnnotationHoverChip
      annotations={annotations}
      traceId={traceId}
      icon={<MessageCircle size={12} />}
      testId="annotation-comments-chip"
      countLabel={(count) => `${count} ${count === 1 ? "comment" : "comments"}`}
      textOf={describeAnnotationRemark}
    />
  );
}
