/**
 * The grip on a resizable drawer's left edge. It sits as a direct child of the drawer
 * content, which owns the width; see `drawer-width.ts`.
 */
import { Box } from "@chakra-ui/react";
import { useLayoutEffect, useRef, useState } from "react";

import { clampWidth, ResizeHandle } from "../components/layout/resize-handle.tsx";
import type { DrawerWidth } from "./drawer-width.ts";

/** The drawer's width as laid out, which is its default until the reader resizes it. */
function useRenderedDrawerWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [renderedWidth, setRenderedWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const drawer = ref.current?.parentElement;
    if (!drawer) return undefined;
    const measure = () =>
      setRenderedWidth(Math.round(drawer.getBoundingClientRect().width) || null);
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(drawer);
    return () => observer.disconnect();
  }, []);
  return { ref, renderedWidth };
}

/**
 * Hidden on a phone, where the drawer is a full-screen sheet. Inset 3px so the whole
 * grip stays inside a drawer that clips its overflow.
 */
export function DrawerResizeEdge({ width, min, max, setWidth, reset }: DrawerWidth) {
  const { ref, renderedWidth } = useRenderedDrawerWidth();
  return (
    <Box
      ref={ref}
      position="absolute"
      insetY={0}
      left="3px"
      width={0}
      zIndex={3}
      hideBelow="md"
      data-drawer-resize-edge=""
    >
      <ResizeHandle
        label="Resize drawer"
        value={clampWidth({ width: width ?? renderedWidth ?? min, min, max })}
        min={min}
        max={max}
        edge="left"
        onChange={setWidth}
        onReset={reset}
      />
    </Box>
  );
}
