// @vitest-environment jsdom
/** @see packages/design-system/specs/drawer-resize.feature */
import { act, cleanup, fireEvent, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  Drawer,
  setDrawerEndInset,
  setDrawerWidthStorage,
  useDrawnDrawerWidth,
} from "../src/components/overlays/drawer.tsx";
import { Text } from "../src/primitives.ts";
import { renderWithDesignSystem } from "../src/testing/index.tsx";

const DEFAULT_WIDTH = 672;

const remembered = (widthKey: string) => window.localStorage.getItem(`drawer-width:${widthKey}`);

const edge = () => screen.getByRole("separator", { name: "Resize drawer" });

function renderResizable({ widthKey = "run" }: { widthKey?: string } = {}) {
  renderWithDesignSystem(
    <Drawer title="Run details" onClose={() => undefined} size="lg" resizable widthKey={widthKey}>
      <Text>Transcript</Text>
    </Drawer>,
  );
  return edge();
}

/** The drawer content: the element the resize edge sits in. */
const drawerContent = () =>
  edge().closest("[data-drawer-resize-edge]")?.parentElement ?? document.body;

/**
 * The declarations the content's own class gets at `md` and up. jsdom applies no media
 * queries, so the width a resize sets is read from the CSS Chakra emits for that breakpoint.
 */
function mdDeclarations(element: Element): string {
  const css = [...document.querySelectorAll("style")].map((tag) => tag.textContent).join("\n");
  const classes = [...element.classList].map((name) => `.${name}`);
  const blocks = css.split("@media").slice(1);
  return blocks
    .filter((block) => block.includes("48rem") && classes.some((name) => block.includes(name)))
    .join("\n");
}

function setRenderedWidth(width: number) {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({
    width,
    height: 800,
    top: 0,
    left: 0,
    right: width,
    bottom: 800,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  });
}

function drag(handle: HTMLElement, { from, to }: { from: number; to: number }) {
  fireEvent.pointerDown(handle, { button: 0, clientX: from, pointerId: 1 });
  fireEvent.pointerMove(handle, { clientX: to, pointerId: 1 });
  fireEvent.pointerUp(handle, { clientX: to, pointerId: 1 });
}

beforeEach(() => {
  setDrawerWidthStorage(window.localStorage);
  // A 1000px window: the maximum is 900px, 90% of it.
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
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  setDrawerWidthStorage(undefined);
  window.localStorage.clear();
});

