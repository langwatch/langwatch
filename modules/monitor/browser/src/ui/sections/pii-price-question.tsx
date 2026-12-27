/**
 * The PII price dialog as monitor lends it to the evaluator drawer, which saves on a yes.
 * @see modules/monitor/specs/monitor-pii-switched-on.feature
 */
import type { PiiPriceQuestionProps } from "@langwatch/monitor-client";

import { PiiPriceDialog } from "./pii-price-dialog.tsx";

export function PiiPriceQuestion({ projectId, onConfirm, onClose }: PiiPriceQuestionProps) {
  return (
    <PiiPriceDialog
      projectId={projectId}
      asked={{ pending: { run: onConfirm }, confirm: onConfirm, close: onClose }}
    />
  );
}
