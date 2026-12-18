/// <reference types="@vitest/browser-playwright" />
/**
 * The collapsed sidebar with a real pointer and layout, which jsdom cannot answer.
 * Spec: modules/navigation/specs/product-sidebars.feature
 */

import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";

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
  shell,
} from "./sidebar-browser.test-helpers.tsx";
import { leaveTheShell } from "./sidebar-shell.test-helpers.tsx";

const iconLeft = () =>
  screen.getByRole("link", { name: "Trace Explorer" }).querySelector("svg")?.getBoundingClientRect()
    .left;
const setReducedMotion = (value: "reduce" | "no-preference") =>
  cdp().send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value }],
  });

beforeEach(openOnAWideScreen);

afterEach(leaveTheShell);

describe("the collapsed sidebar", () => {
  describe("when the app loads with only the icons showing", () => {
    /**
     * @scenario A collapsed sidebar stays collapsed on the next visit
     * @scenario Small screens keep their own column whatever I chose
     */
    it.each([
      { screenWidth: 1280, isCollapsed: true },
      { screenWidth: 900, isCollapsed: false },
    ])(
      "draws the icons where the open menu has them, $screenWidth wide",
      async ({ screenWidth, isCollapsed }) => {
        renderShell();
        const openLeft = iconLeft();
        cleanup();
        if (isCollapsed) useSidebarWidthStore.getState().toggleCollapsed();
        await page.viewport(screenWidth, 800);

        const { rerender } = renderShell();
        // The pointer may still rest where an earlier file left it, over the new icons.
        await pointAtThePage();

        await waitFor(() => expect(drawnWidth()).toBe(56));
        expect(iconLeft()).toBe(openLeft);

        rerender(shell("/demo/experiments"));
        await waitFor(() =>
          expect(screen.getByRole("link", { name: "Experiments" })).toHaveAttribute(
            "aria-current",
            "page",
          ),
        );
        expect(iconLeft()).toBe(openLeft);
      },
    );
  });

  describe("when the menu is out over the page", () => {
    /** @scenario Pointing at the collapsed sidebar brings the whole menu out over the page */
    it("stands off the page with a shadow, which the open menu and the icons have not", async () => {
      const shadow = () =>
        getComputedStyle(screen.getByTestId("product-sidebar").firstElementChild as Element)
          .boxShadow;
      renderShell();
      await pointAtThePage();
      expect(shadow()).toBe("none");
      await userEvent.click(button("Collapse menu"));
      await pointAtThePage();
      await waitFor(() => expect(drawnWidth()).toBe(56));
      expect(shadow()).toBe("none");

      await userEvent.hover(button("Support"));

      await waitFor(() => expect(drawnWidth()).toBe(212));
      expect(shadow()).not.toBe("none");
    });
  });

  describe("when something opens beside the menu", () => {
    beforeEach(async () => {
      useSidebarWidthStore.getState().toggleCollapsed();
      renderShell();
      await pointAtThePage();
    });

    /** @scenario What opens beside the collapsed sidebar closes with it */
    it("keeps the Support menu while it is pointed at, then closes both", async () => {
      const supportTop = button("Support").getBoundingClientRect().top;

      await userEvent.hover(button("Support"));
      await waitFor(() => expect(drawnWidth()).toBe(212));
      // Past the menu's own 120 ms close delay: an entry that moved away has closed it by now.
      await settle();
      expect(button("Support").getBoundingClientRect().top).toBe(supportTop);
      await userEvent.hover(screen.getByRole("menuitem", { name: "Documentation" }));
      expect(drawnWidth()).toBe(212);

      await pointAtThePage();
      await waitFor(() => expect(screen.queryByRole("menuitem")).toBeNull());
      await waitFor(() => expect(drawnWidth()).toBe(56));
    });

    /** @scenario What opens beside the collapsed sidebar closes with it */
    it("draws the button's hint clear of the menu and closes it with the menu", async () => {
      await userEvent.hover(button("Expand menu"));
      const hint = await screen.findByRole("tooltip");
      await waitFor(() => expect(hint.textContent).toContain("Keep the menu open"));
      await waitFor(() => expect(hint.getBoundingClientRect().left).toBeGreaterThan(190));

      await pointAtThePage();
      await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
      await waitFor(() => expect(drawnWidth()).toBe(56));
    });
  });

  describe("when the reader asks for reduced motion", () => {
    afterEach(() => setReducedMotion("no-preference"));

    /** @scenario Pointing at the collapsed sidebar brings the whole menu out over the page */
    it("brings the menu out with no slide", async () => {
      renderShell();
      await userEvent.click(button("Collapse menu"));
      const column = screen.getByTestId("product-sidebar").firstElementChild as HTMLElement;
      expect(getComputedStyle(column).transitionDuration).toBe("0.15s");

      await setReducedMotion("reduce");

      expect(["0s", ""]).toContain(getComputedStyle(column).transitionDuration);
    });
  });

  describe("when the reader clicks an entry with the pointer", () => {
    /** @scenario Pointing at the collapsed sidebar brings the whole menu out over the page */
    it("goes back to the icons once the pointer leaves, though the entry keeps focus", async () => {
      renderShell();
      screen.getByRole("link", { name: "Trace Explorer" }).addEventListener("click", (event) => {
        event.preventDefault();
      });
      await userEvent.click(button("Collapse menu"));
      await pointAtThePage();
      await waitFor(() => expect(drawnWidth()).toBe(56));

      // On its icon: the rest of the entry is cut off until the menu is out.
      await userEvent.click(screen.getByRole("link", { name: "Trace Explorer" }), {
        position: { x: 15, y: 14 },
      });
      await waitFor(() => expect(drawnWidth()).toBe(212));
      expect(pageLeft()).toBe(56);
      await pointAtThePage();

      await waitFor(() => expect(drawnWidth()).toBe(56));
      expect(focusedName()).toBe("Trace Explorer");
    });

    /** @scenario Pointing at the collapsed sidebar brings the whole menu out over the page */
    it("goes back to the icons once the pointer leaves after switching to dark mode", async () => {
      useSidebarWidthStore.getState().toggleCollapsed();
      renderShell();
      await pointAtThePage();
      await userEvent.hover(button("Support"));
      await waitFor(() => expect(drawnWidth()).toBe(212));

      await userEvent.click(button("Theme: light. Switch to dark"));
      await waitFor(() => expect(button("Theme: dark. Switch to auto")).toBeInTheDocument());
      await pointAtThePage();

      await waitFor(() => expect(drawnWidth()).toBe(56));
      await settle();
      expect(drawnWidth()).toBe(56);
    });
  });

  describe("when the reader presses the theme button", () => {
    afterEach(async () => {
      localStorage.removeItem("theme");
      await cdp().send("Emulation.setEmulatedMedia", { features: [] });
    });

    /** @scenario The theme control is one button that cycles auto, light and dark */
    it("cycles auto, light, dark and back to auto, showing the setting it is on", async () => {
      localStorage.setItem("theme", "system");
      await cdp().send("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-color-scheme", value: "dark" }],
      });
      renderShell();
      expect(screen.queryByRole("radiogroup")).toBeNull();
      expect(document.documentElement).toHaveClass("dark");

      await userEvent.click(button("Theme: auto. Switch to light"));
      await waitFor(() => expect(button("Theme: light. Switch to dark")).toBeInTheDocument());
      expect(localStorage.getItem("theme")).toBe("light");
      expect(document.documentElement).toHaveClass("light");

      await userEvent.click(button("Theme: light. Switch to dark"));
      await waitFor(() => expect(button("Theme: dark. Switch to auto")).toBeInTheDocument());
      expect(localStorage.getItem("theme")).toBe("dark");
      expect(document.documentElement).toHaveClass("dark");

      await userEvent.click(button("Theme: dark. Switch to auto"));
      await waitFor(() => expect(button("Theme: auto. Switch to light")).toBeInTheDocument());
      expect(localStorage.getItem("theme")).toBe("system");
    });
  });
});
