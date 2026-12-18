import { HStack } from "@langwatch/design-system/primitives";

import { useResultFeedbackHandle } from "../../../behavior/result-feedback-context.ts";
import { feedbackOfCell } from "../../../model/result-feedback.ts";
import { FeedbackMarker } from "../../elements/result-feedback/feedback-marker.tsx";
import { FeedbackThumbs } from "../../elements/result-feedback/feedback-thumbs.tsx";
import type { RenderResultFeedback } from "../batch-results/presentation.tsx";

/** Two thumbs and the marker: kept from the start, so rating never narrows the other columns. */
const FEEDBACK_WIDTH = "100px";

/** A results cell's thumbs and marker, read from the enclosing run's verdicts. */
const ResultsCellFeedback: RenderResultFeedback = ({
  rowIndex,
  targetOutput,
  isRatable,
  onOpenChange,
}) => {
  const handle = useResultFeedbackHandle();
  if (!handle || !targetOutput.hasOwnResult) return null;
  const cell = { rowIndex, targetId: targetOutput.targetId, traceId: targetOutput.traceId };
  const entries = feedbackOfCell({ index: handle.index, cell });
  const onRate = ({
    verdict,
    comment,
    category,
  }: {
    verdict: "up" | "down";
    comment: string | undefined;
    category?: string | undefined;
  }) => handle.rate({ cell, verdict, comment, category });
  const onRemove = (entry: Parameters<typeof handle.remove>[0]) => void handle.remove(entry);

  const parts = {
    targetId: targetOutput.targetId,
    entries,
    categories: handle.categories,
    onRate,
    onRemove,
    onOpenChange,
  };
  const hasThumbs = handle.mayRate && isRatable;
  return (
    <HStack
      // A changed output unmounts the old controls, so a typed comment stays with its output.
      key={`${rowIndex}:${targetOutput.targetId}:${targetOutput.traceId ?? ""}`}
      gap={0}
      _empty={{ display: "none" }}
      minWidth={FEEDBACK_WIDTH}
    >
      {hasThumbs && <FeedbackThumbs {...parts} />}
      <FeedbackMarker {...parts} mayRate={handle.mayRate} isBesideThumbs={hasThumbs} />
    </HStack>
  );
};

/** The results table's feedback slot, like its trace peek. */
export const renderResultFeedback: RenderResultFeedback = (input) => (
  <ResultsCellFeedback {...input} />
);
