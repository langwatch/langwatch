/**
 * The PII price dialog as monitor lends it to the evaluator drawer, which saves on a yes.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import type { PiiPriceQuestionProps } from "@langwatch/monitor-client";
import { useEffect, useRef } from "react";

import { useLabelFollowers } from "../../behavior/use-label-followers.ts";
import { PiiPriceDialog } from "./pii-price-dialog.tsx";

export function PiiPriceQuestion({ movedLabels, ...question }: PiiPriceQuestionProps) {
  if (!movedLabels) return <Question {...question} />;
  return <LabelMoveQuestion {...question} movedLabels={movedLabels} />;
}

/** A label that is followed by no check starts none, so moving it goes ahead for every member. */
function LabelMoveQuestion({
  movedLabels,
  ...question
}: PiiPriceQuestionProps & Required<Pick<PiiPriceQuestionProps, "movedLabels">>) {
  const { projectId, onConfirm } = question;
  const followers = useLabelFollowers({ projectId, ...movedLabels });
  const hasMoved = useRef(false);
  useEffect(() => {
    if (followers !== "none" || hasMoved.current) return;
    hasMoved.current = true;
    onConfirm({});
  }, [followers, onConfirm]);

  if (followers === "loading" || followers === "none") return null;
  return <Question {...question} />;
}

function Question({
  projectId,
  offersOff,
  onConfirm,
  onClose,
}: Omit<PiiPriceQuestionProps, "movedLabels">) {
  return (
    <PiiPriceDialog
      projectId={projectId}
      asked={{ pending: { run: onConfirm, offersOff }, confirm: onConfirm, close: onClose }}
    />
  );
}
