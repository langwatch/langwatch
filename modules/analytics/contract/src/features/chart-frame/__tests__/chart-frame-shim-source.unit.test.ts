/**
 * @vitest-environment jsdom
 * The shim initialises only from its own parent window, so a hostile window
 * cannot post its own widget source. Evaluated as a string, as it ships.
 * @see specs/analytics/custom-chart-sandbox-imports.feature
 */

import { describe, expect, it, vi } from "vitest";

import { CHART_FRAME_STACKED_CLASS } from "../chart-frame-protocol.ts";
import { buildShimScript } from "../chart-frame-shim-source.ts";

interface FrameWindow {
  parent: unknown;
  addEventListener: (type: string, handler: (event: unknown) => void) => void;
  __lwActivateAuthor?: () => void;
  __LW_AUTHOR_SOURCE__?: string;
  [key: string]: unknown;
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function evaluateShim() {
  const listeners: Record<string, ((event: unknown) => void)[]> = {};
  const parent = { name: "parent-window" };
  const activateAuthor = vi.fn();

  const win: FrameWindow = {
    parent,
    __lwActivateAuthor: activateAuthor,
    addEventListener: (type, handler) => {
      (listeners[type] ??= []).push(handler);
    },
  };

  const fakeConsole = {
    log: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
  };

  // The shim ships as a string; evaluating it is the test.
  // oxlint-disable-next-line no-implied-eval
  const run = new Function("window", "console", "setInterval", buildShimScript());
  run(win, fakeConsole, () => 0);

  const posted: unknown[] = [];
  const port = {
    onmessage: null as ((event: unknown) => void) | null,
    postMessage: (message: unknown) => posted.push(message),
  };
  const dispatchInit = (
    source: unknown,
    widgetSource: string,
    theme = "light",
    stacked = false,
  ) => {
    const event = {
      data: {
        type: "lw:init",
        source: widgetSource,
        dashboardContext: { theme },
        params: {},
        stacked,
      },
      source,
      ports: [port],
    };
    for (const handler of listeners.message ?? []) handler(event);
  };

  return { win, parent, port, posted, activateAuthor, dispatchInit };
}

describe("given the frame's shim is listening for lw:init", () => {
  describe("when an lw:init arrives whose source is not the parent window", () => {
    /** @scenario "The frame ignores init messages that do not come from its parent" */
    it("ignores it: no widget source is published and the author runtime is not activated", () => {
      const { win, activateAuthor, dispatchInit } = evaluateShim();

      dispatchInit({ name: "attacker-window" }, "window.top.location = 'evil'");

      expect(win.__LW_AUTHOR_SOURCE__).toBeUndefined();
      expect(activateAuthor).not.toHaveBeenCalled();
    });
  });

  describe("when an lw:init arrives whose source is the parent window", () => {
    /** @scenario "The frame ignores init messages that do not come from its parent" */
    it("accepts it: publishes the widget source and activates the author runtime", () => {
      const { win, parent, activateAuthor, dispatchInit } = evaluateShim();

      dispatchInit(parent, "export default () => null;");

      expect(win.__LW_AUTHOR_SOURCE__).toBe("export default () => null;");
      expect(activateAuthor).toHaveBeenCalledTimes(1);
    });
  });
});

describe("given the frame paints its own canvas", () => {
  describe("when the theme arrives on init and then changes", () => {
    it("sets the document colour scheme from the theme each time", () => {
      const { parent, port, dispatchInit } = evaluateShim();

      dispatchInit(parent, "export default () => null;", "dark");
      expect(document.documentElement.style.colorScheme).toBe("dark");

      port.onmessage?.({
        data: { type: "lw:dashboard-context-change", dashboardContext: { theme: "light" } },
      });
      expect(document.documentElement.style.colorScheme).toBe("light");
    });
  });
});

describe("given the host's grid stacks its cards into one column", () => {
  const isStacked = () => document.documentElement.classList.contains(CHART_FRAME_STACKED_CLASS);

  describe("when stacking arrives on init and then the grid widens and narrows", () => {
    /** @scenario "A table in a stacked card keeps its columns" */
    it("marks the document root as stacked only while the host says so", () => {
      const { parent, port, dispatchInit } = evaluateShim();

      dispatchInit(parent, "export default () => null;", "light", true);
      expect(isStacked()).toBe(true);

      port.onmessage?.({ data: { type: "lw:stacked-change", stacked: false } });
      expect(isStacked()).toBe(false);

      port.onmessage?.({ data: { type: "lw:stacked-change", stacked: true } });
      expect(isStacked()).toBe(true);
    });
  });

  describe("when only stacking changes", () => {
    /** @scenario "Stacking a card re-runs none of its queries" */
    it("runs no query and leaves the widget's dashboard context untouched", async () => {
      const { win, parent, port, posted, dispatchInit } = evaluateShim();
      dispatchInit(parent, "export default () => null;");
      const LW = win.LW as {
        dashboardContext: unknown;
        query: (name: string) => Promise<unknown>;
        onDashboardContextChange: (callback: () => void) => () => void;
      };
      const contextBefore = LW.dashboardContext;
      // LW.useChartQuery re-runs its query on exactly this feed.
      LW.onDashboardContextChange(() => void LW.query("q"));
      await flush();
      const queries = () =>
        posted.filter((message) => (message as { type: string }).type === "lw:query");

      port.onmessage?.({ data: { type: "lw:stacked-change", stacked: true } });
      await flush();

      expect(isStacked()).toBe(true);
      expect(queries()).toEqual([]);
      expect(LW.dashboardContext).toBe(contextBefore);

      port.onmessage?.({
        data: { type: "lw:dashboard-context-change", dashboardContext: { theme: "light" } },
      });
      await flush();
      expect(queries()).toHaveLength(1);
    });
  });
});

describe("given a widget that reports its problem on every render", () => {
  /** @scenario "AC244 Widget actions: Investigate and Propose a fix show only while the widget reports its problem" */
  it("posts lw:signal only when the problem appears or goes, as a plain boolean", () => {
    const { win, parent, posted, dispatchInit } = evaluateShim();
    dispatchInit(parent, "export default () => null;");
    const LW = win.LW as { signal: (state: unknown) => void };

    LW.signal({ problem: true });
    LW.signal({ problem: true });
    LW.signal({ problem: false });
    LW.signal({});
    LW.signal({ problem: "yes" });
    LW.signal({ problem: true });

    const signals = posted.filter((message) => (message as { type?: string }).type === "lw:signal");
    expect(signals).toEqual([
      { type: "lw:signal", signal: { problem: true } },
      { type: "lw:signal", signal: { problem: false } },
      { type: "lw:signal", signal: { problem: true } },
    ]);
  });
});
