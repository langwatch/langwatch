import { describe, expect, it } from "vitest";

import { readEscapedLineBreaks } from "../escaped-line-breaks.rules.ts";
import {
  endWithWordAfter,
  findNames,
  searchedNamesOf,
  startWithWordBefore,
  type TextRange,
} from "../pii-name-rule.rules.ts";

/** A finding on the first place `needle` stands: a name, or another entity that may block one. */
type Found = Readonly<{ needle: string; blocks?: true }>;

const rangeOf = (text: string, needle: string): TextRange => {
  const start = text.indexOf(needle);
  if (start < 0) throw new Error(`"${needle}" is not in the text`);
  return { start, end: start + needle.length };
};

/** What the model's rule adds to a text's findings, in order, as its own tests read it. */
function addedBy({ text, found }: { text: string; found: readonly Found[] }): TextRange[] {
  const names = found.filter((f) => !f.blocks).map((f) => rangeOf(text, f.needle));
  const others = found.filter((f) => f.blocks).map((f) => rangeOf(text, f.needle));
  const isFree = (a: number, b: number) => !others.some((o) => o.start < b && o.end > a);
  const joined = names.flatMap(({ start, end }) => {
    const from = startWithWordBefore({ text, at: start });
    const to = endWithWordAfter({ text, at: end });
    return [
      ...(from < start && isFree(from, start) ? [{ start: from, end }] : []),
      ...(to > end && isFree(end, to) ? [{ start, end: to }] : []),
    ];
  });
  const searched = names.flatMap(({ start, end }) => searchedNamesOf(text.slice(start, end)));
  const keys = new Set(names.map(({ start, end }) => `${start}:${end}`));
  return [...joined, ...findNames({ text, names: new Set(searched) })]
    .map(({ start, end }) => ({ start, end }))
    .filter(({ start, end }) => {
      const isNew = !keys.has(`${start}:${end}`);
      keys.add(`${start}:${end}`);
      return isNew;
    })
    .toSorted((a, b) => a.start - b.start || a.end - b.end);
}

const textsOf = ({ text, ranges }: { text: string; ranges: readonly TextRange[] }) =>
  ranges.map(({ start, end }) => text.slice(start, end));

const spaces = (count: number) => " ".repeat(count);
const word = (tail: number) => `A${"b".repeat(tail)}`;

