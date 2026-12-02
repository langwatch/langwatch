import { describe, expect, it } from "vitest";

import { modelFindingsOf } from "../../services/__tests__/pii-redact.fixture.ts";
import { placeFindings } from "../pii-finding-placement.rules.ts";

function valuesOf(text: string): string[] {
  const answer = modelFindingsOf(text, ["PERSON", "EMAIL_ADDRESS"]);
  const placed = placeFindings({ text, findings: answer.results, masked: answer.anonymized });
  if (placed === "unplaceable") throw new Error("unplaceable");
  return placed.map(({ start, end }) => text.slice(start, end));
}

describe("placeFindings", () => {
  /** @scenario "Offsets in code points are placed on a text with emoji" */
  it("places code point offsets on UTF-16 offsets past an emoji", () => {
    const text = "👋 Alice";

    const placed = placeFindings({
      text,
      findings: [{ entity_type: "PERSON", start: 2, end: 7, score: 0.9 }],
      masked: "👋 <PERSON>",
    });

    expect(placed).toEqual([{ start: 3, end: 8, entity: "PERSON", score: 0.9 }]);
  });

  /** @scenario "Whitespace the model trimmed is added back to the offsets" */
  it("adds back the whitespace the model stripped from the start", () => {
    expect(valuesOf(" \n\t Alice wrote to bob@acme.com  \n")).toEqual(["Alice", "bob@acme.com"]);
  });

  it("places findings after several emoji and other astral characters", () => {
    expect(valuesOf("🎉🎉 𝒳 Dave, mail 😀 dave@acme.com")).toEqual(["Dave", "dave@acme.com"]);
  });

  /** @scenario "A JSON text whose escapes the model unfolded is placed on the escaped text" */
  it("places findings on a JSON text whose escaped line breaks the model unfolded", () => {
    const text = '{"note":"line\\nmore\\tAlice","to":"carol@acme.com"}';

    expect(valuesOf(text)).toEqual(["Alice", "carol@acme.com"]);
  });

  it("places findings on pretty printed JSON, whose line breaks the model folds back", () => {
    const text = '{\n  "name": "Bob",\n  "email": "bob@acme.com"\n}';

    expect(valuesOf(text)).toEqual(["Bob", "bob@acme.com"]);
  });

  it("keeps the escapes of a text that is not JSON", () => {
    const text = "line one\\n then Alice and Bob";

    expect(valuesOf(text)).toEqual(["Alice", "Bob"]);
  });

  /** @scenario "Findings that do not rebuild the model's own masked text are refused" */
  it("refuses findings that do not rebuild the model's masked text", () => {
    const placed = placeFindings({
      text: "Alice and Bob",
      findings: [{ entity_type: "PERSON", start: 0, end: 5, score: 0.9 }],
      masked: "<PERSON> and <PERSON>",
    });

    expect(placed).toBe("unplaceable");
  });

  it("refuses findings outside the text", () => {
    const placed = placeFindings({
      text: "Alice",
      findings: [{ entity_type: "PERSON", start: 0, end: 9, score: 0.9 }],
      masked: "<PERSON>",
    });

    expect(placed).toBe("unplaceable");
  });

  it("answers no findings for a text the model found nothing in", () => {
    expect(placeFindings({ text: "hello", findings: [], masked: "hello" })).toEqual([]);
  });

  it("refuses no findings whose masked text is missing or of another text", () => {
    expect(placeFindings({ text: "Alice", findings: [], masked: null })).toBe("unplaceable");
    expect(placeFindings({ text: "Alice", findings: [], masked: "Bob" })).toBe("unplaceable");
    expect(placeFindings({ text: "Alice", findings: undefined, masked: "Alice" })).toBe(
      "unplaceable",
    );
  });
});
