/**
 * @vitest-environment jsdom
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { renderWithDesignSystem } from "../../../testing/index.tsx";
import {
  ExternalImage,
  getProxiedImageUrl,
  SignedImageProxyUrlsProvider,
} from "../external-image.tsx";

const CAT = "https://pics.test/cat.png";

afterEach(cleanup);

describe("ExternalImage", () => {
  describe("given a page that holds no signed addresses", () => {
    it("loads an outside picture through the signed-in image proxy", () => {
      renderWithDesignSystem(<ExternalImage src={CAT} alt="a cat" dontLinkify />);

      expect(screen.getByRole("img", { name: "a cat" })).toHaveAttribute(
        "src",
        "/api/image-proxy?url=https%3A%2F%2Fpics.test%2Fcat.png",
      );
    });
  });

  describe("given a share page that was handed a signed address for the picture", () => {
    /** @scenario "An anonymous viewer of a public link sees the trace's outside pictures" */
    it("loads it from the signed address", () => {
      renderWithDesignSystem(
        <SignedImageProxyUrlsProvider value={{ [CAT]: "/api/share/picture?sig=sealed-cat" }}>
          <ExternalImage src={CAT} alt="a cat" dontLinkify />
        </SignedImageProxyUrlsProvider>,
      );

      expect(screen.getByRole("img", { name: "a cat" })).toHaveAttribute(
        "src",
        "/api/share/picture?sig=sealed-cat",
      );
    });
  });
});

describe("getProxiedImageUrl", () => {
  it("leaves this origin's own paths and inline pictures as they are", () => {
    expect(getProxiedImageUrl("/api/files/p1/i1")).toBe("/api/files/p1/i1");
    expect(getProxiedImageUrl("data:image/png;base64,AAAA")).toBe("data:image/png;base64,AAAA");
  });

  it.each(["//attacker.example/p.png", "/\\attacker.example/p.png", "/\n/attacker.example/p.png"])(
    "sends the protocol-relative %j through the proxy, which refuses it",
    (url) => {
      expect(getProxiedImageUrl(url)).toBe(`/api/image-proxy?url=${encodeURIComponent(url)}`);
    },
  );
});
