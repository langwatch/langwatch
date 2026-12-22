/** The card's computed ground in real Chromium: a half-strength tint and no blur. */
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { Card } from "../src/primitives.ts";
import { renderWithDesignSystem } from "../src/testing/index.tsx";

afterEach(cleanup);

describe("a card in a browser", () => {
  /** @scenario "A card shows its ground through a half-strength tint without blurring it" */
  it.each(["outline", "elevated", "showcase"] as const)(
    "draws the %s card at half strength with no blur",
    (variant) => {
      renderWithDesignSystem(<Card.Root variant={variant} data-testid="card" />);

      const style = getComputedStyle(screen.getByTestId("card"));
      expect(style.backdropFilter).toBe("none");
      expect(style.backgroundColor).toMatch(/\/ 0\.5\)$/);
    },
  );
});
