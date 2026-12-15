import { Popover } from "@langwatch/design-system/popover";
import { type ReactNode, useEffect, useState } from "react";

import { useReportClosed } from "./use-report-closed.ts";

/** Open state that tells the cell about every change, and when the control goes away open. */
export function useReportedOpen({
  onOpenChange,
  isHidden = false,
}: {
  onOpenChange: ((isOpen: boolean) => void) | undefined;
  isHidden?: boolean;
}) {
  const [isOpenRaw, setIsOpenRaw] = useState(false);
  const isOpen = isOpenRaw && !isHidden;
  useEffect(() => {
    if (isHidden) setIsOpenRaw(false);
  }, [isHidden]);
  useReportClosed({ isOpen, onOpenChange });
  const setOpen = (open: boolean) => {
    setIsOpenRaw(open);
    onOpenChange?.(open);
  };
  return { isOpen, setOpen };
}

/**
 * Beside the verdict and downwards, so the output being judged, above it, and the next row's
 * thumbs, below it, both stay in reach.
 */
export const FEEDBACK_POSITIONING = {
  placement: "right-start" as const,
  flip: ["left-start" as const, "bottom-end" as const, "top-end" as const],
};

/** The popover frame both feedback controls share: 360 px wide, scrolling when tall. */
export function FeedbackPopoverContent({ children }: { children: ReactNode }) {
  return (
    <Popover.Content
      width="360px"
      maxWidth="calc(100vw - 32px)"
      data-feedback-control
      aria-label="Feedback on this output"
      // React bubbles portal clicks to the table cell, which would select it and trap Tab.
      onClick={(event) => event.stopPropagation()}
    >
      <Popover.Body maxHeight="min(60vh, 420px)" overflowY="auto">
        {children}
      </Popover.Body>
    </Popover.Content>
  );
}
