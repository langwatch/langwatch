/**
 * Puts focus back on the control that opened a box once the box closes, so a keyboard user is
 * not dropped to the page top when the focused box unmounts. Only closes marked with
 * `returnFocus` move focus; a close nobody asked for (a renewal) leaves focus alone.
 */

import { type RefObject, useEffect, useRef } from "react";

export function useInsightReturnFocus<T extends HTMLElement>({
  open,
}: {
  open: boolean;
}): { targetRef: RefObject<T | null>; returnFocus: () => void } {
  const targetRef = useRef<T>(null);
  const pendingRef = useRef(false);

  useEffect(() => {
    if (open || !pendingRef.current) return;
    pendingRef.current = false;
    targetRef.current?.focus();
  }, [open]);

  return {
    targetRef,
    returnFocus: () => {
      pendingRef.current = true;
    },
  };
}
