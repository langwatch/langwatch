/**
 * The `+` menu's item list.
 * @see modules/langy/specs/langy-image-attachments.feature
 */
import { describe, expect, it } from "vitest";

import { COMPOSER_PLUS_ITEMS } from "../composer.tsx";

describe("COMPOSER_PLUS_ITEMS", () => {
  /** @scenario The plus menu offers Attach an image */
  it("has unique ids and includes attach-image", () => {
    const ids = COMPOSER_PLUS_ITEMS.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toContain("attach-image");
  });

  /** @scenario The plus menu offers Attach an image */
  it("gives every item a label, an icon and an onSelect", () => {
    for (const item of COMPOSER_PLUS_ITEMS) {
      expect(item.label).not.toBe("");
      expect(item.icon).toBeTruthy();
      expect(typeof item.onSelect).toBe("function");
    }
  });
});
