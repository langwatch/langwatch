/**
 * @vitest-environment jsdom
 * Spec: modules/navigation/specs/product-sidebars.feature
 */

import { setUiStorageReader } from "@langwatch/browser-host/storage";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  SHELL_SIDEBAR_WIDTH_COMPACT,
  SHELL_SIDEBAR_WIDTH_EXPANDED,
} from "../../../model/shell-layout.ts";
import { leaveTheShell, SidebarTestShell } from "./sidebar-shell.test-helpers.tsx";

function renderShell() {
  return renderWithDesignSystem(
    <SidebarTestShell>
      <input aria-label="Page field" />
      <textarea aria-label="Page text" />
      <div aria-label="Page rich text" contentEditable suppressContentEditableWarning />
      <input type="checkbox" aria-label="Page box" />
      <button type="button">Page editor</button>
    </SidebarTestShell>,
  );
}

const sidebar = () => screen.getByTestId("product-sidebar");

function stubPlatform(platform: string) {
  vi.spyOn(window.navigator, "platform", "get").mockReturnValue(platform);
}

beforeEach(() => {
  localStorage.clear();
  setUiStorageReader("user_1");
});

afterEach(() => {
  leaveTheShell();
  setUiStorageReader(undefined);
  vi.restoreAllMocks();
});

describe("the sidebar shortcut", () => {
  /** @scenario "Cmd/Ctrl+B collapses and opens the sidebar" */
  it.each([
    {
      platform: "MacIntel",
      held: { metaKey: true },
      other: { ctrlKey: true },
      announced: "Meta+b",
    },
    {
      platform: "Win32",
      held: { ctrlKey: true },
      other: { metaKey: true },
      announced: "Control+b",
    },
  ])(
    "toggles with $announced on $platform, announces it, and takes no other",
    ({ platform, held, other, announced }) => {
      stubPlatform(platform);
      renderShell();
      expect(screen.getByRole("button", { name: "Collapse menu" })).toHaveAttribute(
        "aria-keyshortcuts",
        announced,
      );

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