describe("Drawer resizable", () => {
  describe("when a resizable drawer is open", () => {
    /** @scenario "A resizable drawer has a labelled edge the keyboard can reach" */
    it("reads as a separator with its width, minimum and maximum, and takes focus", () => {
      const handle = renderResizable();

      expect(handle.getAttribute("aria-valuenow")).toBe(String(DEFAULT_WIDTH));
      expect(handle.getAttribute("aria-valuemin")).toBe("360");
      expect(handle.getAttribute("aria-valuemax")).toBe("900");
      handle.focus();
      expect(document.activeElement).toBe(handle);
    });
  });

  describe("when the reader drags the left edge", () => {
    /** @scenario "Dragging the left edge resizes the drawer between its minimum and maximum" */
    it("widens to the left and stops at the maximum and the minimum", () => {
      const handle = renderResizable();

      fireEvent.pointerDown(handle, { button: 0, clientX: 500, pointerId: 1 });
      fireEvent.pointerMove(handle, { clientX: 400, pointerId: 1 });
      expect(handle.getAttribute("aria-valuenow")).toBe("772");

      fireEvent.pointerMove(handle, { clientX: -500, pointerId: 1 });
      expect(handle.getAttribute("aria-valuenow")).toBe("900");

      fireEvent.pointerMove(handle, { clientX: 1500, pointerId: 1 });
      fireEvent.pointerUp(handle, { clientX: 1500, pointerId: 1 });
      expect(handle.getAttribute("aria-valuenow")).toBe("360");
      expect(remembered("run")).toBe("360");
    });
  });

  describe("when a drag moves the edge several times", () => {
    /** @scenario "A drag remembers the width once, when the edge is let go" */
    it("follows every move in this tab and writes the store once, on release", () => {
      const writes: string[] = [];
      setDrawerWidthStorage({
        getItem: () => null,
        setItem: (_key, value) => void writes.push(value),
        removeItem: () => undefined,
      });
      const handle = renderResizable();

      fireEvent.pointerDown(handle, { button: 0, clientX: 500, pointerId: 1 });
      fireEvent.pointerMove(handle, { clientX: 480, pointerId: 1 });
      fireEvent.pointerMove(handle, { clientX: 460, pointerId: 1 });
      fireEvent.pointerMove(handle, { clientX: 440, pointerId: 1 });
      expect(handle.getAttribute("aria-valuenow")).toBe("732");
      expect(writes).toEqual([]);

      fireEvent.pointerUp(handle, { clientX: 440, pointerId: 1 });
      expect(writes).toEqual(["732"]);
    });
  });

  describe("given a window where the drawer opens wider than 90% of it", () => {
    /** @scenario "Widening a drawer that opens past 90% of the window never narrows it" */
    it("offers its opening width as the maximum and keeps it on the left arrow", () => {
      // A 950px wide drawer in the 1000px window: 90% of the window is 900.
      setRenderedWidth(950);
      const handle = renderResizable();
      expect(handle.getAttribute("aria-valuenow")).toBe("950");
      expect(handle.getAttribute("aria-valuemax")).toBe("950");

      fireEvent.keyDown(handle, { key: "ArrowLeft" });
      expect(handle.getAttribute("aria-valuenow")).toBe("950");
      cleanup();

      expect(renderResizable().getAttribute("aria-valuenow")).toBe("950");
    });
  });

  describe("given the reader resized a drawer", () => {
    /** @scenario "The drawer content takes the resized width" */
    it("sets the content's width and lifts the size's maximum width", () => {
      drag(renderResizable(), { from: 500, to: 400 });

      const md = mdDeclarations(drawerContent());
      expect(md).toContain("width:772px");
      expect(md).toContain("max-width:none");
      expect(md).not.toMatch(/max-width:min\(/);
    });

    /** @scenario "The drawer content takes the resized width" */
    it("lifts a maximum width the content part set for itself", () => {
      renderWithDesignSystem(
        <Drawer.Root open>
          <Drawer.Content resizable widthKey="classic-run" maxWidth="720px">
            <Drawer.Body>
              <Text>Transcript</Text>
            </Drawer.Body>
          </Drawer.Content>
        </Drawer.Root>,
      );

      drag(edge(), { from: 500, to: 400 });

      const md = mdDeclarations(drawerContent());
      expect(md).toContain("width:772px");
      expect(md).toContain("max-width:none");
    });
  });

  describe("when the reader presses the arrow keys on the edge", () => {
    /** @scenario "Arrow keys on the edge resize the drawer" */
    it("widens with the left arrow and narrows with the right arrow, by one step", () => {
      const handle = renderResizable();

      fireEvent.keyDown(handle, { key: "ArrowLeft" });
      expect(handle.getAttribute("aria-valuenow")).toBe(String(DEFAULT_WIDTH + 16));
      expect(remembered("run")).toBe(String(DEFAULT_WIDTH + 16));

      fireEvent.keyDown(handle, { key: "ArrowRight" });
      expect(handle.getAttribute("aria-valuenow")).toBe(String(DEFAULT_WIDTH));
    });
  });

  describe("given the reader resized a drawer remembered under a key", () => {
    /** @scenario "The width is remembered per key and restored when the drawer opens" */
    it("opens a drawer with the same key at that width, and another key at its default", () => {
      drag(renderResizable(), { from: 500, to: 300 });
      cleanup();

      expect(renderResizable().getAttribute("aria-valuenow")).toBe("872");
      cleanup();

      const other = renderResizable({ widthKey: "editor" });
      expect(other.getAttribute("aria-valuenow")).toBe(String(DEFAULT_WIDTH));
    });

    /** @scenario "Double-clicking the edge returns the drawer to its default width" */
    it("returns to the default width and forgets it on a double-click", () => {
      window.localStorage.setItem("drawer-width:run", "640");
      const handle = renderResizable();
      expect(handle.getAttribute("aria-valuenow")).toBe("640");

      fireEvent.doubleClick(handle);

      expect(handle.getAttribute("aria-valuenow")).toBe(String(DEFAULT_WIDTH));
      expect(remembered("run")).toBeNull();
    });
  });

  describe("given a drawer without resizable", () => {
    /** @scenario "A drawer that does not opt in keeps its fixed width" */
    it("shows no resize edge", () => {
      renderWithDesignSystem(
        <Drawer title="Settings" onClose={() => undefined}>
          <Text>Body</Text>
        </Drawer>,
      );

      expect(screen.getByText("Body")).toBeTruthy();
      expect(screen.queryByRole("separator", { name: "Resize drawer" })).toBeNull();
    });
  });

  describe("given a browser that refuses to remember", () => {
    /** @scenario "A browser that refuses to remember still resizes the drawer" */
    it("resizes for this tab when every storage call throws", () => {
      const refuse = () => {
        throw new Error("QuotaExceededError");
      };
      setDrawerWidthStorage({ getItem: refuse, setItem: refuse, removeItem: refuse });
      const handle = renderResizable();
      expect(handle.getAttribute("aria-valuenow")).toBe(String(DEFAULT_WIDTH));

      fireEvent.keyDown(handle, { key: "ArrowLeft" });

      expect(handle.getAttribute("aria-valuenow")).toBe(String(DEFAULT_WIDTH + 16));
    });
  });

  describe("given the store starts answering for another reader", () => {
    /** @scenario "A new reader opens drawers at their own widths, not the last reader's" */
    it("drops the widths this tab dragged and reads the new reader's", () => {
      const stores = {
        ada: new Map<string, string>(),
        bob: new Map([["drawer-width:run", "640"]]),
      };
      let reader: keyof typeof stores = "ada";
      const readerChanged = new Set<() => void>();
      setDrawerWidthStorage({
        getItem: (key) => stores[reader].get(key) ?? null,
        setItem: (key, value) => void stores[reader].set(key, value),
        removeItem: (key) => void stores[reader].delete(key),
        subscribe: (listener) => {
          readerChanged.add(listener);
          return () => readerChanged.delete(listener);
        },
      });
      const handle = renderResizable();
      drag(handle, { from: 500, to: 300 });
      expect(handle.getAttribute("aria-valuenow")).toBe("872");

      act(() => {
        reader = "bob";
        for (const listener of readerChanged) listener();
      });

      expect(handle.getAttribute("aria-valuenow")).toBe("640");
    });
  });

  describe("given a drawer built from parts", () => {
    /** @scenario "A drawer built from parts opts in on its content" */
    it("resizes from the content part and remembers the width under its key", () => {
      renderWithDesignSystem(
        <Drawer.Root open>
          <Drawer.Content resizable widthKey="classic-run">
            <Drawer.Body>
              <Text>Transcript</Text>
            </Drawer.Body>
          </Drawer.Content>
        </Drawer.Root>,
      );

      drag(edge(), { from: 500, to: 400 });

      expect(edge().getAttribute("aria-valuenow")).toBe("772");
      expect(remembered("classic-run")).toBe("772");
    });
  });

  describe("given content that lays itself out to its drawer", () => {
    afterEach(() => setDrawerEndInset(0));

    /** @scenario "Content reads the width its drawer is drawn at" */
    it("reads the default width less a docked panel, then the width the reader chose", () => {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
      setDrawerEndInset(400);
      const { result } = renderHook(() =>
        useDrawnDrawerWidth({ widthKey: "run", defaultWidth: 950 }),
      );
      // 1280 less the 16px of float margins and the 400px panel.
      expect(result.current).toBe(864);

      act(() => setDrawerEndInset(0));
      expect(result.current).toBe(950);

      window.localStorage.setItem("drawer-width:resized", "640");
      const resized = renderHook(() =>
        useDrawnDrawerWidth({ widthKey: "resized", defaultWidth: 950 }),
      );
      expect(resized.result.current).toBe(640);
    });
  });
});
