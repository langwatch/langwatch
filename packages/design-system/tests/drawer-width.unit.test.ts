// @vitest-environment node
/** @see packages/design-system/specs/drawer-resize.feature */
import { describe, expect, it } from "vitest";

import { drawerWidthBounds, drawerWidthStyle } from "../src/overlays/drawer-width.ts";

describe("drawerWidthBounds", () => {
  describe("given a 1000px window and no docked panel", () => {
    it("lets a drag reach 90% of it, and a remembered width fill all but the margins", () => {
      expect(drawerWidthBounds({ viewport: 1000, inset: 0 })).toEqual({
        min: 360,
        max: 900,
        fit: 984,
      });
    });
  });

  describe("given a docked panel taking 400px", () => {
    it("keeps the drawer out from under the panel", () => {
      expect(drawerWidthBounds({ viewport: 1000, inset: 400 })).toEqual({
        min: 360,
        max: 584,
        fit: 584,
      });
    });
  });

  describe("given a window narrower than the minimum", () => {
    it("never goes under the minimum", () => {
      expect(drawerWidthBounds({ viewport: 300, inset: 0 })).toEqual({
        min: 360,
        max: 360,
        fit: 360,
      });
    });
  });
});

describe("drawerWidthStyle", () => {
  it("leaves a drawer at its default width untouched", () => {
    expect(drawerWidthStyle(null)).toEqual({});
  });

  it("sets the width and lifts the maximum from md up, and a phone sheet fills the screen", () => {
    expect(drawerWidthStyle(640)).toEqual({
      width: { base: "100%", md: "640px" },
      maxWidth: { base: "100%", md: "none" },
    });
  });
});
