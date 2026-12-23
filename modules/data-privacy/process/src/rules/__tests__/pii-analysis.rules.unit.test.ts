import { describe, expect, it } from "vitest";

import {
  analysisWindowsOf,
  clearingOfAnswer,
  isPronounName,
  withoutPronounNames,
  redactSparingNamesAndPlaces,
} from "../pii-analysis.rules.ts";

const PHONE = { entity_type: "PHONE_NUMBER", start: 18, end: 29, score: 0.75 };

describe("analysisWindowsOf", () => {
  it("leaves a text of one window whole", () => {
    const text = "x".repeat(250_000);

    expect(analysisWindowsOf(text)).toEqual([text]);
  });

  it("cuts after whitespace, so no word is split, and joins back to the text", () => {
    const text = "lorem ipsum ".repeat(50_000);

    const windows = analysisWindowsOf(text);

    expect(windows).toHaveLength(3);
    expect(windows.join("")).toBe(text);
    expect(windows.every((window) => window.length <= 250_000 && window.endsWith(" "))).toBe(true);
  });

  /** @scenario "A pass ends at the best separator before its limit" */
  it.each([
    ["an email address in JSON without spaces", '","email":"', "ana@example.com", '"}'],
    ["an email address in a list without spaces", ",", "ana@example.com", ",next"],
    ["a name in a list", "Rui Costa, ", "Ana Silva", ", next"],
    ["a name in prose", "and then he left. ", "Ana Silva", " said so"],
  ])("keeps %s in one window", (_what, before, value, after) => {
    const padding = "x".repeat(249_995 - before.length);

    const windows = analysisWindowsOf(`${padding}${before}${value}${after}`);

    expect(windows).toEqual([`${padding}${before}`, `${value}${after}`]);
  });

  it("never cuts a surrogate pair in two", () => {
    const text = `x${"\u{1F600}".repeat(130_000)}`;

    const windows = analysisWindowsOf(text);

    expect(windows.join("")).toBe(text);
    expect(windows[0]).toHaveLength(249_999);
  });
});

describe("redactSparingNamesAndPlaces", () => {
  describe("given only name and place findings", () => {
    it("leaves the text unchanged", () => {
      expect(
        redactSparingNamesAndPlaces({
          text: "claude-sonnet-4-6",
          findings: [
            { entity_type: "PERSON", start: 0, end: 6, score: 0.85 },
            { entity_type: "LOCATION", start: 7, end: 13, score: 0.6 },
          ],
        }),
      ).toEqual({ kind: "unchanged" });
    });
  });

  describe("given two overlapping non-name findings", () => {
    /** @scenario "Overlapping findings in a model name are redacted as one span" */
    it("replaces the whole overlapping span with one marker", () => {
      const result = redactSparingNamesAndPlaces({
        text: "id-4111111111111111-x",
        findings: [
          { entity_type: "US_BANK_NUMBER", start: 3, end: 15, score: 0.5 },
          { entity_type: "CREDIT_CARD", start: 3, end: 19, score: 1 },
        ],
      });

      expect(result).toEqual({ kind: "redacted", text: "id-[CREDIT_CARD]-x" });
    });

    it("never leaves the tail of a partial overlap readable", () => {
      const result = redactSparingNamesAndPlaces({
        text: "a-1234567890-b",
        findings: [
          { entity_type: "PHONE_NUMBER", start: 2, end: 8, score: 0.9 },
          { entity_type: "US_BANK_NUMBER", start: 5, end: 12, score: 0.5 },
        ],
      });

      expect(result).toEqual({ kind: "redacted", text: "a-[PHONE_NUMBER]-b" });
    });
  });

  describe("given a text the analysis service would have rewritten first", () => {
    it.each([
      ["surrounding whitespace", " claude-sonnet-4-6"],
      ["an escape the JSON unfolding would change", "model\\n4"],
      ["a character outside the BMP", "model-\u{1F600}"],
      ["a leading next-line character", "\u0085claude-sonnet-4-6"],
      ["a leading file separator", "\u001cclaude-sonnet-4-6"],
      ["a leading unit separator", "\u001fclaude-sonnet-4-6"],
      ["a trailing next-line character", "claude-sonnet-4-6\u0085"],
      ["a space before a next-line character", " \u0085claude-sonnet-4-6"],
    ])("cannot place the findings when it has %s", (_why, text) => {
      expect(redactSparingNamesAndPlaces({ text, findings: [PHONE] })).toEqual({
        kind: "unplaceable",
      });
    });
  });

  describe("given findings that are not in the expected shape", () => {
    it.each([
      ["missing", undefined],
      ["not a list", { start: 0 }],
      ["missing a position", [{ entity_type: "PHONE_NUMBER", score: 1 }]],
    ])("cannot place them when they are %s", (_why, findings) => {
      expect(redactSparingNamesAndPlaces({ text: "claude-sonnet-4-6", findings })).toEqual({
        kind: "unplaceable",
      });
    });
  });
});

