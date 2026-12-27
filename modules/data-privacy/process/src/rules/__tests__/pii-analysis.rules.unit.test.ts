import { describe, expect, it } from "vitest";

import { clearingOfAnswer, redactSparingNamesAndPlaces } from "../pii-analysis.rules.ts";

const PHONE = { entity_type: "PHONE_NUMBER", start: 18, end: 29, score: 0.75 };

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
  describe("given a spared model name with a phone number beside it", () => {
    const PERSON = { entity_type: "PERSON", start: 0, end: 6, score: 0.85 };

    /** @scenario "A name found in a model name is dropped while a phone number beside it is redacted" */
    it("replaces only the phone number with its marker", () => {
      const clearing = clearingOfAnswer({
        input: "claude-sonnet-4-6+12345678901",
        rawResponse: {
          results: [PERSON, PHONE],
          anonymized: "<PERSON>-sonnet-4-6+<PHONE_NUMBER>",
        },
        spareNamesAndPlaces: true,
      });

      expect(clearing).toEqual({ kind: "redacted", text: "claude-sonnet-4-6+[PHONE_NUMBER]" });
    });

    /** @scenario "A model name whose findings cannot be placed keeps the full redaction" */
    it("keeps the model's own redaction when no finding positions came back", () => {
      const clearing = clearingOfAnswer({
        input: "claude-sonnet-4-6",
        rawResponse: { anonymized: "<PERSON>-sonnet-4-6" },
        spareNamesAndPlaces: true,
      });

      expect(clearing).toEqual({ kind: "redacted", text: "[PERSON]-sonnet-4-6" });
    });
  });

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
