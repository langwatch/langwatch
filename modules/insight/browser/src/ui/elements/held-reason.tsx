import { Tooltip } from "@langwatch/design-system/tooltip";
import { TriggerAnchor } from "@langwatch/design-system/trigger-anchor";
import type { ReactElement } from "react";

/**
 * Says on hover why a control is greyed. A disabled button takes no pointer events, so the
 * tooltip hangs on an anchor around it; with no reason the control is drawn as it is.
 */
export function HeldReason({
  reason,
  children,
}: {
  reason: string | undefined;
  children: ReactElement;
}) {
  if (reason === undefined) return children;
  return (
    <Tooltip content={reason}>
      <TriggerAnchor>{children}</TriggerAnchor>
    </Tooltip>
  );
}
