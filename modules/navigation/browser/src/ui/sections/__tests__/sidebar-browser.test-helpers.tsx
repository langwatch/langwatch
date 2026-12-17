/** What the sidebar's real-browser suites do with the shell: draw, point at and measure it. */

import { ColorModeProvider } from "@langwatch/design-system/color-mode";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { screen } from "@testing-library/react";
import { page, userEvent } from "vitest/browser";

import { useSidebarWidthStore } from "../../../behavior/sidebar-width.store.ts";
import { SidebarTestShell } from "./sidebar-shell.test-helpers.tsx";

export const renderShell = () => renderWithDesignSystem(shell("/demo/traces"));

export function shell(pathname: string) {
  return (
    <ColorModeProvider defaultTheme="light">
      <SidebarTestShell pathname={pathname}>
        {/* Clear of the menu when it slides out over the page. */}
        <button type="button" style={{ marginLeft: 600 }}>
          Page button
        </button>
      </SidebarTestShell>
    </ColorModeProvider>
  );
}

export const drawnWidth = () =>
  screen.getByTestId("product-sidebar").firstElementChild?.getBoundingClientRect().width;
export const pageLeft = () =>
  screen.getByTestId("shell-content-column").getBoundingClientRect().left;
export const focusedName = () =>
  document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent;

export const button = (name: string) => screen.getByRole("button", { name });
export const pointAtThePage = async () => {
  await userEvent.hover(button("Page button"));
};

/** Long enough for the slide, and for any menu's close delay, to have run. */
export const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

/** A wide window and an open sidebar, whatever the test before left. */
export async function openOnAWideScreen() {
  await page.viewport(1280, 800);
  localStorage.removeItem("theme");
  if (useSidebarWidthStore.getState().isCollapsed)
    useSidebarWidthStore.getState().toggleCollapsed();
}

export const drawnColumn = () =>
  screen.getByTestId("product-sidebar").firstElementChild as HTMLElement;
