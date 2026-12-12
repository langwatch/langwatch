/**
 * @see modules/agent/specs/scenario-connector-agent.feature
 */
import { describe, expect, it } from "vitest";

import { expandLabel, previewWindow } from "../connector-code-preview.ts";

const numbered = (count: number) =>
  Array.from({ length: count }, (_, index) => `line ${index + 1}`).join("\n");

const LONG_CODE = [
  "import os",
  "",
  "class Code:",
  "    def __call__(self, input: dict):",
  ...Array.from({ length: 8 }, (_, index) => `        step_${index + 1}()`),
  "",
].join("\n");

describe("previewWindow", () => {
  describe("given a block with imports above its __call__ and more lines below the window", () => {
    /** @scenario "A trimmed preview says how many lines are hidden and expands in place" */
    it("starts at the signature, shows five lines and counts what is hidden each side", () => {
      const window = previewWindow({ code: LONG_CODE, errorLine: undefined });

      expect(window.firstLine).toBe(4);
      expect(window.code.split("\n")).toHaveLength(5);
      expect(window.hiddenAbove).toBe(3);
      expect(window.hiddenBelow).toBe(4);
    });

    /** @scenario "A trimmed preview says how many lines are hidden and expands in place" */
    it("opens the side asked for, in full, and counts it as no longer hidden", () => {
      const above = previewWindow({ code: LONG_CODE, errorLine: undefined, showAbove: true });
      expect(above.firstLine).toBe(1);
      expect(above.code.startsWith("import os\n")).toBe(true);
      expect(above.hiddenAbove).toBe(0);
      expect(above.hiddenBelow).toBe(4);

      const both = previewWindow({
        code: LONG_CODE,
        errorLine: undefined,
        showAbove: true,
        showBelow: true,
      });
      expect(both.code).toBe(LONG_CODE.replace(/\n+$/, ""));
      expect(both.hiddenAbove).toBe(0);
      expect(both.hiddenBelow).toBe(0);
    });
  });

  describe("given a block that fits the window", () => {
    /** @scenario "A trimmed preview says how many lines are hidden and expands in place" */
    it("hides nothing, ignoring trailing newlines", () => {
      const window = previewWindow({ code: "a\nb\n\n\n", errorLine: undefined });

      expect(window).toEqual({ code: "a\nb", firstLine: 1, hiddenAbove: 0, hiddenBelow: 0 });
    });
  });

  describe("given a failing line outside the window", () => {
    it("moves the window to sit around it", () => {
      const window = previewWindow({ code: numbered(30), errorLine: 20 });

      expect(window.firstLine).toBe(18);
      expect(window.code.split("\n")).toContain("line 20");
      expect(window.hiddenAbove).toBe(17);
      expect(window.hiddenBelow).toBe(8);
    });
  });
});

describe("expandLabel", () => {
  /** @scenario "A trimmed preview says how many lines are hidden and expands in place" */
  it("names the count and the side, singular for one line", () => {
    expect(expandLabel({ hidden: 3, side: "above" })).toBe("Show 3 lines above");
    expect(expandLabel({ hidden: 1, side: "above" })).toBe("Show 1 line above");
    expect(expandLabel({ hidden: 7, side: "below" })).toBe("Show 7 more lines");
  });
});
