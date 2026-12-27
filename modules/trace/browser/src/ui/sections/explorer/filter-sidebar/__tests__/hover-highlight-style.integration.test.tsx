/**
 * @vitest-environment jsdom
 * @see packages/browser-host/specs/product-analytics-masking.feature
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { useFacetHoverStore } from "../../../../../features/facet/behavior/facet-hover.store.ts";
import { HoverHighlightStyle } from "../hover-highlight-style.tsx";

describe("HoverHighlightStyle", () => {
  afterEach(() => {
    cleanup();
    useFacetHoverStore.getState().clearHover();
  });

  /** @scenario "A recording keeps the design of the page and none of its words" */
  it("marks the style that quotes the hovered value, so a recording leaves it out", () => {
    useFacetHoverStore.getState().setHoveredFacet({ field: "user", value: "Ada" });

    render(<HoverHighlightStyle />);

    const quoting = [...document.querySelectorAll("style")].filter((style) =>
      style.textContent?.includes("Ada"),
    );
    expect(quoting).toHaveLength(1);
    expect(quoting[0]?.matches("style[data-quotes-content]")).toBe(true);
  });
});
