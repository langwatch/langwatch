/**
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import { describe, expect, it } from "vitest";

import { readEscapedLetters } from "../pii-escaped-letters.rules.ts";

describe("readEscapedLetters", () => {
  /** @scenario "Patterns read escaped JSON as the text it holds" */
  it.each([
    ["escaped once", "\\u00eb"],
    ["escaped twice, in capitals", "\\\\u00EB"],
    ["escaped three times", "\\\\\\\\u00eb"],
  ])("reads a letter %s and places every range back", (_, escape) => {
    const source = `Zo${escape} met Zo${escape}.`;
    const { text, sourceOf } = readEscapedLetters(source);
    const placed = (start: number, end: number) => {
      const range = sourceOf({ start, end });
      return source.slice(range.start, range.end);
    };

    expect(text).toBe("Zo\u00eb met Zo\u00eb.");
    expect(placed(0, 3)).toBe(`Zo${escape}`);
    expect(placed(2, 3)).toBe(escape);
    expect(placed(4, 7)).toBe("met");
    expect(placed(8, 11)).toBe(`Zo${escape}`);
    expect(placed(11, 12)).toBe(".");
  });

  it("gives a text without escapes back as it is", () => {
    const { text, sourceOf } = readEscapedLetters("Mira");

    expect(text).toBe("Mira");
    expect(sourceOf({ start: 1, end: 3 })).toEqual({ start: 1, end: 3 });
  });
});
