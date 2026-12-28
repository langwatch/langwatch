import { useRef } from "react";

/**
 * Where focus goes when a popover closes: back to its control, except when the person moved focus
 * to another control themselves, which keeps it.
 */
export function useFocusReturn(target: () => HTMLElement | null | undefined): {
  /** Marks the next close as caused by focus moving elsewhere. */
  leftByFocus: () => void;
  restore: () => void;
} {
  const isLeft = useRef(false);
  return {
    leftByFocus: () => {
      isLeft.current = true;
    },
    restore: () => {
      const wasLeft = isLeft.current;
      isLeft.current = false;
      if (!wasLeft) target()?.focus();
    },
  };
}