/** `name`, text, what the model found, and what its rule joins across a comma (saas `domain`). */
const LAST_FIRST_CASES: readonly (readonly [string, string, readonly Found[], string[]])[] = [
  [
    "a space after the comma",
    "Customer: Moreau, Lucie (gold)",
    [{ needle: "Lucie" }],
    ["Moreau, Lucie"],
  ],
  [
    "a given name after the surname",
    "Signed: Moreau, Lucie",
    [{ needle: "Moreau" }],
    ["Moreau, Lucie"],
  ],
  ["a tab after the comma", "Moreau,\tLucie", [{ needle: "Lucie" }], ["Moreau,\tLucie"]],
  ["no space after the comma", "Moreau,Lucie", [{ needle: "Lucie" }], ["Moreau,Lucie"]],
  ["a space before the comma", "Moreau , Lucie", [{ needle: "Lucie" }], []],
  ["a newline, looking back", "Moreau,\nLucie", [{ needle: "Lucie" }], ["Moreau,\nLucie"]],
  ["a newline, looking forward", "Lucie,\nMoreau", [{ needle: "Lucie" }], []],
  ["two newlines, looking back", "Moreau,\n\nLucie", [{ needle: "Lucie" }], []],
  [
    "both sides",
    "Moreau, Lucie, Duarte",
    [{ needle: "Lucie" }],
    ["Moreau, Lucie", "Lucie, Duarte"],
  ],
  ["an apostrophe ends the word", "O'Brien, Lucie", [{ needle: "Lucie" }], ["Brien, Lucie"]],
  ["a hyphen ends the word", "Jean-Luc, Lucie", [{ needle: "Lucie" }], ["Luc, Lucie"]],
  ["a digit before the comma", "Ana2, Lucie", [{ needle: "Lucie" }], []],
  ["an underscore before the comma", "Ana_, Lucie", [{ needle: "Lucie" }], []],
  ["the following word stops at a digit", "Lucie, Ana2", [{ needle: "Lucie" }], ["Lucie, Ana"]],
  ["one letter before", "X, Lucie", [{ needle: "Lucie" }], []],
  ["one letter after", "Lucie, X", [{ needle: "Lucie" }], []],
  ["a capital with a mark", "Ådne, Lucie", [{ needle: "Lucie" }], ["Ådne, Lucie"]],
  ["a Cyrillic word", "Мария, Lucie", [{ needle: "Lucie" }], ["Мария, Lucie"]],
  ["a titlecase letter is no capital", "ǅemal, Lucie", [{ needle: "Lucie" }], []],
  ["a word without case is no capital", "李华, Lucie", [{ needle: "Lucie" }], []],
  ["a lowercase word before", "thanks, Lucie", [{ needle: "Lucie" }], []],
  ["a lowercase word after", "Lucie, thanks", [{ needle: "Lucie" }], []],
  [
    "the word just in the 40 code points before",
    `Moreau,${spaces(33)}Lucie`,
    [{ needle: "Lucie" }],
    [`Moreau,${spaces(33)}Lucie`],
  ],
  [
    "the word cut by the 40 code points before",
    `Moreau,${spaces(34)}Lucie`,
    [{ needle: "Lucie" }],
    [],
  ],
  [
    "the word cut by the 40 code points before, still a capital",
    `MOreau,${spaces(34)}Lucie`,
    [{ needle: "Lucie" }],
    [`Oreau,${spaces(34)}Lucie`],
  ],
  ["the surname past the 40 code points", `Moreau,${spaces(40)}Lucie`, [{ needle: "Lucie" }], []],
  [
    "the word just in the 40 code points after",
    `Lucie,${spaces(33)}Moreau`,
    [{ needle: "Lucie" }],
    [`Lucie,${spaces(33)}Moreau`],
  ],
  [
    "the word cut by the 40 code points after",
    `Lucie,${spaces(34)}Moreau`,
    [{ needle: "Lucie" }],
    [`Lucie,${spaces(34)}Morea`],
  ],
  [
    "the given name past the 40 code points",
    `Lucie,${spaces(40)}Moreau`,
    [{ needle: "Lucie" }],
    [],
  ],
  [
    "a word of 30 letters before",
    `${word(29)}, Lucie`,
    [{ needle: "Lucie" }],
    [`${word(29)}, Lucie`],
  ],
  ["a word of 31 letters before", `${word(30)}, Lucie`, [{ needle: "Lucie" }], []],
  [
    "a word of 31 letters after",
    `Lucie, ${word(30)}`,
    [{ needle: "Lucie" }],
    [`Lucie, ${word(29)}`],
  ],
  [
    "another finding on the word",
    "Moreau, Lucie",
    [{ needle: "Lucie" }, { needle: "Moreau", blocks: true }],
    [],
  ],
  [
    "another finding on the comma",
    "Moreau, Lucie",
    [{ needle: "Lucie" }, { needle: ",", blocks: true }],
    [],
  ],
  [
    "another finding on part of the word",
    "Moreau, Lucie",
    [{ needle: "Lucie" }, { needle: "eau", blocks: true }],
    [],
  ],
  [
    "another finding on the name itself",
    "Moreau, Lucie",
    [{ needle: "Lucie" }, { needle: "Lucie", blocks: true }],
    ["Moreau, Lucie"],
  ],
  [
    "another finding on the word after",
    "Moreau, Lucie, Paris",
    [{ needle: "Lucie" }, { needle: "Paris", blocks: true }],
    ["Moreau, Lucie"],
  ],
  [
    "another name on the word",
    "Moreau, Lucie",
    [{ needle: "Lucie" }, { needle: "Moreau" }],
    ["Moreau, Lucie"],
  ],
];

