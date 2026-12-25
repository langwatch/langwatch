import { useBreakpointValue } from "@langwatch/design-system/primitives";

import { SHELL_SIDEBAR_WIDTH_COMPACT, shellSidebarWidth } from "../model/shell-layout.ts";
import { useSidebarWidthStore } from "./sidebar-width.store.ts";

export interface SidebarLayout {
  isCompactSidebar: boolean;
  /** A wide screen lets the reader collapse the sidebar; a small one is always compact. */
  isSidebarCollapsible: boolean;
  /**
   * Width of the sidebar column, and with it the left edge of the content
   * column. The top bar and the content cap both read it here, so they cannot
   * drift apart.
   */
  menuWidth: string;
}

/** The sidebar as the window and the reader's own choice have it now, whatever the page awaits. */
export function useSidebarLayout(): SidebarLayout {
  const isSmallScreen = useBreakpointValue({ base: true, lg: false }, { fallback: "lg" });
  const rememberedWidth = useSidebarWidthStore((state) => state.rememberedWidth);
  const isCollapsed = useSidebarWidthStore((state) => state.isCollapsed);
  const isSidebarCollapsible = isSmallScreen !== true;
  const isCompactSidebar = !isSidebarCollapsible || isCollapsed;

  return {
    isCompactSidebar,
    isSidebarCollapsible,
    menuWidth: isCompactSidebar
      ? SHELL_SIDEBAR_WIDTH_COMPACT
      : `${shellSidebarWidth({ remembered: rememberedWidth })}px`,
  };
}
