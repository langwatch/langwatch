/// <reference types="@vitest/browser-playwright" />
/**
 * The collapsed sidebar with a real keyboard, pointer and layout, which jsdom cannot answer.
 * Spec: modules/navigation/specs/product-sidebars.feature
 */

import { ColorModeProvider } from "@langwatch/design-system/color-mode";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";

vi.mock("../../../behavior/user/use-user-avatar-url.ts", () => ({
  useUserAvatarUrl: (image?: string | null) => image ?? null,
}));

vi.mock("../../../behavior/navigation-api.ts", () => ({
  navigationApi: {
    annotation: { getPendingItemsCount: { useQuery: () => ({}) } },
    featureFlag: { isEnabledForEachOrganization: { useQuery: () => ({}) } },
    boards: { resolve: { useQuery: () => ({}) } },
    personalWorkspaceFeatures: { get: { useQuery: () => ({}) } },
    limits: { getUsage: { useQuery: () => ({}) } },
    ops: { getBadgeCounts: { useQuery: () => ({}) } },
    governance: {
      resolveHome: { useQuery: () => ({}) },
      recordWorkspaceView: { useMutation: () => ({ mutate: vi.fn() }) },
    },
    user: { getSsoStatus: { useQuery: () => ({}) } },
  },
}));

import { useSidebarWidthStore } from "../../../behavior/sidebar-width.store.ts";
import { WithStubNavigationHost } from "../../../testing.tsx";
import { NavigationShell } from "../navigation-shell.tsx";

const team = {
  id: "team_1",
  name: "Core",
  isPersonal: false,
  ownerUserId: null,
  members: [{ userId: "user_1" }],
  projects: [{ id: "project_1", slug: "demo", name: "Demo", isPersonal: false }],
};
const organization = { id: "org_1", name: "ACME", teams: [team] };

const renderShell = () => renderWithDesignSystem(shell("/demo/traces"));

function shell(pathname: string) {
  return (
    <WithStubNavigationHost
      readings={{
        organization,
        organizations: [organization],
        project: team.projects[0],
        team,
        openableTeams: [team],
        currentUser: { id: "user_1", name: "Ada", email: "ada@acme.test", image: null },
        pathname,
        permissions: ["organization:view"],
        commandBar: { shortcut: "⌘K", open: () => undefined, trigger: null },
      }}
    >
      <ColorModeProvider defaultTheme="light">
        <NavigationShell>
          {/* Clear of the menu when it slides out over the page. */}
          <button type="button" style={{ marginLeft: 600 }}>
            Page button
          </button>
        </NavigationShell>
      </ColorModeProvider>
    </WithStubNavigationHost>
  );
}

const drawnWidth = () =>
  screen.getByTestId("product-sidebar").firstElementChild?.getBoundingClientRect().width;
const pageLeft = () => screen.getByTestId("shell-content-column").getBoundingClientRect().left;
const iconLeft = () =>
  screen.getByRole("link", { name: "Trace Explorer" }).querySelector("svg")?.getBoundingClientRect()
    .left;
const setReducedMotion = (value: "reduce" | "no-preference") =>
  cdp().send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value }],
  });
const focusedName = () =>
  document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent;

const button = (name: string) => screen.getByRole("button", { name });
const pointAtThePage = async () => {
  await userEvent.hover(button("Page button"));
};

beforeEach(async () => {
  await page.viewport(1280, 800);
  if (useSidebarWidthStore.getState().isCollapsed)
    useSidebarWidthStore.getState().toggleCollapsed();
});

afterEach(() => cleanup());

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
      await new Promise((resolve) => setTimeout(resolve, 300));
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

      await userEvent.keyboard("{Escape}");
      await waitFor(() => expect(drawnWidth()).toBe(56));
      await userEvent.keyboard("{Tab}");
      await waitFor(() => expect(drawnWidth()).toBe(212));
      expect(document.activeElement).toHaveAttribute("name", "theme");

      await userEvent.keyboard("{Tab}{Tab}");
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
      await new Promise((resolve) => setTimeout(resolve, 250));
      expect(drawnWidth()).toBe(56);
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
    it("goes back to the icons once the pointer leaves after picking a theme", async () => {
      useSidebarWidthStore.getState().toggleCollapsed();
      renderShell();
      await pointAtThePage();
      await userEvent.hover(button("Support"));
      await waitFor(() => expect(drawnWidth()).toBe(212));

      const dark = screen.getByRole("radio", { name: "Set theme to dark" });
      await userEvent.click(dark);
      await waitFor(() => expect(dark).toBeChecked());
      await pointAtThePage();

      await waitFor(() => expect(drawnWidth()).toBe(56));
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(drawnWidth()).toBe(56);
    });
  });
});
