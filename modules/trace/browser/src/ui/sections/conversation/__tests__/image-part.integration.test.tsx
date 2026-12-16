/**
 * @vitest-environment jsdom
 */
import { SignedImageProxyUrlsProvider } from "@langwatch/design-system/external-image";
import { renderWithDesignSystem } from "@langwatch/design-system/testing";
import { screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const { mint } = vi.hoisted(() => ({ mint: vi.fn() }));

vi.mock("../../../../behavior/stored-object/use-stored-object-url.ts", () => ({
  useStoredObjectUrl: mint,
}));

import { ImagePart } from "../parts.tsx";

const part = { kind: "image", id: "img-1", src: "/api/files/p1/i1", role: "user" } as const;

const renderPart = () => renderWithDesignSystem(<ImagePart part={part} />);

describe("ImagePart", () => {
  describe("given the stored image's URL mints", () => {
    it("loads the image from the minted URL", () => {
      mint.mockReturnValue({ status: "ready", url: "/api/stored-objects/i1/content?sig=abc" });
      renderPart();

      expect(screen.getByAltText("Image from user")).toHaveAttribute(
        "src",
        "/api/stored-objects/i1/content?sig=abc",
      );
      expect(mint).toHaveBeenCalledWith({ reference: "/api/files/p1/i1" });
    });
  });

  describe("given the URL is still minting", () => {
    it("draws no image, so nothing shows broken", () => {
      mint.mockReturnValue({ status: "pending" });
      renderPart();

      expect(screen.queryByAltText("Image from user")).toBeNull();
      expect(screen.queryByText("Image unavailable")).toBeNull();
    });
  });

  describe("given the URL cannot be minted", () => {
    it("says the image is unavailable instead of drawing a broken one", () => {
      mint.mockReturnValue({ status: "failed" });
      renderPart();

      expect(screen.queryByAltText("Image from user")).toBeNull();
      expect(screen.getByText("Image unavailable")).toBeInTheDocument();
    });
  });

  describe("given the picture lives at an outside address", () => {
    const CAT = "https://pics.test/cat.png";
    const outside = { ...part, src: CAT };

    /** @scenario "A message's picture at an outside address loads through the image proxy" */
    it("loads it through the image proxy, never from the outside host", () => {
      mint.mockReturnValue({ status: "ready", url: CAT });
      renderWithDesignSystem(<ImagePart part={outside} />);

      expect(screen.getByAltText("Image from user")).toHaveAttribute(
        "src",
        "/api/image-proxy?url=https%3A%2F%2Fpics.test%2Fcat.png",
      );
    });

    /** @scenario "A message's picture at an outside address in a shared trace loads from its signed address" */
    it("on a share page loads it from the signed address the page was handed", () => {
      mint.mockReturnValue({ status: "ready", url: CAT });
      renderWithDesignSystem(
        <SignedImageProxyUrlsProvider value={{ [CAT]: "/api/share/picture?sig=sealed-cat" }}>
          <ImagePart part={outside} />
        </SignedImageProxyUrlsProvider>,
      );

      expect(screen.getByAltText("Image from user")).toHaveAttribute(
        "src",
        "/api/share/picture?sig=sealed-cat",
      );
    });
  });

  describe("given a stored picture whose URL mints as an absolute storage address", () => {
    it("loads it from that address as minted, not through the image proxy", () => {
      mint.mockReturnValue({ status: "ready", url: "https://bucket.example/obj?sig=x" });
      renderPart();

      expect(screen.getByAltText("Image from user")).toHaveAttribute(
        "src",
        "https://bucket.example/obj?sig=x",
      );
    });
  });

  describe("given a protocol-relative picture address", () => {
    /** @scenario "A protocol-relative picture address never loads from the outside host" */
    it.each([
      "//attacker.example/p.png",
      "/\\attacker.example/p.png",
      "/\t/attacker.example/p.png",
    ])("sends %j to the image proxy rather than letting the browser resolve it", (src) => {
      mint.mockReturnValue({ status: "ready", url: src });
      renderWithDesignSystem(<ImagePart part={{ ...part, src }} />);

      expect(screen.getByAltText("Image from user")).toHaveAttribute(
        "src",
        `/api/image-proxy?url=${encodeURIComponent(src)}`,
      );
    });
  });
});