/** `name`, text, the name the model found, and what its rule then finds elsewhere. */
const SPREAD_CASES: readonly (readonly [string, string, string, string[]])[] = [
  [
    "each word of a name",
    "Lucie Moreau left. Moreau and Lucie came.",
    "Lucie Moreau",
    ["Lucie", "Moreau", "Moreau", "Lucie"],
  ],
  [
    "a possessive",
    "Lucie Moreau wrote about Moreau's refund.",
    "Lucie Moreau",
    ["Lucie", "Moreau", "Moreau"],
  ],
  ["whole words only", "Ana called. Banana and ana are not names; Ana is.", "Ana", ["Ana"]],
  ["a word of two letters", "Jo Lindqvist met us. Jo left.", "Jo Lindqvist", ["Lindqvist"]],
  ["a word in capitals", "MARIA left. MARIA came. Maria too.", "MARIA", ["MARIA"]],
  ["a lowercase word", "maria left. maria came.", "maria", []],
  ["a titlecase first letter", "ǅemal left. ǅemal came.", "ǅemal", []],
  ["a word with digits", "R2D2x wrote. R2D2x again.", "R2D2x", []],
  ["an underscore", "Ana_b left. Ana_b came.", "Ana_b", []],
  ["a hyphen inside the word", "Jean-Luc left. Jean-Luc came. Jean too.", "Jean-Luc", ["Jean-Luc"]],
  ["an apostrophe inside the word", "O'Brien left. O'Brien came.", "O'Brien", ["O'Brien"]],
  ["quotes around the name", '"Okafor" left. Okafor came.', '"Okafor"', ["Okafor", "Okafor"]],
  ["brackets and a period", "Ask (Okafor). Okafor replied.", "(Okafor).", ["Okafor", "Okafor"]],
  [
    "a comma between two words",
    "Moreau,Lucie left. Moreau and Lucie came.",
    "Moreau,Lucie",
    ["Moreau", "Lucie", "Moreau", "Lucie"],
  ],
  [
    "an ideographic space",
    "Lucie\u3000Moreau left. Moreau came.",
    "Lucie\u3000Moreau",
    ["Lucie", "Moreau", "Moreau"],
  ],
  ["whitespace around the name", " Okafor left. Okafor came.", " Okafor", ["Okafor", "Okafor"]],
  ["a digit after the match", "Ana left. Ana2 came.", "Ana", ["Ana"]],
  ["an underscore after the match", "Ana left. Ana_b came.", "Ana", ["Ana"]],
  ["a hyphen after the match", "Ana left. Ana-Lena came.", "Ana", ["Ana"]],
  ["a letter after the match", "Ana left. Anaïs came.", "Ana", []],
  ["a letter before the match", "Ana left. ÉAna came.", "Ana", []],
  ["a match after a blocked one", "Ana left. AnaAna Ana.", "Ana", ["Ana"]],
  ["a name in another case", "Ana left. ANA and ana came.", "Ana", []],
  ["a letter outside the basic plane", "Ana left. 𝐀Ana and Ana𝐀 and 😀Ana😀 came.", "Ana", ["Ana"]],
  ["Greek, which has case", "Ελένη left. ΕλένηX Ελένη.", "Ελένη", ["Ελένη"]],
  ["Han, inside a longer run", "王小明 left. 我是王小明的朋友。", "王小明", ["王小明"]],
  ["Han outside the basic plane", "𠮷田 left. 和𠮷田的𠮷.", "𠮷田", ["𠮷田"]],
  ["Thai", "สมชาย left. สมชายมา", "สมชาย", ["สมชาย"]],
  ["Devanagari, with marks", "राहुल left. राहुल came.", "राहुल", ["राहुल"]],
  ["two characters without case", "李华 left. 李华 came.", "李华", ["李华"]],
  ["one character without case", "王 wrote. 王 again.", "王", []],
  ["one character outside the basic plane", "𠮷 wrote. 𠮷 again.", "𠮷", []],
  [
    "a name of both kinds, by words",
    "王小明 Ana left. 王小明 and Ana came.",
    "王小明 Ana",
    ["Ana", "Ana"],
  ],
  ["digits", "12345 left. 12345 came.", "12345", []],
  [
    "a short name at the end of the text",
    "Luc Lucien left. Luc",
    "Luc Lucien",
    ["Luc", "Lucien", "Luc"],
  ],
  ["matches that would overlap", "王王 left. 王王王王王.", "王王", ["王王", "王王"]],
];

