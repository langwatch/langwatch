/**
 * The collapsed sidebar with a real keyboard: tab order and focus, which jsdom cannot answer.
 * Spec: modules/navigation/specs/product-sidebars.feature
 */

import { screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import { useSidebarWidthStore } from "../../../behavior/sidebar-width.store.ts";
import {
  button,
  drawnWidth,
  focusedName,
  openOnAWideScreen,
  pageLeft,
  pointAtThePage,
  renderShell,
  settle,
} from "./sidebar-browser.test-helpers.tsx";
import { leaveTheShell } from "./sidebar-shell.test-helpers.tsx";

beforeEach(openOnAWideScreen);

afterEach(leaveTheShell);

describe("the collapsed sidebar from the keyboard", () => {
  describe("when the reader uses the keyboard", () => {
    /** @scenario The collapsed sidebar works from the keyboard */
    it("comes out on focus, keeps the reader's place both ways, and goes back when they leave", async () => {
      renderShell();
      await pointAtThePage();
      button("Page button").focus();
      await userEvent.keyboard("{Shift>}{Tab}{Tab}{/Shift}");
      expect(focusedName()).toBe("Collapse menu");
      await userEvent.keyboard("{Enter}");
      await waitFor(() => expect(drawnWidth()).toBe(56));
      expect(focusedName()).toBe("Expand menu");

      await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
      await waitFor(() => expect(drawnWidth()).toBe(212));
      expect(document.activeElement).toHaveAttribute("name", "theme");
      await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
      expect(focusedName()).toBe("Support");
      expect(screen.getByText("Trace Explorer")).toBeVisible();
      expect(pageLeft()).toBe(56);
      await userEvent.keyboard("{Tab}");
      expect(document.activeElement).toHaveAttribute("name", "theme");
      await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
      expect(focusedName()).toBe("Support");

      await userEvent.keyboard("{Tab}{Tab}{Tab}");
      expect(focusedName()).toBe("Page button");
      await waitFor(() => expect(drawnWidth()).toBe(56));
    });

    /** @scenario The collapsed sidebar works from the keyboard */
    it("collapses at once after it was opened with the keyboard still inside", async () => {
      useSidebarWidthStore.getState().toggleCollapsed();
      renderShell();
      await pointAtThePage();
      button("Page button").focus();
      await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
      expect(focusedName()).toBe("Expand menu");
      await waitFor(() => expect(drawnWidth()).toBe(212));

      await userEvent.keyboard("{Enter}");
      await waitFor(() => expect(pageLeft()).toBe(212));
      await userEvent.keyboard("{Enter}");

      await waitFor(() => expect(drawnWidth()).toBe(56));
      expect(focusedName()).toBe("Expand menu");
    });
  });

  describe("when the reader puts the menu away from the theme control", () => {
    beforeEach(async () => {
      useSidebarWidthStore.getState().toggleCollapsed();
      renderShell();
      await pointAtThePage();
      button("Page button").focus();
      await userEvent.keyboard("{Shift>}{Tab}{Tab}{/Shift}");
      await settle();
    });

    /** @scenario The collapsed sidebar works from the keyboard */
    it("stays at the icons after Escape until the focus leaves", async () => {
      expect(drawnWidth()).toBe(212);
      expect(document.activeElement).toHaveAttribute("name", "theme");

      await userEvent.keyboard("{Escape}");
      await settle();
      expect(drawnWidth()).toBe(56);
      expect(focusedName()).toMatch(/^Current theme/);
      await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
      await settle();
      expect(focusedName()).toBe("Support");
      expect(drawnWidth()).toBe(56);

      await userEvent.keyboard("{Tab}{Tab}{Tab}");
      expect(focusedName()).toBe("Page button");
      await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
      await waitFor(() => expect(drawnWidth()).toBe(212));
    });

    /** @scenario "Cmd/Ctrl+B collapses and opens the sidebar" */
    it("stays at the icons after the shortcut", async () => {
      await userEvent.keyboard("{Control>}b{/Control}");
      await waitFor(() => expect(pageLeft()).toBe(212));
      expect(document.activeElement).toHaveAttribute("name", "theme");

      await userEvent.keyboard("{Control>}b{/Control}");

      await settle();
      expect(drawnWidth()).toBe(56);
      expect(focusedName()).toMatch(/^Current theme/);
    });
  });

  describe("when the reader uses the shortcut from the page", () => {
    /** @scenario "Cmd/Ctrl+B collapses and opens the sidebar" */
    it("leaves the menu ready to come out on the first tab into it", async () => {
      renderShell();
      await pointAtThePage();
      button("Page button").focus();
      await userEvent.keyboard("{Control>}b{/Control}");
      await waitFor(() => expect(pageLeft()).toBe(56));

      await userEvent.keyboard("{Shift>}{Tab}{/Shift}");

      expect(focusedName()).toBe("Expand menu");
      await waitFor(() => expect(drawnWidth()).toBe(212));
    });
  });

  describe("when the reader presses Escape", () => {
    beforeEach(async () => {
      useSidebarWidthStore.getState().toggleCollapsed();
      renderShell();
      await pointAtThePage();
      button("Page button").focus();
      await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
      await settle();
    });

    /** @scenario The collapsed sidebar works from the keyboard */
    it("goes back to the icons though the pointer rests on the menu, and comes out again", async () => {
      await userEvent.keyboard("{Shift>}{Tab}{Tab}{/Shift}");
      expect(focusedName()).toBe("Support");
      await userEvent.hover(screen.getByRole("link", { name: "Trace Explorer" }), {
        position: { x: 15, y: 14 },
      });

      await userEvent.keyboard("{Escape}");
      await waitFor(() => expect(drawnWidth()).toBe(56));
      await settle();
      expect(drawnWidth()).toBe(56);

      await pointAtThePage();
      await userEvent.hover(screen.getByRole("link", { name: "Trace Explorer" }), {
        position: { x: 15, y: 14 },
      });
      await waitFor(() => expect(drawnWidth()).toBe(212));
    });

    /** @scenario The collapsed sidebar works from the keyboard */
    it("closes the Support menu first and the sidebar next", async () => {
      await userEvent.keyboard("{Shift>}{Tab}{Tab}{/Shift}");
      await userEvent.keyboard("{Enter}");
      await screen.findByRole("menuitem", { name: "Documentation" });
      const widths: (number | undefined)[] = [];
      const watch = new ResizeObserver(() => widths.push(drawnWidth()));
      watch.observe(screen.getByTestId("product-sidebar").firstElementChild as Element);

      await userEvent.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("menuitem")).toBeNull());
      await settle();
      watch.disconnect();
      expect(focusedName()).toBe("Support");
      expect(new Set(widths)).toEqual(new Set([212]));

      await userEvent.keyboard("{Escape}");
      await waitFor(() => expect(drawnWidth()).toBe(56));
    });

    /** @scenario The collapsed sidebar works from the keyboard */
    it("closes the button's hint first and the sidebar next", async () => {
      expect(drawnWidth()).toBe(212);
      await screen.findByRole("tooltip");

      await userEvent.keyboard("{Escape}");
      await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
      await settle();
      expect(drawnWidth()).toBe(212);

      await userEvent.keyboard("{Escape}");
      await waitFor(() => expect(drawnWidth()).toBe(56));
    });
  });

  describe("when a small screen's column takes the keyboard's focus", () => {
    /** @scenario Small screens keep their own column whatever I chose */
    it("keeps to its icons, tabbed into or narrowed to", async () => {
      renderShell();
      await pointAtThePage();
      button("Page button").focus();
      await userEvent.keyboard("{Shift>}{Tab}{Tab}{/Shift}");
      expect(focusedName()).toBe("Collapse menu");
      await userEvent.keyboard("{Shift>}{Tab}{Tab}{/Shift}");
      expect(focusedName()).toBe("Support");

      await page.viewport(900, 800);

      await waitFor(() => expect(drawnWidth()).toBe(56));
      await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
      expect(focusedName()).toBe("Settings");
      await settle();
      expect(drawnWidth()).toBe(56);
    });

    /** @scenario Small screens keep their own column whatever I chose */
    it("goes back to its icons when the window narrows while the keyboard has the menu out", async () => {
      useSidebarWidthStore.getState().toggleCollapsed();
      renderShell();
      await pointAtThePage();
      button("Page button").focus();
      await userEvent.keyboard("{Shift>}{Tab}{/Shift}{Shift>}{Tab}{Tab}{/Shift}");
      expect(focusedName()).toBe("Support");
      await waitFor(() => expect(drawnWidth()).toBe(212));

      await page.viewport(900, 800);

      await waitFor(() => expect(drawnWidth()).toBe(56));
    });

    /** @scenario Small screens keep their own column whatever I chose */
    it("leaves the pointed-at menu out on Escape, as it always did", async () => {
      await page.viewport(900, 800);
      renderShell();
      await pointAtThePage();
      await userEvent.hover(button("Quick Search"));
      await waitFor(() => expect(drawnWidth()).toBe(212));
      button("Quick Search").focus();

      await userEvent.keyboard("{Escape}");

      await settle();
      expect(drawnWidth()).toBe(212);
    });
  });
});