describe("clearingOfAnswer", () => {
  describe("given a spared text that starts with whitespace only Python strips", () => {
    /** @scenario "A model name the analysis service would strip keeps the full redaction" */
    it.each([
      [
        "a card",
        "\u0085Card 4111111111111111",
        "CREDIT_CARD",
        "Card <CREDIT_CARD>",
        "Card [CREDIT_CARD]",
      ],
      [
        "an email",
        "\u001cmail lucie@example.com",
        "EMAIL_ADDRESS",
        "mail <EMAIL_ADDRESS>",
        "mail [EMAIL_ADDRESS]",
      ],
    ])(
      "stores the service's own redaction of %s after a whitespace only Python strips",
      (_what, input, entity, anonymized, stored) => {
        // The model strips the leading character, so its finding starts at 5 of "Card …".
        const clearing = clearingOfAnswer({
          input,
          rawResponse: {
            results: [{ entity_type: entity, start: 5, end: input.length - 1, score: 1 }],
            anonymized,
          },
          spareNamesAndPlaces: true,
        });

        expect(clearing).toEqual({ kind: "redacted", text: stored });
      },
    );
  });
});

describe("first-person pronouns", () => {
  /** @scenario "A first-person pronoun the analysis service reads as a person is not redacted" */
  it.each(["I", "I'm", "I\u2019m", "I've", "I'll", "I'd", " I "])(
    "%j is never a person",
    (span) => {
      expect(isPronounName(span)).toBe(true);
    },
  );

  it.each(["Ida", "Ian", "Iris", "Ivy Lee", "I am"])("%j may be a person", (span) => {
    expect(isPronounName(span)).toBe(false);
  });

  /** @scenario "A first-person pronoun the analysis service reads as a person is not redacted" */
  it("keeps the pronoun and redacts a real name beside it", () => {
    const input = "I'm sorry, Maria Silva. I've checked.";
    const person = (start: number, end: number) => ({
      entity_type: "PERSON",
      start,
      end,
      score: 0.85,
    });

    const clearing = clearingOfAnswer({
      input,
      rawResponse: {
        results: [person(0, 1), person(11, 22), person(24, 25)],
        anonymized: "[PERSON]'m sorry, [PERSON]. [PERSON]'ve checked.",
      },
      spareNamesAndPlaces: false,
    });

    expect(clearing).toEqual({ kind: "redacted", text: "I'm sorry, [PERSON]. I've checked." });
  });

  it("drops only PERSON findings that are a pronoun", () => {
    const found = [
      { entity_type: "PERSON", start: 0, end: 1, score: 0.8 },
      { entity_type: "LOCATION", start: 0, end: 1, score: 0.8 },
    ];

    expect(withoutPronounNames({ text: "I live", findings: found })).toEqual([found[1]]);
  });

  /** @scenario "A street address is redacted at the strict level" */
  it("redacts a street address the service found as a location", () => {
    const input = "Post it to 1847 Juniper Hollow Road please.";

    const clearing = clearingOfAnswer({
      input,
      rawResponse: {
        results: [{ entity_type: "LOCATION", start: 11, end: 35, score: 0.6 }],
        anonymized: "Post it to <LOCATION> please.",
      },
      spareNamesAndPlaces: false,
    });

    expect(clearing).toEqual({ kind: "redacted", text: "Post it to [LOCATION] please." });
  });

  /** @scenario "A finding that cannot be placed keeps the service's full redaction" */
  it("keeps the service's own mask when a retained finding falls outside the text", () => {
    const person = (start: number, end: number) => ({
      entity_type: "PERSON",
      start,
      end,
      score: 0.85,
    });

    const clearing = clearingOfAnswer({
      input: "I met Ana Silva",
      rawResponse: {
        results: [person(0, 1), person(6, 100)],
        anonymized: "<PERSON> met <PERSON>",
      },
      spareNamesAndPlaces: false,
    });

    expect(clearing).toEqual({ kind: "redacted", text: "[PERSON] met [PERSON]" });
  });
});
