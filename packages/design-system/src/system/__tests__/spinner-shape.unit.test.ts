/**
 * jsdom drops Chakra's layered CSS, so this reads the recipe every Spinner is drawn from.
 * Spec: packages/design-system/specs/spinner-shape.feature
 */
import { describe, expect, it } from "vitest";

import { system } from "../create-system.ts";

describe("given a row with a small spinner and a sentence long enough to wrap", () => {
  /** @scenario "A spinner beside text that wraps keeps its width" */
  it("the spinner does not shrink to make room for the text", () => {
    const base = system.getRecipe("spinner")?.base;

    expect(base).toMatchObject({ flexShrink: 0, width: "var(--spinner-size)" });
  });
});
