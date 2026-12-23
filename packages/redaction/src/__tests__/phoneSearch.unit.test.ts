/** Spec: specs/data-privacy/redaction-json-escapes.feature */
import { findPhoneNumbersInText, PhoneNumberMatcher } from "libphonenumber-js";
import { describe, expect, it } from "vitest";

import { redactStringNative } from "../contentRedaction.ts";
import { PhoneSearch } from "../phoneSearch.ts";

const GROUPS = ["0", "1", "011", "011 44", "+1", "+44", "＋", "415", "310", "246", "５５", "x"];
const NUMBERS = [
  "4155550123",
  "415 555 0123",
  "3101234",
  "0203881234",
  "20 7946 0123",
  "7",
  "1234",
];
const BETWEEN = [
  "",
  " ",
  "-",
  ".",
  ", ",
  ") ",
  "(",
  "/",
  " ext. ",
  "#",
  "\n",
  "\t",
  "a",
  "$",
  "  ",
];

/** The same texts on every run: parts picked by a fixed sequence. */
function generatedTexts(count: number): string[] {
  let seed = 7919;
  const pick = (parts: readonly string[]): string => {
    seed = (seed * 48271) % 2147483647;
    return parts[seed % parts.length]!;
  };
  return Array.from({ length: count }, () =>
    Array.from({ length: 4 }, () => pick(GROUPS) + pick(BETWEEN) + pick(NUMBERS) + pick(BETWEEN)),
  ).map((parts) => parts.join(""));
}

const positionsOf = (found: readonly { startsAt: number; endsAt: number }[]) =>
  found.map(({ startsAt, endsAt }) => [startsAt, endsAt]);

describe("PhoneSearch", () => {
  /** @scenario "Phone numbers are looked up once however often they are read" */
  it("finds what the library finds, also on a second reading", () => {
    const phones = new PhoneSearch();
    const texts = generatedTexts(500);
    let withNumber = 0;

    for (const text of texts) {
      const expected = positionsOf(findPhoneNumbersInText(text, { defaultCountry: "US" }));
      if (expected.length > 0) withNumber++;
      expect(positionsOf(phones.inText(text)), text).toEqual(expected);
      expect(positionsOf(phones.inText(text)), text).toEqual(expected);
    }
    expect(withNumber).toBeGreaterThan(100);
  });

  /** @scenario "Phone numbers are looked up once however often they are read" */
  it("asks the library at most once per number", () => {
    const library = PhoneNumberMatcher.prototype;
    const parseAndVerify: unknown = Reflect.get(library, "parseAndVerify");
    if (typeof parseAndVerify !== "function") throw new Error("the library has no such method");
    let asked = 0;
    Object.assign(library, {
      parseAndVerify(...candidate: unknown[]): unknown {
        asked++;
        return parseAndVerify.apply(this, candidate);
      },
    });
    const policy = {
      pii: { level: "essential", entities: [], exceptPatterns: [] },
      secrets: { enabled: true, customPatterns: [] },
    } as const;
    const redact = (content: string) =>
      redactStringNative({ text: JSON.stringify({ content }), policy }).text;
    try {
      const decimals = Array.from({ length: 500 }, (_, i) => `0.${10_000_000 + i * 7919}`);
      redact(`log\napi_key=${"xWeQJKUFkrW5JNVZ"}mDG6 ${decimals.join(", ")}`);
      expect(asked).toBeLessThanOrEqual(decimals.length);
      asked = 0;

      const phones = Array.from({ length: 200 }, (_, i) => `+1 415 555 ${1000 + i}`);
      expect(redact(`log ${phones.join(" | ")}\n${phones.join(" | ")}`)).not.toContain("415");
      expect(asked).toBeLessThanOrEqual(phones.length * 1.1);
    } finally {
      Object.assign(library, { parseAndVerify });
    }
  });
});
