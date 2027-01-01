/** Spec: modules/data-privacy/specs/pii-read-around-patterns.feature */
import { describe, expect, it } from "vitest";

import { likelyNamesIn, lowerCaseWordsOf } from "../pii-likely-names.rules.ts";

const whole = (text: string) => [{ start: 0, end: text.length }];

function namesIn(text: string, within = whole(text)): string[] {
  return likelyNamesIn({ text, within }).map(({ start, end }) => text.slice(start, end));
}

const hides = ({ text, name }: { text: string; name: string }) =>
  namesIn(text).some((found) => found.includes(name));

describe("likelyNamesIn", () => {
  describe("given a name", () => {
    it.each([
      ["with a joining word", "we saw Gerben van der Kwast there", "Gerben van der Kwast"],
      ["with an initial", "signed by J. Tersteeg today", "J. Tersteeg"],
      ["with a middle initial", "then Lorna M. Bickerstaff called", "Lorna M. Bickerstaff"],
      ["with a hyphen", "asked Anne-Claire Delacourte again", "Anne-Claire Delacourte"],
      ["with an apostrophe", "told Colm O'Hanlon so", "Colm O'Hanlon"],
      ["in capitals", "paid to ROSALIND MBEKI in cash", "ROSALIND MBEKI"],
      ["in Cyrillic", "вчера Мелания Крылова пришла", "Мелания Крылова"],
    ])("finds one %s", (_, text, name) => {
      expect(hides({ text, name })).toBe(true);
    });
  });

  it("finds a name in small letters after words of introduction", () => {
    expect(hides({ text: "hi, my name is sietske hoekema", name: "sietske hoekema" })).toBe(true);
  });

  it("finds nothing after such words when no name follows", () => {
    expect(namesIn("i am not sure, this is very odd and i am looking for help")).toEqual([]);
  });

  it("finds a name in a script without capitals", () => {
    const text = "मेरा नाम अनिल है";
    expect(hides({ text, name: "अनिल" })).toBe(true);
  });

  /** @scenario "Likely names leave ordinary words alone" */
  it("leaves words that stand in small letters elsewhere in the text", () => {
    const text = "Widgets are blue. All widgets ship on time.";
    expect(namesIn(text)).toEqual([]);
  });

  /** @scenario "Likely names leave ordinary words alone" */
  it("leaves label words and ordinary words", () => {
    expect(namesIn("Dear Customer,\nInvoice Number and Payment Date are below.")).toEqual([]);
  });

  /** @scenario "Likely names leave ordinary words alone" */
  it("takes a name found by the words around it, though it is a word too", () => {
    const text = "Dear Mia,\nthe invoice is due.";
    const found = likelyNamesIn({ text, within: whole(text), known: [{ start: 5, end: 8 }] });
    expect(found.map(({ start, end }) => text.slice(start, end))).toEqual(["Mia"]);
  });

  it("keeps a surname that is an ordinary word at the end of a sentence", () => {
    expect(namesIn("Ada Short. The invoice is due")).toEqual(["Ada Short"]);
  });

  it("finds a name without capitals after a label with one", () => {
    expect(namesIn("Name: राहुल शर्मा")).toEqual(["राहुल", "शर्मा"]);
  });

  it("finds only what starts inside the given parts", () => {
    const text = "Lorna Bickerstaff wrote. Much later Colm Garrity answered.";
    const start = text.indexOf("Colm");
    const found = namesIn(text, [{ start, end: start + 12 }]);
    expect(found).toEqual(["Colm Garrity"]);
  });

  it("finds nothing without a part to read", () => {
    expect(namesIn("Lorna Bickerstaff wrote.", [])).toEqual([]);
  });

  /** @scenario "A likely name in brackets is masked, a marker is not" */
  it("finds a name between the brackets of a link", () => {
    const text = "ask [Lorna Bickerstaff](mailto:x), not [EMAIL_ADDRESS]";
    expect(namesIn(text).join(" ")).toBe("Lorna Bickerstaff");
  });

  it("finds the name again outside the given parts", () => {
    const text = "Dear Lorna, the keys of Lorna are here";
    expect(namesIn(text, [{ start: 0, end: 11 }])).toEqual(["Lorna", "Lorna"]);
  });

  /** @scenario "A likely name in brackets is masked, a marker is not" */
  it("leaves a marker of an earlier redaction whole", () => {
    expect(namesIn("[PERSON] wrote to [LOCATION] on Monday")).toEqual([]);
  });

  it("keeps the places of a text with escaped letters", () => {
    const text = '{"by": "Gr\\u00fcn, Traudel\\nVeit Morgenroth"}';
    expect(hides({ text, name: "Veit Morgenroth" })).toBe(true);
    expect(hides({ text, name: "Traudel" })).toBe(true);
  });

  it("gives ranges in order that do not overlap", () => {
    const text = "Lorna Bickerstaff met Colm Garrity, then Veit Morgenroth.";
    const found = likelyNamesIn({
      text,
      within: [...whole(text), { start: 5, end: 30 }],
    });
    expect(found.length).toBeGreaterThan(2);
    found.slice(1).forEach(({ start }, at) => {
      expect(start).toBeGreaterThanOrEqual(found[at]?.end ?? Infinity);
    });
  });
});

describe("lowerCaseWordsOf", () => {
  it("gives the words in small letters", () => {
    const words = [...lowerCaseWordsOf("The old mill, the river")];
    expect(words).toEqual(["old", "mill", "the", "river"]);
  });

  it.each(["src/marlowe/app", "@marlowe wrote", "marlowe@example.org", "marlowe.example.org"])(
    "does not count the name in %j",
    (text) => {
      expect(lowerCaseWordsOf(text).has("marlowe")).toBe(false);
    },
  );
});
