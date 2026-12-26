/**
 * What a permission card carries is cut to what the platform takes, with a
 * note of how much is not shown; text that fits is left alone.
 */

import { describe, expect, it } from "vitest";

import { CARD_LIMITS, fitForCard, patternsForCard, segmentsForCard } from "../card-fit";

describe("given text for a permission card", () => {
  /** @scenario "A line is read where bash ends it" */
  it("leaves text that fits, and cuts longer text to the limit with how much is not shown", () => {
    expect(fitForCard({ text: "ls", limit: 10 })).toBe("ls");
    expect(CARD_LIMITS).toEqual({ text: 4_000, label: 500, segments: 50 });
    const at = "a".repeat(4_000);
    expect(fitForCard({ text: at, limit: 4_000 })).toBe(at);
    const cut = fitForCard({ text: `${at}b`, limit: 4_000 });
    expect(cut.length).toBeLessThanOrEqual(4_000);
    const hidden = Number(/(\d+) more characters not shown/.exec(cut)?.[1]);
    expect(cut.indexOf(" …") + hidden).toBe(4_001);
    for (const limit of [100, 101]) {
      const emoji = fitForCard({ text: "🙂".repeat(300), limit });
      expect(emoji.length).toBeLessThanOrEqual(limit);
      expect(emoji).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    }
  });

  /** @scenario "A line is read where bash ends it" */
  it("fits each segment and each pattern an answer names", () => {
    const segments = Array.from({ length: 60 }, () => ({
      command: "x".repeat(5_000),
      pattern: "y".repeat(600),
      readOnly: false,
    }));
    const fitted = segmentsForCard(segments);
    expect(fitted).toHaveLength(50);
    for (const segment of fitted) {
      expect(segment.command.length).toBeLessThanOrEqual(4_000);
      expect(segment.pattern.length).toBeLessThanOrEqual(500);
    }
    const patterns = patternsForCard(segments.map((segment) => segment.pattern));
    expect(patterns).toHaveLength(50);
    expect(patterns.every((pattern) => pattern.length <= 500)).toBe(true);
  });
});
