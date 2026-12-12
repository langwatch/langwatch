import { useEffect, useRef } from "react";

/**
 * Tells the cell the popover is closed when this control goes away while it is open. Without it
 * the cell would keep treating Escape as the popover's.
 */
export function useReportClosed({
  isOpen,
  onOpenChange,
}: {
  isOpen: boolean;
  onOpenChange: ((isOpen: boolean) => void) | undefined;
}): void {
  const report = useRef(onOpenChange);
  report.current = onOpenChange;
  useEffect(() => {
    if (!isOpen) return;
    return () => report.current?.(false);
  }, [isOpen]);
}
