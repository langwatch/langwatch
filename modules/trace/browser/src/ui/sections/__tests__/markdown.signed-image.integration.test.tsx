/**
 * @vitest-environment jsdom
 */
import { SignedImageProxyUrlsProvider } from "@langwatch/design-system/external-image";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import "@testing-library/jest-dom/vitest";

import { Markdown } from "../markdown.tsx";

const CAT = "https://pics.test/cat.png";

afterEach(cleanup);

describe("Markdown on a share page that holds a signed address for a picture", () => {
  describe("when the picture's markdown carries a title", () => {
    /** @scenario "A titled markdown picture in a shared trace still loads from its signed address" */
    it("draws it from the signed address for its source alone, keeping the title", () => {
      renderWithDesignSystem(
        <SignedImageProxyUrlsProvider value={{ [CAT]: "/api/image-proxy/signed?sig=sealed-cat" }}>
          <Markdown>{`![a cat](${CAT} "A sleeping cat")`}</Markdown>
        </SignedImageProxyUrlsProvider>,
      );

      const picture = screen.getByRole("img", { name: "a cat" });
      expect(picture).toHaveAttribute("src", "/api/image-proxy/signed?sig=sealed-cat");
      expect(picture).toHaveAttribute("title", "A sleeping cat");
    });
  });

  describe("when the picture has no signed address", () => {
    it("draws it through the signed-in image proxy", () => {
      renderWithDesignSystem(<Markdown>{"![a dog](https://pics.test/dog.png)"}</Markdown>);

      expect(screen.getByRole("img", { name: "a dog" })).toHaveAttribute(
        "src",
        "/api/image-proxy?url=https%3A%2F%2Fpics.test%2Fdog.png",
      );
    });
  });
});
