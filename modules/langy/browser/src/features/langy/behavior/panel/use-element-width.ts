import { type RefObject, useEffect, useState } from "react";

/**
 * The element's rendered width in px, following it as it resizes (a label that shows
 * or hides at a breakpoint). Returns `fallback` until the element is mounted and measured.
 */
export function useElementWidth({
  ref,
  active,
  fallback,
}: {
  ref: RefObject<HTMLElement | null>;
  active: boolean;
  fallback: number;
}): number {
  const [width, setWidth] = useState(fallback);

  useEffect(() => {
    const element = ref.current;
    if (!active || !element) return;
    const measure = () => {
      const next = Math.round(element.getBoundingClientRect().width);
      if (next > 0) setWidth(next);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref, active]);

  return width;
}
