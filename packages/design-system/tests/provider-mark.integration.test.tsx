// @vitest-environment jsdom
// Spec: packages/design-system/specs/provider-mark.feature

import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { ProviderMark } from "../src/components/brand/provider-mark.tsx";
import { renderWithDesignSystem } from "../src/testing/index.tsx";

afterEach(() => cleanup());

describe("ProviderMark", () => {
  describe("given a provider the design system holds a mark for", () => {
    /** @scenario A known provider wears its own mark at the size it is given */
    it.each([
      ["google", "0 0 24 24", "#4285F4"],
      ["github", "0 0 98 96", "currentColor"],
      ["gitlab", "0 0 24 24", "#FC6D26"],
      ["azure-ad", "0 0 21 21", "#F25022"],
      ["microsoft", "0 0 21 21", "#F25022"],
      ["claude", "0 0 24 24", "#D97757"],
    ])(
      "draws the %s mark, its own drawing, with box and svg at the size given",
      (provider, viewBox, fill) => {
        renderWithDesignSystem(<ProviderMark provider={provider} size={18} />);

        const box = screen.getByTestId(`provider-mark-${provider}`);
        expect(getComputedStyle(box).width).toBe("18px");
        expect(getComputedStyle(box).height).toBe("18px");
        const svg = box.querySelector("svg");
        expect(svg?.getAttribute("width")).toMatch(/^18(px)?$/);
        expect(svg?.getAttribute("height")).toMatch(/^18(px)?$/);
        expect(svg?.getAttribute("viewBox")).toBe(viewBox);
        expect(svg?.querySelector("[fill]")?.getAttribute("fill")).toBe(fill);
      },
    );
  });

  describe("given a provider the design system holds no mark for", () => {
    /** @scenario A provider with no mark of its own wears the neutral key */
    it("draws the neutral key", () => {
      renderWithDesignSystem(<ProviderMark provider="okta" />);

      const svg = screen.getByTestId("provider-mark-okta").querySelector("svg");
      expect(svg?.classList.contains("lucide-key-round")).toBe(true);
      expect(svg?.getAttribute("width")).toBe("16");
    });
  });
});
