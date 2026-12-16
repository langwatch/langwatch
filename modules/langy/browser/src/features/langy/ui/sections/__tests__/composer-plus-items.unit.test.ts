/**
 * The `+` menu's item list.
 * @see modules/langy/specs/langy-image-attachments.feature
 */
import { describe, expect, it, vi } from "vitest";

import { COMPOSER_PLUS_ITEMS } from "../composer.tsx";

describe("COMPOSER_PLUS_ITEMS", () => {
  /** @scenario The plus menu offers Attach an image */
  it("selecting attach-image opens the image picker", () => {
    const item = COMPOSER_PLUS_ITEMS.find((candidate) => candidate.id === "attach-image");
    const pickImages = vi.fn();

    item?.onSelect({ pickImages } as never);

    expect(item?.label).toBe("Attach an image");
    expect(pickImages).toHaveBeenCalledTimes(1);
  });
});
