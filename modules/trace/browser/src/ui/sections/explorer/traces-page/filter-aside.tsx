import { Box, useBreakpointValue } from "@langwatch/design-system/primitives";
import React from "react";

import { usePreviewTracesActive } from "../../../../behavior/explorer/onboarding/use-preview-traces-active.ts";
import { useProjectHasTraces } from "../../../../behavior/explorer/use-project-has-traces.ts";
import { useUIStore } from "../../../../behavior/ui.store.ts";
import { SidebarResizeHandle } from "../../../elements/explorer/filter-sidebar/sidebar-resize-handle.tsx";
import { FilterSidebar } from "../filter-sidebar/filter-sidebar.tsx";

const SIDEBAR_WIDTH_EXPANDED = 220;
const SIDEBAR_WIDTH_MAX = 640;
// Minimum width the operator can drag the sidebar to before we accept
// it as "intended to keep visible." Below this, an inward drag commits
// a full collapse instead of an awkward sliver. Kept low (40px) so a
// short accidental drag doesn't snap the sidebar shut — operators who
// actually want it gone have to drag clearly into the trace table.
const SIDEBAR_COLLAPSE_THRESHOLD = 40;

export const DIMMED_PROPS = {
  opacity: 0.45,
  pointerEvents: "none" as const,
  "aria-disabled": true,
  // `inert` keeps focus, hover, and pointer interactions out of the chrome while the
  // empty-state body is what the user should be touching. React types lag the DOM
  // property, so we widen via a record cast at the call sites that compose this object.
  inert: "",
};

/** The Explorer's filter sidebar as the page and the trace picker place it beside the table. */
export const FilterAside: React.FC<{
  dimmed?: boolean;
}> = React.memo(({ dimmed = false }) => {
  const persistedCollapsed = useUIStore((s) => s.sidebarCollapsed);
  const persistedWidth = useUIStore((s) => s.sidebarWidth);
  const mobileExpandedOverride = useUIStore((s) => s.mobileExpandedOverride);
  const setSidebarWidth = useUIStore((s) => s.setSidebarWidth);
  const persistSidebarLayout = useUIStore((s) => s.persistSidebarLayout);
  const setSidebarCollapsed = useUIStore((s) => s.setSidebarCollapsed);
  const { hasAnyTraces } = useProjectHasTraces();
  const isSamplePreview = usePreviewTracesActive();
  // Below `md` the expanded sidebar steals 240px+ from a 390px-wide viewport, leaving
  // the actual trace table unreadable.
  const forceCollapsedSmallScreen = useBreakpointValue(
    { base: true, md: false },
    { fallback: "md" },
  );
  const collapsed = forceCollapsedSmallScreen ? !mobileExpandedOverride : persistedCollapsed;
  // When the operator collapses the sidebar we drop the aside from the
  // DOM entirely — no narrow rail, no icon strip. The "expand" affordance
  // lives in the table footer (see `Pagination`) so the page is one
  // continuous slab while collapsed, with one button to bring it back.
  if (collapsed) return null;

  // No real traces yet — the discover endpoint won't return any field descriptors, so
  // the filter facets have nothing to show.
  if (hasAnyTraces === false && !isSamplePreview) return null;

  // User-set width wins when present, else the fixed default.
  const expandedWidth = persistedWidth
    ? Math.max(persistedWidth, SIDEBAR_WIDTH_EXPANDED)
    : SIDEBAR_WIDTH_EXPANDED;

  // Don't show the resize handle on mobile (forced-collapsed) or while
  // the empty-state dim is active — neither surface supports a drag-out.
  const showResizeHandle = !forceCollapsedSmallScreen && !dimmed;

  return (
    <Box
      as="aside"
      aria-label="Trace filters"
      position="relative"
      flexShrink={0}
      // `height="full"` chains the height constraint from the outer tour-target wrapper
      // through the aside into FilterSidebar's inner `overflowY="auto"` VStack.
      height="full"
      width={`${expandedWidth}px`}
      transition="width 0.15s ease"
      overflow="hidden"
      {...(dimmed ? (DIMMED_PROPS as Record<string, unknown>) : {})}
    >
      <FilterSidebar />
      {showResizeHandle && (
        <SidebarResizeHandle
          currentWidth={expandedWidth}
          collapseBelow={SIDEBAR_COLLAPSE_THRESHOLD}
          max={SIDEBAR_WIDTH_MAX}
          onResize={setSidebarWidth}
          onResizeEnd={persistSidebarLayout}
          onCollapse={() => setSidebarCollapsed(true)}
        />
      )}
    </Box>
  );
});
FilterAside.displayName = "FilterAside";
