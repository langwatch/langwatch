/**
 * Langy pastes the dashboard-widgets kit above every widget it writes, so its helpers are
 * run here as the frame would run them: transpiled, with `LW` and the imports stubbed.
 * @see skills/recipes/dashboard-widgets/SKILL.mdx
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { compileFunction } from "node:vm";

import { transformSync } from "esbuild";
import { describe, expect, it } from "vitest";

import {
  buildChartFrameImportMap,
  CHART_FRAME_GLOBAL_EXPORTS,
} from "../../chart-frame/chart-frame-import-map.ts";

const REPO = fileURLToPath(new URL("../../../../../../../", import.meta.url));
const KIT_SOURCE = readFileSync(`${REPO}skills/recipes/dashboard-widgets/kit.jsx`, "utf8");

type KitElement = { type: unknown; props: Record<string, unknown> };
type Query = {
  isError?: boolean;
  isLoading?: boolean;
  data?: unknown;
  error?: { message: string };
};
type Signal = { problem: boolean };
type Kit = {
  statusOf: (input: {
    value: number | null;
    watch: number;
    act: number;
    higherIsWorse?: boolean;
  }) => string;
  versus: (input: { now: number | null; before: number | null }) => string;
  gate: (...queries: Query[]) => KitElement | null;
  empty: (why: string) => KitElement;
  HBars: (props: {
    rows: { name: string; value: number; prev?: number }[];
    label: (row: { name: string }) => string;
    value: (row: { value: number }) => number;
    prev?: (row: { prev?: number }) => number | undefined;
  }) => KitElement;
};

/** The JSX factory the kit is transpiled against: plain element objects, nothing rendered. */
const h = (
  type: unknown,
  props: Record<string, unknown> | null,
  ...children: unknown[]
): KitElement => ({
  type,
  props: { ...props, children: children.length === 1 ? children[0] : children },
});

function isElement(node: unknown): node is KitElement {
  if (typeof node !== "object" || node === null) return false;
  return "type" in node && "props" in node;
}

/** Expands function components so the tree holds only host elements and text. */
function expand(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(expand);
  if (!isElement(node)) return node;
  if (typeof node.type === "function") {
    const component = node.type as (props: unknown) => unknown;
    return expand(component(node.props));
  }
  return { ...node, props: { ...node.props, children: expand(node.props.children) } };
}

function textOf(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return isElement(node) ? textOf(node.props.children) : "";
}

function titlesOf(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(titlesOf);
  if (!isElement(node)) return [];
  const own = typeof node.props.title === "string" ? [node.props.title] : [];
  return [...own, ...titlesOf(node.props.children)];
}

/** Loads a fresh kit; `imports` and `signals` record what it required and signalled. */
function loadKit(): { kit: Kit; imports: string[]; signals: Signal[] } {
  const { code } = transformSync(KIT_SOURCE, {
    loader: "jsx",
    format: "cjs",
    jsx: "transform",
    jsxFactory: "h",
    treeShaking: false,
  });
  const imports: string[] = [];
  const signals: Signal[] = [];
  const requireStub = (specifier: string) => {
    imports.push(specifier);
    return {};
  };
  const LW = { signal: (signal: Signal) => signals.push(signal) };
  const body = `${code}\nreturn { statusOf, versus, gate, empty, HBars };`;
  const run = compileFunction(body, ["require", "module", "exports", "LW", "h"]);
  const kit = run(requireStub, { exports: {} }, {}, LW, h) as Kit;
  return { kit, imports, signals };
}