const STOP_WORDS = `The This That These Those And But For With From Your You Our His Her
  Their They There Here What When Where Which Who Why How Thank Thanks Hello
  Dear Best Regards Sincerely Please Yes Not All Can Could Would Will May
  June July April August Mr Mrs Ms Miss Dr Prof Sir Madam Team User Customer`.split(/\s+/);

describe("the model's name rule", () => {
  /** @scenario "The name rule across pieces answers as the model's own name rule does" */
  it.each(LAST_FIRST_CASES)("joins Last, First: %s", (_case, text, found, joined) => {
    const added = textsOf({ text, ranges: addedBy({ text, found }) });

    expect(added.filter((range) => range.includes(","))).toEqual(joined);
  });

  /** @scenario "The name rule across pieces answers as the model's own name rule does" */
  it.each(SPREAD_CASES)("spreads a name: %s", (_case, text, needle, spread) => {
    expect(textsOf({ text, ranges: addedBy({ text, found: [{ needle }] }) })).toEqual(spread);
  });

  /** @scenario "The name rule across pieces answers as the model's own name rule does" */
  it.each(STOP_WORDS)("never searches %s", (stopWord) => {
    expect(searchedNamesOf(`${stopWord} Okafor`)).toEqual(["Okafor"]);
  });

  /** @scenario "The name rule across pieces answers as the model's own name rule does" */
  it("adds ranges in order, after an emoji, each once", () => {
    const text = "😀 Ana Duarte, Lucie 王 Ana";

    expect(addedBy({ text, found: [{ needle: "Ana Duarte" }] })).toEqual([
      { start: 3, end: 6 },
      { start: 3, end: 20 },
      { start: 7, end: 13 },
      { start: 23, end: 26 },
    ]);
  });
});

describe("readEscapedLineBreaks", () => {
  /** @scenario "Escaped line breaks are read as the model reads them when names are searched" */
  it.each([
    ["newline", String.raw`a\nB`, "a \nB"],
    ["tab", String.raw`a\tB`, "a \tB"],
    ["return and newline", String.raw`a\r\nB`, "a  \r\nB"],
    ["blank line", String.raw`a\n\nB`, "a  \n\nB"],
    ["escape at the start", String.raw`\nB`, " \nB"],
    ["escape at the end", String.raw`a\n`, "a \n"],
    ["unicode escapes", String.raw`x\u000aY\u000DZ\u0009W`, "x     \nY     \rZ     \tW"],
    ["double-escaped newline", String.raw`Hi\\nMathilde`, "Hi  \nMathilde"],
    ["double-escaped run", String.raw`a\\r\\nB`, "a    \r\nB"],
    ["mixed run", String.raw`a\n\u000aB`, "a      \n\nB"],
    ["windows path", String.raw`C:\\new`, "C:  \new"],
    ["two escaped backslashes and n", String.raw`\\\\n`, "\\\\  \n"],
    ["escaped backslash then newline", String.raw`x\\\nY`, "x\\\\ \nY"],
    ["escaped quote", String.raw`{\"msg\": \"Hi\"}`, String.raw`{\"msg\": \"Hi\"}`],
    ["double-escaped quote", String.raw`\\\"Hi\\\"`, String.raw`\\\"Hi\\\"`],
    ["other escapes", String.raw`\u00e9\/\b\x`, String.raw`\u00e9\/\b\x`],
    ["lone backslash at the end", "Paul\\", "Paul\\"],
    ["no backslash", "Mathilde Dupont", "Mathilde Dupont"],
    ["wide characters before", String.raw`Zoë 日本\nAnna`, "Zoë 日本 \nAnna"],
  ])("reads the model's case: %s", (_case, text, view) => {
    expect(readEscapedLineBreaks(text)).toBe(view);
    expect(readEscapedLineBreaks(text)).toHaveLength(text.length);
  });
});
