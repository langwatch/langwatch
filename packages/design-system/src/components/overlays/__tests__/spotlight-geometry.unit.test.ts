/** Where a tour's words stand. Spec: packages/design-system/specs/spotlight-tour.feature */
import { describe, expect, it } from "vitest";

import { captionPointOf, litRectOf } from "../spotlight-geometry.ts";

const view = { innerWidth: 1200, innerHeight: 800 };

describe("captionPointOf", () => {
  /** @scenario "A tour's words stand beside the lit part and inside the window" */
  it.each([
    ["right of a part at the left", { x: 20, y: 100, w: 600, h: 200 }, { x: 634, y: 100 }],
    ["left of a part at the right", { x: 700, y: 100, w: 480, h: 200 }, { x: 346, y: 100 }],
    ["below a part across the top", { x: 20, y: 20, w: 1160, h: 200 }, { x: 20, y: 234 }],
    ["above a part across the bottom", { x: 20, y: 500, w: 1160, h: 290 }, { x: 20, y: 336 }],
    ["in the corner of a full page", { x: 8, y: 8, w: 1184, h: 784 }, { x: 838, y: 628 }],
  ])("stands %s", (_where, spot, point) => {
    const at = captionPointOf({ spot, view, width: 340 });
    expect(at).toEqual(point);
    expect(at.x + 340).toBeLessThanOrEqual(view.innerWidth);
    expect(at.y + 150).toBeLessThanOrEqual(view.innerHeight);
  });
});

describe("litRectOf", () => {
  it("cuts a part taller than the window to what is seen", () => {
    const box = { left: 100, top: -300, right: 700, bottom: 2000 };
    expect(litRectOf({ box, view })).toEqual({ x: 92, y: 8, w: 616, h: 784 });
  });
});
