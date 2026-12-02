import { PiiRedactRequestTooLargeError } from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import { modelFindingsOf } from "../../services/__tests__/pii-redact.fixture.ts";
import { placeFindings, type PlacedFinding } from "../pii-finding-placement.rules.ts";
import { numberPlaceholders, placeholderTypeOf } from "../pii-placeholder.rules.ts";

const STRICT = ["PERSON", "EMAIL_ADDRESS"];

function placed(text: string): PlacedFinding[] {
  const answer = modelFindingsOf(text, STRICT);
  const findings = placeFindings({ text, findings: answer.results, masked: answer.anonymized });
  if (findings === "unplaceable") throw new Error("unplaceable");
  return findings;
}

function at(text: string, value: string, entity = "PERSON", from = 0): PlacedFinding {
  const start = text.indexOf(value, from);
  return { start, end: start + value.length, entity, score: 0.9 };
}

describe("numberPlaceholders", () => {
  /** @scenario "Two names and an email are numbered by type in reading order" */
  it("numbers names and emails per type in reading order", () => {
    const text = "Alice met Bob, write to alice@acme.com";

    const result = numberPlaceholders({ texts: [text], findings: [placed(text)] });

    expect(result.texts).toEqual(["[NAME_1] met [NAME_2], write to [EMAIL_1]"]);
    expect(result.mapping).toEqual({
      "[NAME_1]": "Alice",
      "[NAME_2]": "Bob",
      "[EMAIL_1]": "alice@acme.com",
    });
    expect(result.entities).toEqual([
      { placeholder: "[NAME_1]", type: "NAME", index: 0, start: 0, end: 5 },
      { placeholder: "[NAME_2]", type: "NAME", index: 0, start: 10, end: 13 },
      { placeholder: "[EMAIL_1]", type: "EMAIL", index: 0, start: 24, end: 38 },
    ]);
  });

  /** @scenario "The same value gets the same placeholder across texts" */
  it("gives the same value the same placeholder across texts", () => {
    const texts = ["Alice called", "Call Alice back"];

    const result = numberPlaceholders({ texts, findings: texts.map(placed) });

    expect(result.texts).toEqual(["[NAME_1] called", "Call [NAME_1] back"]);
    expect(result.mapping).toEqual({ "[NAME_1]": "Alice" });
  });

  /** @scenario "A value is matched after trimming the whitespace around it" */
  it("replaces the value without the whitespace a finding covered around it", () => {
    const text = "Hi  Alice  there, Alice";
    const wide = { start: 3, end: 11, entity: "PERSON", score: 0.9 };

    const result = numberPlaceholders({
      texts: [text],
      findings: [[wide, at(text, "Alice", "PERSON", 12)]],
    });

    expect(result.texts).toEqual(["Hi  [NAME_1]  there, [NAME_1]"]);
    expect(result.entities[0]).toMatchObject({ start: 4, end: 9 });
  });

  /** @scenario "A prior mapping keeps its numbers and new values continue after it" */
  it("keeps a prior mapping's numbers and continues after the highest", () => {
    const text = "Alice and Dave";

    const result = numberPlaceholders({
      texts: [text],
      findings: [placed(text)],
      mapping: { "[NAME_1]": "Alice", "[NAME_3]": "Carol", "[EMAIL_1]": "a@acme.com" },
    });

    expect(result.texts).toEqual(["[NAME_1] and [NAME_4]"]);
    expect(result.mapping).toEqual({
      "[NAME_1]": "Alice",
      "[NAME_3]": "Carol",
      "[EMAIL_1]": "a@acme.com",
      "[NAME_4]": "Dave",
    });
  });

  /** @scenario "Overlapping findings become one placeholder typed by the higher score" */
  it("replaces overlapping findings with one placeholder of the higher scoring type", () => {
    const text = "Ring Alice Street now";
    const findings = [
      { start: 5, end: 10, entity: "PERSON", score: 0.6 },
      { start: 5, end: 17, entity: "STREET_ADDRESS", score: 0.8 },
    ];

    const result = numberPlaceholders({ texts: [text], findings: [findings] });

    expect(result.texts).toEqual(["Ring [ADDRESS_1] now"]);
    expect(result.mapping).toEqual({ "[ADDRESS_1]": "Alice Street" });
  });
});

describe("numberPlaceholders past the last number", () => {
  /** @scenario "A placeholder type that ran out of numbers asks for a new mapping" */
  it("refuses a new value when its type has used the last number", () => {
    const text = "Bob";

    const failure = (() => {
      try {
        numberPlaceholders({
          texts: [text],
          findings: [[at(text, "Bob")]],
          mapping: { "[NAME_999999999]": "Alice" },
        });
      } catch (error) {
        return error;
      }
      return null;
    })();

    expect(failure).toBeInstanceOf(PiiRedactRequestTooLargeError);
    expect((failure as PiiRedactRequestTooLargeError).meta).toEqual({
      kind: "placeholders",
      limit: 999_999_999,
    });
    expect((failure as Error).message).toContain("Start a new mapping");
  });
});

describe("placeholderTypeOf", () => {
  /** @scenario "Model entities are renamed to short placeholder types" */
  it.each([
    ["PERSON", "NAME"],
    ["LOCATION", "ADDRESS"],
    ["STREET_ADDRESS", "ADDRESS"],
    ["EMAIL_ADDRESS", "EMAIL"],
    ["PHONE_NUMBER", "PHONE"],
    ["CREDIT_CARD", "CARD"],
    ["IBAN_CODE", "IBAN"],
    ["IP_ADDRESS", "IP"],
    ["US_SSN", "US_SSN"],
    ["date_of_birth", "DATE_OF_BIRTH"],
  ])("renames %s to %s", (entity, type) => {
    expect(placeholderTypeOf(entity)).toBe(type);
  });
});
