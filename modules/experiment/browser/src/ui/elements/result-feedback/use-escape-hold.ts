import { useEffect, useRef, useState } from "react";

/**
 * True while a feedback popover is open, and for one tick after an Escape closed it. That Escape
 * is still travelling to the document, where the cell's own Escape listener would otherwise see
 * the popover as gone and close the expanded cell too. Any other way of closing frees it at once.
 */
export function useEscapeHold(isFeedbackOpen: boolean): boolean {
  const [isHeld, setIsHeld] = useState(isFeedbackOpen);
  const isEscaping = useRef(false);
  useEffect(() => {
    if (!isFeedbackOpen) return;
    setIsHeld(true);
    const mark = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      isEscaping.current = true;
      setTimeout(() => {
        isEscaping.current = false;
      }, 0);
    };
    document.addEventListener("keydown", mark, true);
    return () => document.removeEventListener("keydown", mark, true);
  }, [isFeedbackOpen]);
  useEffect(() => {
    if (isFeedbackOpen) return;
    if (!isEscaping.current) {
      setIsHeld(false);
      return;
    }
    const timer = setTimeout(() => setIsHeld(false), 0);
    return () => clearTimeout(timer);
  }, [isFeedbackOpen]);
  return isFeedbackOpen || isHeld;
}
