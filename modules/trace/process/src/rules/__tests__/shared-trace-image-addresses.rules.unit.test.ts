import { describe, expect, it } from "vitest";

import { sharedTraceImageAddresses } from "../shared-trace-image-addresses.rules.ts";

describe("sharedTraceImageAddresses", () => {
  describe("given a payload whose text names outside pictures", () => {
    /** @scenario "A shared trace hands its viewer a short-lived signed address for each outside picture" */
    it("finds each address once, as markdown, a bare value or JSON inside a string names it", () => {
      const payload = {
        header: { input: "look at ![a cat](https://pics.test/cat.png) and that's all" },
        spansFull: [
          { output: "https://pics.test/dog.jpg" },
          { params: '{"image_url":{"url":"https://pics.test/cat.png"}}' },
          { input: { nested: ["<img src='https://pics.test/bird.webp'>"] } },
        ],
      };

      expect(sharedTraceImageAddresses(payload).toSorted()).toEqual([
        "https://pics.test/bird.webp",
        "https://pics.test/cat.png",
        "https://pics.test/dog.jpg",
      ]);
    });

    /** @scenario "A message's picture whose address holds brackets keeps its signed address" */
    it("keeps a whole address that holds brackets, as a value or JSON inside a string names it", () => {
      const bracketed = "https://pics.test/Cat_(sleeping).png";
      const payload = {
        spansFull: [
          { input: { image_url: { url: bracketed } } },
          { input: JSON.stringify([{ type: "binary", url: "https://pics.test/{dog}[1].png" }]) },
        ],
      };

      expect(sharedTraceImageAddresses(payload)).toEqual(
        expect.arrayContaining([bracketed, "https://pics.test/{dog}[1].png"]),
      );
    });

    /** @scenario "A message's picture whose address holds brackets keeps its signed address" */
    it("still finds a picture named inside a value that starts with an address and holds no space", () => {
      const glued = "https://docs.test/![cat](https://pics.test/cat.png)";

      expect(sharedTraceImageAddresses({ input: glued })).toEqual([
        glued,
        "https://pics.test/cat.png",
      ]);
    });

    /** @scenario "A message's picture whose address holds brackets keeps its signed address" */
    it("keeps a picture named inside the value even when it reads like the value's cut-off start", () => {
      const glued = "https://pics.test/Cat_(![cat](https://pics.test/Cat_))";

      expect(sharedTraceImageAddresses({ input: glued })).toEqual([
        glued,
        "https://pics.test/Cat_",
      ]);
    });

    /** @scenario "A message's picture whose address holds brackets keeps its signed address" */
    it("spends the last slot under the cap on the whole bracketed address, not its cut-off start", () => {
      const bracketed = "https://pics.test/Cat_(sleeping).png";
      const others = Array.from({ length: 99 }, (_, index) => `https://pics.test/${index}.png`);

      const addresses = sharedTraceImageAddresses([bracketed, ...others]);

      expect(addresses).toHaveLength(100);
      expect(addresses).toContain(bracketed);
      expect(addresses).not.toContain("https://pics.test/Cat_");
    });

    it("names no relative, data or other-scheme address", () => {
      const payload = ["/api/files/x", "data:image/png;base64,AAAA", "ftp://pics.test/cat.png"];

      expect(sharedTraceImageAddresses(payload)).toEqual([]);
    });

    it("leaves out an address too long to seal", () => {
      const long = `https://pics.test/${"a".repeat(2048)}.png`;

      expect(sharedTraceImageAddresses({ input: long })).toEqual([]);
    });

    /** @scenario "the image proxy signs only outside web addresses it can seal" */
    it("leaves out an address under the cap in characters but over it once encoded", () => {
      const wide = `https://pics.test/${"\u732b".repeat(1000)}.png`;

      expect(wide.length).toBeLessThan(2048);
      expect(sharedTraceImageAddresses({ input: wide })).toEqual([]);
    });

    it("signs at most a hundred addresses", () => {
      const many = Array.from({ length: 150 }, (_, index) => `https://pics.test/${index}.png`);

      expect(sharedTraceImageAddresses({ input: many.join(" ") })).toHaveLength(100);
    });
  });
});
