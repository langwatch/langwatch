// @vitest-environment jsdom
/**
 * The shell's drawer-width store against the real reader storage, so a sign-in in this tab
 * drops the widths the last reader dragged.
 * @see packages/design-system/specs/drawer-resize.feature
 */
import { UiScope, UiSession } from "@langwatch/browser-host/capabilities";
import { clearReaderUiStorage, setUiStorageReader } from "@langwatch/browser-host/storage";
import { Drawer, setDrawerWidthStorage } from "@langwatch/design-system/drawer";
import { Text } from "@langwatch/design-system/primitives";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createUiFeatureShell } from "../ui-feature-shell.tsx";
import type { UiFeatureApiTransport } from "../wire/transport.ts";

/** The `lg` drawer's default width, as the bounding box reports it. */
const DEFAULT_WIDTH = 672;

class StubSession extends UiSession {
  currentUser() {
    return { id: "ada", name: "Ada", email: "ada@example.com", image: null };
  }

  hasPermission(): boolean {
    return true;
  }

  isSettled(): boolean {
    return true;
  }
}

class StubScope extends UiScope {
  activeScope() {
    return { organizationId: "org_1", projectId: "project_1" };
  }
}

const edge = () => screen.getByRole("separator", { name: "Resize drawer" });

function drag(handle: HTMLElement, { from, to }: { from: number; to: number }) {
  fireEvent.pointerDown(handle, { button: 0, clientX: from, pointerId: 1 });
  fireEvent.pointerMove(handle, { clientX: to, pointerId: 1 });
  fireEvent.pointerUp(handle, { clientX: to, pointerId: 1 });
}

let disposeRouter: (() => void) | undefined;

function renderShellWithResizableDrawer() {
  const Shell = createUiFeatureShell({
    sessionQueryKey: ["test", "session"],
    apis: [],
    capabilities: { session: new StubSession(), scope: new StubScope() },
    transport: {} as UiFeatureApiTransport,
  });
  const router = createMemoryRouter([
    {
      path: "/",
      element: (
        <Shell>
          <Drawer title="Run details" onClose={() => undefined} size="lg" resizable widthKey="run">
            <Text>Transcript</Text>
          </Drawer>
        </Shell>
      ),
    },
  ]);
  renderWithDesignSystem(<RouterProvider router={router} />);
  disposeRouter = () => router.dispose();
  return edge();
}

beforeEach(() => {
  // A 1000px window: a drag stops at 900px, 90% of it.
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1000 });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
    width: DEFAULT_WIDTH,
    height: 800,
    top: 0,
    left: 0,
    right: DEFAULT_WIDTH,
    bottom: 800,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
  setUiStorageReader("ada");
});

afterEach(() => {
  cleanup();
  disposeRouter?.();
  disposeRouter = void 0;
  vi.restoreAllMocks();
  setDrawerWidthStorage(undefined);
  clearReaderUiStorage();
  window.localStorage.clear();
});

describe("given the shell apps/ui mounts and a reader resized a drawer in this tab", () => {
  describe("when another reader who remembered a width signs in", () => {
    it("opens the drawer at the new reader's width, not the one the last reader dragged", () => {
      window.localStorage.setItem("langwatch:user:bob:drawer-width:run", "640");
      const handle = renderShellWithResizableDrawer();
      drag(handle, { from: 500, to: 300 });
      expect(handle.getAttribute("aria-valuenow")).toBe("872");

      act(() => setUiStorageReader("bob"));

      expect(edge().getAttribute("aria-valuenow")).toBe("640");
    });
  });

  describe("when another reader who never resized it signs in", () => {
    it("opens the drawer at its default width", () => {
      const handle = renderShellWithResizableDrawer();
      drag(handle, { from: 500, to: 300 });
      expect(handle.getAttribute("aria-valuenow")).toBe("872");

      act(() => setUiStorageReader("cara"));

      expect(edge().getAttribute("aria-valuenow")).toBe(String(DEFAULT_WIDTH));
    });
  });
});
