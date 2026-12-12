import { useResultFeedbackHandle } from "../../../behavior/result-feedback-context.ts";
import { feedbackOfCell } from "../../../model/result-feedback.ts";
import { FeedbackMarker } from "../../elements/result-feedback/feedback-marker.tsx";
import { FeedbackThumbs } from "../../elements/result-feedback/feedback-thumbs.tsx";
import type { RenderResultFeedback } from "../batch-results/presentation.tsx";

/** A results cell's thumbs or marker, read from the enclosing run's verdicts. */
const ResultsCellFeedback: RenderResultFeedback = ({
  part,
  rowIndex,
  targetOutput,
  isRatable,
  onOpenChange,
}) => {
  const handle = useResultFeedbackHandle();
  if (!handle || !targetOutput.hasOwnResult) return null;
  const cell = { rowIndex, targetId: targetOutput.targetId, traceId: targetOutput.traceId };
  const entries = feedbackOfCell({ index: handle.index, cell });
  const onRate = ({ verdict, comment }: { verdict: "up" | "down"; comment: string | undefined }) =>
    void handle.rate({ cell, verdict, comment });
  const onRemove = (entry: Parameters<typeof handle.remove>[0]) => void handle.remove(entry);

  if (part === "marker") {
    return (
      <FeedbackMarker
        targetId={targetOutput.targetId}
        entries={entries}
        mayRate={handle.mayRate}
        onRate={onRate}
        onRemove={onRemove}
        onOpenChange={onOpenChange}
      />
    );
  }
  if (!handle.mayRate || !isRatable) return null;
  return (
    <FeedbackThumbs
      targetId={targetOutput.targetId}
      entries={entries}
      onRate={onRate}
      onRemove={onRemove}
      onOpenChange={onOpenChange}
    />
  );
};

/** The results table's feedback slot, like its trace peek. */
export const renderResultFeedback: RenderResultFeedback = (input) => (
  <ResultsCellFeedback {...input} />
);