describe("the dashboard-widgets kit", () => {
  describe("when it is loaded into the widget frame", () => {
    it("imports only modules the frame serves from its own import map", () => {
      const { imports } = loadKit();
      const served = Object.keys(buildChartFrameImportMap().imports);

      expect(imports.length).toBeGreaterThan(0);
      for (const specifier of imports) expect(served).toContain(specifier);
    });

    it("names only Recharts exports the frame's Recharts global carries", () => {
      const clause = /import\s*\{([^}]*)\}\s*from\s*"recharts"/.exec(KIT_SOURCE)?.[1] ?? "";
      const names = clause
        .split(",")
        .map((name) => name.trim())
        .filter(Boolean);

      expect(names.length).toBeGreaterThan(0);
      for (const name of names) expect(CHART_FRAME_GLOBAL_EXPORTS.Recharts).toContain(name);
    });
  });

  describe("when statusOf reads a value", () => {
    it("reads a rise as worse by default", () => {
      const { statusOf } = loadKit().kit;

      expect(statusOf({ value: 0.5, watch: 1, act: 2 })).toBe("ok");
      expect(statusOf({ value: 1, watch: 1, act: 2 })).toBe("watch");
      expect(statusOf({ value: 2.5, watch: 1, act: 2 })).toBe("act");
      expect(statusOf({ value: null, watch: 1, act: 2 })).toBe("ok");
    });

    it("reads a drop as worse when higherIsWorse is false", () => {
      const { statusOf } = loadKit().kit;

      expect(statusOf({ value: 95, watch: 90, act: 70, higherIsWorse: false })).toBe("ok");
      expect(statusOf({ value: 80, watch: 90, act: 70, higherIsWorse: false })).toBe("watch");
      expect(statusOf({ value: 60, watch: 90, act: 70, higherIsWorse: false })).toBe("act");
    });
  });

  describe("when versus compares two periods", () => {
    it("says so when there is nothing to compare with", () => {
      expect(loadKit().kit.versus({ now: 5, before: null })).toBe(
        "No data last period to compare with",
      );
    });

    it("gives no percentage when the previous period was zero", () => {
      expect(loadKit().kit.versus({ now: 5, before: 0 })).toBe("Up from 0 last period");
    });

    it("words a rise and a drop with the percentage", () => {
      const { versus } = loadKit().kit;

      expect(versus({ now: 120, before: 100 })).toBe("Up 20% from 100 last period");
      expect(versus({ now: 80, before: 100 })).toBe("Down 20% from 100 last period");
    });

    it("says there is no data this period rather than 'same as' when now is missing", () => {
      expect(loadKit().kit.versus({ now: null, before: 100 })).toBe(
        "No data this period (100 last period)",
      );
    });

    it("says there is no data this period rather than NaN when now is undefined", () => {
      // wrong-typed input: widget code can pass undefined when a row is missing
      const result = loadKit().kit.versus({ now: undefined as unknown as null, before: 100 });

      expect(result.startsWith("No data this period")).toBe(true);
      expect(result).not.toContain("NaN");
    });
  });

  describe("when gate checks query state", () => {
    it("shows the error and clears the problem signal when a query fails", () => {
      const { kit, signals } = loadKit();
      const failed = { isError: true, data: null, error: { message: "boom" } };
      const face = kit.gate({ data: [] }, failed);

      expect(textOf(expand(face))).toBe("Couldn't load: boom");
      expect(signals).toEqual([{ problem: false }]);
    });

    it("shows loading and clears the problem signal while a query has no rows yet", () => {
      const { kit, signals } = loadKit();

      expect(textOf(expand(kit.gate({ isLoading: true, data: null })))).toBe("Loading…");
      expect(textOf(expand(kit.gate({ data: null })))).toBe("Loading…");
      expect(signals).toEqual([{ problem: false }, { problem: false }]);
    });

    it("steps aside once every query has rows, an empty list too", () => {
      const { kit, signals } = loadKit();

      expect(kit.gate({ data: [{ n: 1 }] }, { data: [] })).toBeNull();
      expect(signals).toEqual([]);
    });
  });

  describe("when empty renders", () => {
    it("says why and clears the problem signal", () => {
      const { kit, signals } = loadKit();

      const face = kit.empty("No traces in this period");

      expect(textOf(expand(face))).toBe("No traces in this period");
      expect(signals).toEqual([{ problem: false }]);
    });
  });

  describe("HBars", () => {
    const rows = [{ name: "gpt", value: 5, prev: 0 }];
    const label = (row: { name: string }) => row.name;
    const value = (row: { value: number }) => row.value;

    it("keeps the previous-period tick when the previous value is zero", () => {
      const bars = loadKit().kit.HBars({ rows, label, value, prev: (row) => row.prev });

      expect(titlesOf(expand(bars))).toContain("Previous period: 0");
    });

    it("draws no tick when there is no previous value", () => {
      const withPrev = loadKit().kit.HBars({ rows, label, value, prev: () => undefined });
      const withoutPrev = loadKit().kit.HBars({ rows, label, value });

      const ticks = (bars: KitElement) =>
        titlesOf(expand(bars)).filter((title) => title.startsWith("Previous period"));

      expect(ticks(withPrev)).toEqual([]);
      expect(ticks(withoutPrev)).toEqual([]);
    });
  });
});
