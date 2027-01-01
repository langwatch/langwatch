/** Spec: modules/data-privacy/specs/pii-local-names.feature */
import { describe, expect, it } from "vitest";

import { findEssentialPii } from "../essentialPii.ts";
import { findNamedIds } from "../namedIds.ts";
import { BANK_CODE_NAMES, CITIZEN_NUMBER_NAMES, ID_NAMES, LINK_WORDS } from "../namedIdWords.ts";
import { NUMBERS_THAT_GO, TEXTS_THAT_STAY } from "./madeUpNumbers.fixture.ts";

type Range = { start: number; end: number };

/** Whether every letter and digit of the number stands in a range that is hidden. */
function isHidden({ text, number }: { text: string; number: string }): boolean {
  const ranges: Range[] = [...findNamedIds({ text }), ...findEssentialPii({ text })];
  const from = text.indexOf(number);
  return Array.from(number).every((sign, at) => {
    const place = from + at;
    return !/[A-Za-z0-9]/.test(sign) || ranges.some((r) => r.start <= place && place < r.end);
  });
}

const markedIn = (marked: string) => ({
  text: marked.replaceAll(/[‹›]/g, ""),
  number: /‹([^›]+)›/.exec(marked)?.[1] ?? "",
});

describe("the words that name an identifier", () => {
  /** @scenario "A number straight after the words that name it is hidden" */
  it.each(NUMBERS_THAT_GO)("hide the number in %j", (marked) => {
    expect(isHidden(markedIn(marked))).toBe(true);
  });

  /** @scenario "Fields that are no personal number stay readable" */
  it.each(TEXTS_THAT_STAY)("leave %j as it is", (text) => {
    expect(findNamedIds({ text })).toEqual([]);
  });

  it.each([
    ["ID_NAMES", ID_NAMES],
    ["LINK_WORDS", LINK_WORDS],
    ["BANK_CODE_NAMES", BANK_CODE_NAMES],
    ["CITIZEN_NUMBER_NAMES", CITIZEN_NUMBER_NAMES],
  ])("%s hold no entry that matches nothing, captures or repeats without end", (_, entries) => {
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(new RegExp(`^(?:${entry})$`, "iu").test("")).toBe(false);
      expect(entry).not.toMatch(/\((?!\?)|[*+]|\{\d+,\}/);
    }
  });
});
