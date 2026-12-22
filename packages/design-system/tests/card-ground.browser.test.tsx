/** The card's computed ground in real Chromium: the card colour at half strength and no blur. */
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { Box, Card } from "../src/primitives.ts";
import { renderWithDesignSystem } from "../src/testing/index.tsx";

function setMode({ mode }: { mode: "light" | "dark" }) {
  document.documentElement.classList.toggle("dark", mode === "dark");
  document.documentElement.style.colorScheme = mode;
}

afterEach(() => {
  cleanup();
  setMode({ mode: "light" });
});

describe("a card in a browser", () => {
  // Dark too: in light, bg.card is the same white as bg.panel and bg.surface.
  describe.each(["light", "dark"] as const)("given %s mode", (mode) => {
    /** @scenario "A card shows its ground through a half-strength tint without blurring it" */
    it.each(["outline", "elevated", "showcase"] as const)(
      "draws the %s card in the card colour at half strength with no blur",
      (variant) => {
        setMode({ mode });
        renderWithDesignSystem(
          <>
            <Card.Root variant={variant} data-testid="card" />
            <Box bg="bg.card/50" data-testid="half-strength-token" />
          </>,
        );

        const style = getComputedStyle(screen.getByTestId("card"));
        const token = getComputedStyle(screen.getByTestId("half-strength-token"));
        expect(style.backdropFilter).toBe("none");
        expect(style.backgroundColor).toMatch(/\/ 0\.5\)$/);
        expect(style.backgroundColor).toBe(token.backgroundColor);
      },
    );
  });
});
