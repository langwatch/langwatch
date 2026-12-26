/**
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import { describe, expect, it } from "vitest";

import { withNamesAcrossTexts } from "../pii-batch-names.rules.ts";
import { ORDINARY_NAME_WORDS } from "../pii-ordinary-names.rules.ts";

/** The texts with every name of the batch written as `#`. */
function masked({ texts, names }: { texts: readonly string[]; names: readonly string[] }) {
  const found = withNamesAcrossTexts({
    texts: texts.map((text) => ({ text, findings: [] })),
    names: new Set(names),
  });
  return texts.map((text, index) =>
    [...(found[index] ?? [])]
      .filter((one, _, all) => !all.some((other) => holds(other, one)))
      .toReversed()
      .reduce((out, { start, end }) => `${out.slice(0, start)}#${out.slice(end)}`, text),
  );
}

type Place = { start: number; end: number };

function holds(outer: Place, inner: Place): boolean {
  const isLonger = outer.end - outer.start > inner.end - inner.start;
  return isLonger && outer.start <= inner.start && outer.end >= inner.end;
}

describe("withNamesAcrossTexts", () => {
  /** @scenario "A name found in one text of a batch is masked in the others" */
  it("masks the whole name and each word that is only a name", () => {
    expect(
      masked({
        texts: ["Mira Oldenkamp called", "Oldenkamp waits for Mira", "nothing here"],
        names: ["Mira Oldenkamp"],
      }),
    ).toEqual(["# called", "# waits for #", "nothing here"]);
  });

  /** @scenario "A lone name that is also an ordinary word stays in its own text" */
  it.each([
    ["Dutch", "Mira Bakker", "Bakker and Mira Bakker met", "Bakker and # met"],
    ["English", "Hope Oldenkamp", "Hope is left, Hope Oldenkamp", "Hope is left, #"],
    ["with initials", "J.P. Visser", "Visser by J.P. Visser", "Visser by #"],
    ["with a particle", "van den Berg", "De Berg, van den Berg", "De Berg, #"],
    ["of two letters", "Bo Li", "Bo and Li met Bo Li", "Bo and Li met #"],
    ["both English", "Will Brown", "Will it be Brown? Will Brown", "Will it be Brown? #"],
  ])("leaves a lone ordinary word: %s", (_, name, text, expected) => {
    expect(masked({ texts: [text], names: [name] })).toEqual([expected]);
  });

  /** @scenario "A lone name that is also an ordinary word stays in its own text" */
  it("leaves a lone word that any text of the batch writes small", () => {
    expect(
      masked({ texts: ["Zorbex starts", "the zorbex is off", "Mira"], names: ["Mira Zorbex"] }),
    ).toEqual(["Zorbex starts", "the zorbex is off", "#"]);
  });

  /** @scenario "A name is found in the other texts however JSON escaped it" */
  it("finds a name whose letters are escaped", () => {
    expect(
      masked({
        texts: [
          "Zoë",
          String.raw`{"to":"Zo\u00eb"}`,
          String.raw`{"to":"Zo\u00EB"}`,
          String.raw`"{\"to\":\"Zo\\u00eb\"}"`,
        ],
        names: ["Zoë"],
      }),
    ).toEqual(["#", `{"to":"#"}`, `{"to":"#"}`, String.raw`"{\"to\":\"#\"}"`]);
  });

  /** @scenario "A name is found in the other texts however its accents are written" */
  it.each([
    ["Zoe\u0308", "Zo\u00EB"],
    ["Zo\u00EB", "Zoe\u0308"],
    ["Zoe\u0308 Oldenkamp", "Zo\u00EB Oldenkamp"],
  ])("finds %j also as %j", (found, other) => {
    expect(masked({ texts: [`${found} called`, `for ${other}`], names: [found] })).toEqual([
      "# called",
      "for #",
    ]);
  });

  /** @scenario "A lone name that is also an ordinary word stays in its own text" */
  it.each(["Zorbe\u0301x", "Zorb\u00E9x"])(
    "leaves %j where the batch writes it in lower case",
    (word) => {
      const texts = [`${word} starts`, `the ${word.toLowerCase()} is off`];

      expect(masked({ texts, names: [`Mira ${word}`] })).toEqual(texts);
    },
  );

  /** @scenario "A whole name is found in the other texts however its words are spaced" */
  it.each([
    ["spaces", "Hope   Bakker"],
    ["a line break", "Hope\n  Bakker"],
    ["an escaped line break", String.raw`Hope\n\tBakker`],
    ["an escaped no-break space", String.raw`Hope Bakker`],
  ])("finds a whole name of ordinary words over %s", (_, written) => {
    const texts = [`We hope ${written} calls a bakker, Hope`];

    expect(masked({ texts, names: ["Hope Bakker"] })).toEqual(["We hope # calls a bakker, Hope"]);
    expect(masked({ texts, names: ["Hope\nBakker"] })).toEqual(["We hope # calls a bakker, Hope"]);
  });

  /** @scenario "Markers of earlier redaction are never masked again" */
  it("leaves markers alone", () => {
    expect(masked({ texts: ["[LOCATION] met LOCATION"], names: ["LOCATION"] })).toEqual([
      "[LOCATION] met #",
    ]);
  });

  it("leaves a two-letter name of a script without capitals", () => {
    expect(masked({ texts: ["李明 和 欧阳小明"], names: ["李明", "欧阳小明"] })).toEqual([
      "李明 和 #",
    ]);
  });

  it("adds nothing where the text's own finding holds the name", () => {
    const own = { entity_type: "PERSON", start: 0, end: 14, score: 0.9 };

    expect(
      withNamesAcrossTexts({
        texts: [{ text: "Mira Oldenkamp", findings: [own] }],
        names: new Set(["Mira Oldenkamp"]),
      }),
    ).toEqual([[own]]);
  });
});

describe("ORDINARY_NAME_WORDS", () => {
  it("holds words of both languages and leaves out first names that are rarely a word", () => {
    const isOrdinary = (word: string) => ORDINARY_NAME_WORDS.has(word);

    expect(["bakker", "visser", "berg", "hope", "will", "brown"].filter(isOrdinary)).toHaveLength(
      6,
    );
    expect(["jan", "frank", "oldenkamp"].filter(isOrdinary)).toEqual([]);
  });
});
