/**
 * The grip on a resizable drawer's left edge. It sits as a direct child of the drawer
 * content, which owns the width; see `drawer-width.ts`.
 */
import { Box } from "@chakra-ui/react";
import { useLayoutEffect, useRef, useState } from "react";

import { clampWidth, ResizeHandle } from "../components/layout/resize-handle.tsx";
import type { DrawerWidth } from "./drawer-width.ts";

/**
 * The drawer's width as laid out, which is its default until the reader resizes it, and the
 * width it opened at.
 */
function useRenderedDrawerWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [renderedWidth, setRenderedWidth] = useState<number | null>(null);
  const [openedWidth, setOpenedWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const drawer = ref.current?.parentElement;
    if (!drawer) return undefined;
    const measure = () => {
      const width = Math.round(drawer.getBoundingClientRect().width) || null;
      setRenderedWidth(width);
      setOpenedWidth((opened) => opened ?? width);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(drawer);
    return () => observer.disconnect();
  }, []);
  return { ref, renderedWidth, openedWidth };
}

/**
 * Hidden on a phone, where the drawer is a full-screen sheet. Inset 3px so the whole
 * grip stays inside a drawer that clips its overflow.
 */
export function DrawerResizeEdge({
  width,
  min,
  max,
  fit,
  previewWidth,
  setWidth,
  reset,
}: DrawerWidth) {
  const { ref, renderedWidth, openedWidth } = useRenderedDrawerWidth();
  // A drawer whose default is past 90% of the window must not narrow when asked to widen.
  const dragMax = Math.min(fit, Math.max(max, openedWidth ?? 0));
  const dragging = useRef(false);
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
        value={clampWidth({ width: width ?? renderedWidth ?? min, min, max: dragMax })}
        min={min}
        max={dragMax}
        edge="left"
        // A drag moves the drawer on every step and is remembered once, when it ends.
        onChange={(next) => (dragging.current ? previewWidth(next) : setWidth(next))}
        onDraggingChange={(isDragging) => {
          dragging.current = isDragging;
        }}
        onDragEnd={setWidth}
        onReset={reset}
      />
    </Box>
  );
}
