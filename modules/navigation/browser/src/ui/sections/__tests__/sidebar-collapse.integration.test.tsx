/**
 * @vitest-environment jsdom
 * Spec: modules/navigation/specs/product-sidebars.feature
 */

import { setUiStorageReader } from "@langwatch/browser-host/storage";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../behavior/navigation-api.ts", () => ({
  navigationApi: {
    annotation: { getPendingItemsCount: { useQuery: () => ({ data: { count: 0 } }) } },
    featureFlag: { isEnabledForEachOrganization: { useQuery: () => ({}) } },
    boards: { resolve: { useQuery: () => ({}) } },
    personalWorkspaceFeatures: { get: { useQuery: () => ({ data: {} }) } },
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
import {
  SHELL_SIDEBAR_WIDTH_COMPACT,
  SHELL_SIDEBAR_WIDTH_EXPANDED,
} from "../../../model/shell-layout.ts";
import { WithStubNavigationHost } from "../../../testing.tsx";
import { NavigationShell } from "../navigation-shell.tsx";

const DRAGGED_WIDTH = 300;
const STORAGE_KEY = "langwatch:user:user_1:navigation:sidebar-width";

const team = {
  id: "team_1",
  name: "Core",
  isPersonal: false,
  ownerUserId: null,
  members: [{ userId: "user_1" }],
  projects: [{ id: "project_1", slug: "demo", name: "Demo", isPersonal: false }],
};
const organization = { id: "org_1", name: "ACME", teams: [team] };

function renderShell({
  pathname = "/demo/traces",
  mode = "product-switcher",
}: { pathname?: string; mode?: "product-switcher" | "icon-rail" } = {}) {
  return renderWithDesignSystem(
    <WithStubNavigationHost
      readings={{
        organization,
        organizations: [organization],
        project: team.projects[0],
        team,
        openableTeams: [team],
        currentUser: { id: "user_1", name: "Ada", email: "ada@acme.test", image: null },
        pathname,
        permissions: ["virtualKeys:view", "governance:view", "organization:view"],
        flags: {
          release_ui_ai_gateway_menu_enabled: { enabled: true, isLoading: false },
          release_ui_ai_governance_enabled: { enabled: true, isLoading: false },
        },
        commandBar: { shortcut: "⌘K", open: vi.fn(), trigger: null },
      }}
    >
      <NavigationShell mode={mode} personalScope={pathname === "/coding-agents"}>
        <input aria-label="Page field" />
        <textarea aria-label="Page text" />
        <div aria-label="Page rich text" contentEditable suppressContentEditableWarning />
        <input type="checkbox" aria-label="Page box" />
        <button type="button">Page editor</button>
      </NavigationShell>
    </WithStubNavigationHost>,
  );
}

const sidebar = () => screen.getByTestId("product-sidebar");
/** The column drawn inside the sidebar's own box, which slides out over the page. */
const drawnColumn = () => sidebar().firstElementChild;
const collapseButton = () => screen.getByRole("button", { name: "Collapse menu" });
const expandButton = () => screen.getByRole("button", { name: "Expand menu" });
/** What jsdom resolves `calc(100vw - <column>px)` to. */
const roomBeside = (columnWidth: number) => `${window.innerWidth - columnWidth}px`;
const contentMaxWidth = () => getComputedStyle(screen.getByTestId("shell-content-column")).maxWidth;

/** Answers `min-width` and `max-width` queries as a window this many pixels wide would. */
function stubViewport(width: number) {
  const px = (length: string | undefined) => Number.parseFloat(length ?? "") * 16;
  vi.stubGlobal("matchMedia", (query: string) => {
    const min = /min-width: ([\d.]+)rem/.exec(query)?.[1];
    const max = /max-width: ([\d.]+)rem/.exec(query)?.[1];
    return {
      matches: (!min || width >= px(min)) && (!max || width <= px(max)),
      media: query,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    };
  });
}

function stubPlatform(platform: string) {
  vi.spyOn(window.navigator, "platform", "get").mockReturnValue(platform);
}

beforeEach(() => {
  localStorage.clear();
  setUiStorageReader("user_1");
  stubViewport(1280);
});

afterEach(() => {
  cleanup();
  setUiStorageReader(undefined);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the collapsible sidebar", () => {
  describe("when the reader uses the button at the foot of the sidebar", () => {
    /** @scenario The sidebar collapses to its icons and opens again */
    it("leaves the icon column, gives the page the room, and comes back at the dragged width", async () => {
      useSidebarWidthStore.getState().setRememberedWidth(DRAGGED_WIDTH);
      const user = userEvent.setup();
      renderShell();
      expect(collapseButton()).toHaveAttribute("aria-expanded", "true");
      // One control with one name: the visible words are not a second thing to read.
      expect(collapseButton()).toHaveTextContent(/^Collapse menu$/);
      expect(collapseButton()).toHaveAccessibleDescription("");
      expect(collapseButton()).toHaveAttribute("aria-keyshortcuts", "Meta+b Control+b");
      expect(screen.getByTestId("sidebar-bottom-block")).toContainElement(collapseButton());

      await user.click(collapseButton());

      expect(sidebar()).toHaveStyle({ width: SHELL_SIDEBAR_WIDTH_COMPACT });
      expect(drawnColumn()).toHaveStyle({ width: SHELL_SIDEBAR_WIDTH_COMPACT });
      expect(contentMaxWidth()).toBe(roomBeside(56));
      expect(screen.queryByText("Trace Explorer")).toBeNull();
      expect(screen.getByRole("link", { name: "Trace Explorer" })).toHaveAttribute(
        "aria-current",
        "page",
      );
      expect(screen.queryByRole("separator", { name: "Resize sidebar" })).toBeNull();
      expect(expandButton()).toHaveAttribute("aria-expanded", "false");

      await user.click(expandButton());

      expect(sidebar()).toHaveStyle({ width: `${DRAGGED_WIDTH}px` });
      expect(contentMaxWidth()).toBe(roomBeside(DRAGGED_WIDTH));
      expect(screen.getByRole("separator", { name: "Resize sidebar" })).toBeInTheDocument();
      expect(collapseButton()).toHaveAttribute("aria-expanded", "true");
    });

    /** @scenario The sidebar collapses to its icons and opens again */
    it("collapses again at once after it was opened from the pointed-at menu", async () => {
      renderShell();
      fireEvent.click(collapseButton());
      const user = userEvent.setup();
      await user.hover(sidebar());
      await user.click(expandButton());
      await user.unhover(sidebar());

      fireEvent.click(collapseButton());

      expect(drawnColumn()).toHaveStyle({ width: SHELL_SIDEBAR_WIDTH_COMPACT });
    });
  });

  /** @scenario Every product and Settings offer the collapse button */
  it.each(["product-switcher", "icon-rail"] as const)(
    "is offered in every product and Settings, and shared between them, in the %s mode",
    (mode) => {
      const pages = ["/demo/traces", "/coding-agents", "/gateway", "/governance", "/settings"];
      for (const pathname of pages) {
        renderShell({ pathname, mode });
        expect(sidebar()).toHaveStyle({ width: SHELL_SIDEBAR_WIDTH_EXPANDED });
        expect(collapseButton()).toBeVisible();
        cleanup();
      }

      renderShell({ mode });
      fireEvent.click(collapseButton());
      cleanup();

      for (const pathname of pages) {
        renderShell({ pathname, mode });
        expect(sidebar()).toHaveStyle({ width: SHELL_SIDEBAR_WIDTH_COMPACT });
        expect(expandButton()).toBeVisible();
        cleanup();
      }
    },
  );

  describe("when the app loads again", () => {
    /** @scenario A collapsed sidebar stays collapsed on the next visit */
    it("draws the stored choice first, with no open sidebar before it", () => {
      renderShell();
      fireEvent.click(collapseButton());
      cleanup();
      const stored = localStorage.getItem(STORAGE_KEY);
      // Signing in on a fresh page: the store starts empty and reads the reader's own keys.
      setUiStorageReader(undefined);
      expect(useSidebarWidthStore.getState().isCollapsed).toBe(false);
      expect(localStorage.getItem(STORAGE_KEY)).toBe(stored);
      setUiStorageReader("user_1");

      renderShell();

      expect(sidebar()).toHaveStyle({ width: SHELL_SIDEBAR_WIDTH_COMPACT });
    });

    /** @scenario A collapsed sidebar stays collapsed on the next visit */
    it("opens for a reader who only ever stored a width", () => {
      setUiStorageReader(undefined);
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ state: { rememberedWidth: DRAGGED_WIDTH }, version: 0 }),
      );
      setUiStorageReader("user_1");

      renderShell();

      expect(sidebar()).toHaveStyle({ width: `${DRAGGED_WIDTH}px` });
    });

    /** @scenario A collapsed sidebar stays collapsed on the next visit */
    it("keeps the choice when the width changes or resets", () => {
      renderShell();
      fireEvent.click(collapseButton());

      act(() => useSidebarWidthStore.getState().setRememberedWidth(DRAGGED_WIDTH));
      expect(sidebar()).toHaveStyle({ width: SHELL_SIDEBAR_WIDTH_COMPACT });
      act(() => useSidebarWidthStore.getState().resetWidth());
      expect(sidebar()).toHaveStyle({ width: SHELL_SIDEBAR_WIDTH_COMPACT });
    });
  });

  describe("when the reader presses the shortcut", () => {
    /** @scenario "Cmd/Ctrl+B collapses and opens the sidebar" */
    it.each([
      { platform: "MacIntel", held: { metaKey: true }, other: { ctrlKey: true } },
      { platform: "Win32", held: { ctrlKey: true }, other: { metaKey: true } },
    ])(
      "toggles with this platform's key on $platform, and no other",
      ({ platform, held, other }) => {
        stubPlatform(platform);
        renderShell();

        const otherKeys = [
          { key: "b" },
          { key: "k", ...held },
          { key: "b", ...other },
          { key: "b", ...other, ...held },
          { key: "B", shiftKey: true, ...held },
          { key: "b", altKey: true, ...held },
        ];
        for (const keys of otherKeys) {
          fireEvent.keyDown(document.body, keys);
          expect(sidebar()).toHaveStyle({ width: SHELL_SIDEBAR_WIDTH_EXPANDED });
        }

        const isLeftToTheBrowser = fireEvent.keyDown(document.body, { key: "b", ...held });
        expect(isLeftToTheBrowser).toBe(false);
        expect(sidebar()).toHaveStyle({ width: SHELL_SIDEBAR_WIDTH_COMPACT });

        fireEvent.keyDown(document.body, { key: "b", repeat: true, ...held });
        expect(sidebar()).toHaveStyle({ width: SHELL_SIDEBAR_WIDTH_COMPACT });

        fireEvent.keyDown(document.body, { key: "b", ...held });
        expect(sidebar()).toHaveStyle({ width: SHELL_SIDEBAR_WIDTH_EXPANDED });
      },
    );

    /** @scenario "Cmd/Ctrl+B collapses and opens the sidebar" */
    it("leaves the sidebar alone when something else has used the keys", () => {
      renderShell();
      const button = screen.getByRole("button", { name: "Page editor" });
      button.addEventListener("keydown", (event) => event.preventDefault());

      fireEvent.keyDown(button, { key: "b", ctrlKey: true });

      expect(sidebar()).toHaveStyle({ width: SHELL_SIDEBAR_WIDTH_EXPANDED });
    });

    /** @scenario "Cmd/Ctrl+B collapses and opens the sidebar" */
    it.each(["Page field", "Page text", "Page rich text"])(
      "leaves the sidebar and the keys alone while the reader types in the %s",
      (name) => {
        renderShell();

        const isLeftToTheField = fireEvent.keyDown(screen.getByLabelText(name), {
          key: "b",
          ctrlKey: true,
        });

        expect(isLeftToTheField).toBe(true);
        expect(sidebar()).toHaveStyle({ width: SHELL_SIDEBAR_WIDTH_EXPANDED });
      },
    );

    /** @scenario "Cmd/Ctrl+B collapses and opens the sidebar" */
    it("leaves the sidebar alone while the reader types in a code editor", () => {
      renderShell();
      // Monaco draws its own text field: a plain element that only its role names as one.
      const codeEditor = document.createElement("div");
      codeEditor.setAttribute("role", "textbox");
      screen.getByRole("button", { name: "Page editor" }).after(codeEditor);

      fireEvent.keyDown(codeEditor, { key: "b", ctrlKey: true });

      expect(sidebar()).toHaveStyle({ width: SHELL_SIDEBAR_WIDTH_EXPANDED });
    });

    /** @scenario "Cmd/Ctrl+B collapses and opens the sidebar" */
    it("still works from a control that takes no text", () => {
      renderShell();

      fireEvent.keyDown(screen.getByRole("checkbox", { name: "Page box" }), {
        key: "b",
        ctrlKey: true,
      });

      expect(sidebar()).toHaveStyle({ width: SHELL_SIDEBAR_WIDTH_COMPACT });
    });
  });

  describe("when the reader points at the collapsed sidebar", () => {
    /** @scenario Pointing at the collapsed sidebar brings the whole menu out over the page */
    it("brings the menu out at the dragged width without moving the page", async () => {
      useSidebarWidthStore.getState().setRememberedWidth(DRAGGED_WIDTH);
      renderShell();
      fireEvent.click(collapseButton());
      const user = userEvent.setup();

      await user.hover(sidebar());

      expect(screen.getByText("Trace Explorer")).toBeVisible();
      expect(drawnColumn()).toHaveStyle({ width: `${DRAGGED_WIDTH}px`, position: "absolute" });
      expect(sidebar()).toHaveStyle({ width: SHELL_SIDEBAR_WIDTH_COMPACT });
      expect(contentMaxWidth()).toBe(roomBeside(56));

      await user.unhover(sidebar());

      expect(drawnColumn()).toHaveStyle({ width: SHELL_SIDEBAR_WIDTH_COMPACT });
      expect(screen.queryByText("Trace Explorer")).toBeNull();
    });
  });

  describe("when the screen is small", () => {
    /** @scenario Small screens keep their own column whatever I chose */
    it.each([true, false])(
      "draws the hover-out column with no button, collapsed on a wide screen: %s",
      async (isCollapsed) => {
        useSidebarWidthStore.getState().setRememberedWidth(DRAGGED_WIDTH);
        if (isCollapsed) useSidebarWidthStore.getState().toggleCollapsed();
        stubViewport(900);
        renderShell();

        fireEvent.keyDown(document.body, { key: "b", ctrlKey: true });

        expect(useSidebarWidthStore.getState().isCollapsed).toBe(isCollapsed);
        expect(sidebar()).toHaveStyle({ width: SHELL_SIDEBAR_WIDTH_COMPACT });
        await userEvent.setup().hover(sidebar());
        expect(drawnColumn()).toHaveStyle({ width: SHELL_SIDEBAR_WIDTH_EXPANDED });
        expect(screen.queryByRole("button", { name: /^(Collapse|Expand) menu$/ })).toBeNull();
      },
    );

    /** @scenario Small screens keep their own column whatever I chose */
    it("leaves the button out of the phone menu", async () => {
      useSidebarWidthStore.getState().toggleCollapsed();
      stubViewport(390);
      renderShell();

      await userEvent.setup().click(screen.getByRole("button", { name: "Open navigation menu" }));

      expect(await screen.findByText("Trace Explorer")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^(Collapse|Expand) menu$/ })).toBeNull();
    });
  });
});
