/** @vitest-environment node */
import { describe, expect, it } from "vitest";

import { createQuoteMatcher } from "../trace-quote-matcher.rules.ts";

const SHARED = "https://files.example.com/projects/support/attachments/";

describe("createQuoteMatcher", () => {
  describe("given many quotes that open the same way", () => {
    it("reads a long text of near matches without comparing every quote each time", () => {
      const quotes = Array.from({ length: 20_000 }, (_, index) => `${SHARED}hidden-${index}.`);
      const text = Array.from({ length: 20_000 }, (_, index) => `${SHARED}shown-${index}.`).join(
        " ",
      );
      const matches = createQuoteMatcher(quotes);

      const startedAt = performance.now();
      const isQuoted = matches(text);
      const elapsedMs = performance.now() - startedAt;

      expect(isQuoted).toBe(false);
      // Comparing every quote at every link takes 400 million comparisons of a long prefix.
      expect(elapsedMs).toBeLessThan(3_000);
      expect(matches(`${text} ${SHARED}hidden-19999.`)).toBe(true);
    });

    it("answers as a search for each quote does", () => {
      const quotes = [
        ...Array.from({ length: 100 }, (_, index) => `${SHARED}${index * 3}`),
        `${SHARED}15/page`,
        `${SHARED}2é`,
        `${SHARED}2é/😀`,
        "短い",
      ];
      const texts = [
        ...Array.from({ length: 320 }, (_, index) => `See ${SHARED}${index}, please.`),
        ...quotes,
        ...quotes.map((quote) => quote.slice(0, -1)),
        SHARED,
        `${SHARED}${SHARED}3`,
        "これは短い文です",
        "",
      ];
      const matches = createQuoteMatcher(quotes);

      expect(texts.map((text) => matches(text))).toEqual(
        texts.map((text) => quotes.some((quote) => text.includes(quote))),
      );
    });
  });
});
