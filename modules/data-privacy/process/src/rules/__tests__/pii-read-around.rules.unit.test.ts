/**
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import { LinearPattern } from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import {
  matcherOf,
  PATTERN_SEARCH_BUDGET_MS,
  type PatternCompiler,
  reachingMatchersOf,
  type ReadAroundPattern,
  windowsAround,
} from "../pii-read-around.rules.ts";
import { placeInText, stretchTextsOf } from "../pii-stretch-text.rules.ts";

const FILLER = "the train leaves from the last platform and stops at each small town. ";
const EVERY_NAMED: ReadAroundPattern[] = [
  { named: "sign_off" },
  { named: "mail_header" },
  { named: "greeting" },
  { named: "contact_person" },
  { named: "initials" },
  { named: "full_name" },
];

/** The built-in engine, for the short expressions of these tests. */
const compile: PatternCompiler = ({ source, ignoreCase }) =>
  matcherOf(new RegExp(source, ignoreCase ? "gimu" : "gmu"));

function stretchesOf(text: string, patterns: readonly ReadAroundPattern[]): string[] {
  const { windows } = windowsAround({ text, matchers: reachingMatchersOf({ patterns, compile }) });
  return windows.map(({ start, end }) => text.slice(start, end));
}

describe("windowsAround", () => {
  /** @scenario "Only the text around a match is read" */
  it("reads from the sign-off to a word a little after it", () => {
    const text = `${FILLER.repeat(50)}\nKind regards,\nLorna Bickerstaff\n${FILLER.repeat(50)}`;
    const [stretch, ...others] = stretchesOf(text, [{ named: "sign_off" }]);

    expect(others).toEqual([]);
    expect(stretch).toMatch(/^Kind regards,\nLorna Bickerstaff\n/);
    expect(stretch?.length).toBeLessThan(1_100);
    expect(FILLER.repeat(20)).toContain(stretch?.split("\n").at(-1)?.trim() ?? "none");
    expect(stretchesOf(FILLER, EVERY_NAMED)).toEqual([]);
  });

  /** @scenario "A reach in lines reads whole lines" */
  it("reads whole lines", () => {
    const text = ["one", "two", "door: Room 12 opened", "four", "five", "six"].join("\n");
    const pattern = String.raw`Room \d{1,6}`;

    expect(stretchesOf(text, [{ pattern, unit: "lines", before: 1, after: 2 }])).toEqual([
      "two\ndoor: Room 12 opened\nfour\nfive",
    ]);
    expect(stretchesOf(text, [{ pattern, unit: "lines", before: 0, after: 0 }])).toEqual([
      "door: Room 12 opened",
    ]);
    expect(stretchesOf(text, [{ pattern, unit: "lines", before: 9, after: 9 }])).toEqual([text]);
  });

  /** @scenario "Overlapping stretches are read once" */
  it("joins stretches that overlap", () => {
    const text = `Dear Lorna, ${FILLER.slice(0, 20)} dear Colm, ${FILLER}`;

    expect(stretchesOf(text, [{ named: "greeting" }])).toHaveLength(1);
  });

  it("matches a pattern as written unless it ignores case", () => {
    const reach = { unit: "characters", before: 0, after: 0 } as const;

    expect(stretchesOf("ROOM room", [{ pattern: "room", ...reach }])).toEqual(["room"]);
    expect(
      stretchesOf("ROOM room", [{ pattern: "room", ignoreCase: true, ...reach }]),
    ).toHaveLength(2);
  });

  /** @scenario "Patterns read escaped JSON as the text it holds" */
  it.each([1, 2])("reads JSON escaped %i times", (times) => {
    let text = `x\nFrom: Lorna Bickerstaff\n${FILLER.repeat(4)}\n{"customer_name":"Colm Garrity"}\n${FILLER.repeat(4)}\nKind regards,\nVeit Morgenroth`;
    for (let time = 0; time < times; time += 1) {
      text = JSON.stringify(text);
    }
    const stretches = stretchesOf(text, [
      { named: "mail_header" },
      { named: "contact_person" },
      { named: "sign_off" },
    ]);

    expect(stretches).toHaveLength(3);
    expect(stretches[0]).toContain("Lorna Bickerstaff");
    expect(stretches[1]).toContain("Colm Garrity");
    expect(stretches[2]).toContain("Veit Morgenroth");
  });

  /** @scenario "Patterns read escaped JSON as the text it holds" */
  it.each([1, 2, 3])("finds keys and quoted values of a JSON record escaped %i times", (times) => {
    const record = {
      to: "Lorna Bickerstaff <lorna@example.org>",
      note: FILLER.repeat(4),
      person: "Colm Garrity",
    };
    let text = JSON.stringify(record);
    for (let time = 0; time < times; time += 1) text = JSON.stringify({ result: text });
    const stretches = stretchesOf(text, [
      { named: "mail_header" },
      { pattern: '"person":"', unit: "characters", before: 0, after: 20 },
    ]);

    expect(stretches).toHaveLength(2);
    expect(stretches[0]).toContain("Lorna Bickerstaff");
    expect(stretches[1]).toContain("Colm Garrity");
  });

  /** @scenario "A stretch never cuts a word, with or without spaces" */
  it.each([
    ['"person":"Bickerstaff","city":"Lyon"', 6, '"person":"Bickerstaff'],
    ['"person":"Smit-Bakker","city":"Lyon"', 6, '"person":"Smit-Bakker'],
    ['"person":"O\'Hanlon","city":"Lyon"', 3, '"person":"O\'Hanlon'],
  ])("ends between two words of %s", (record, after, expected) => {
    const text = `{"room":${"1".repeat(40)},${record},"note":"${"x".repeat(60)}"}`;
    const pattern = '"person":"';

    expect(stretchesOf(text, [{ pattern, unit: "characters", before: 0, after }])).toEqual([
      expected,
    ]);
  });

  /** @scenario "A stretch never cuts a word, with or without spaces" */
  it("starts between two words where nothing is spaced", () => {
    const text = `${"x".repeat(60)}"Lorna","Bickerstaff","role":"guest"`;

    expect(
      stretchesOf(text, [{ pattern: '"role"', unit: "characters", before: 6, after: 0 }]),
    ).toEqual(['Bickerstaff","role"']);
  });

  /** @scenario "Spaces and line breaks count as one character" */
  it("counts a run of whitespace as one character of the reach", () => {
    const text = `name:${" ".repeat(400)}\n${" ".repeat(400)}lorna bickerstaff ${FILLER}`;
    const [stretch] = stretchesOf(text, [
      { pattern: "name:", unit: "characters", before: 0, after: 12 },
    ]);

    expect(stretch?.replace(/\s+/g, " ")).toBe("name: lorna bickerstaff");
  });

  /** @scenario "Named patterns take linear time on a hostile text" */
  it.each([
    ["capitals", "Aa-".repeat(333_334)],
    ["initials", "A. ".repeat(333_334)],
    ["particles", "Aa van de der ".repeat(71_429)],
    ["quotes", 'name"" "" "" '.repeat(76_924)],
    ["spaces", " ".repeat(1_000_000)],
    ["backslashes", "\\".repeat(1_000_000)],
  ])("ends in time on %s", (_, text) => {
    const { unsearched } = windowsAround({
      text,
      matchers: reachingMatchersOf({ patterns: EVERY_NAMED, compile }),
    });

    // The search stops itself at its budget, so reaching the end is ending in time.
    expect(unsearched).toBeUndefined();
  });

  /** @scenario "Text the search did not reach is masked locally" */
  it("reads nothing of a text it ran out of time on", () => {
    let time = 0;
    const text = FILLER.repeat(200);
    const { windows, unsearched } = windowsAround({
      text,
      matchers: reachingMatchersOf({ patterns: EVERY_NAMED, compile }),
      clock: () => (time += PATTERN_SEARCH_BUDGET_MS / 2),
    });

    expect(windows).toEqual([]);
    expect(unsearched).toEqual({ start: 0, end: text.length });
  });

  /** @scenario "Text the search did not reach is masked locally" */
  it("stops inside one match of a rule's own pattern when the time is up", () => {
    let asked = 0;
    const text = "ab".repeat(100_000);
    const { unsearched } = windowsAround({
      text,
      matchers: reachingMatchersOf({
        patterns: [{ pattern: "a[ab]{500}c", unit: "characters", before: 0, after: 0 }],
        compile: (input) => LinearPattern.compile(input),
      }),
      clock: () => (asked++ < 3 ? 0 : PATTERN_SEARCH_BUDGET_MS + 1),
    });

    expect(unsearched).toEqual({ start: 0, end: text.length });
    expect(asked).toBeLessThan(10);
  });

  /** @scenario "Text the search did not reach is masked locally" */
  it.each([
    ["finds nothing", []],
    ["matches up to the end", [{ start: 0, end: 5 }]],
  ])("reads nothing of a text whose last search %s after the time is up", (_, found) => {
    let time = 0;
    const findNext = () => {
      time += PATTERN_SEARCH_BUDGET_MS + 1;
      return found;
    };
    const matchers = [{ matcher: { findNext }, unit: "characters" as const, before: 0, after: 0 }];

    expect(windowsAround({ text: "Lorna", matchers, clock: () => time })).toEqual({
      windows: [],
      unsearched: { start: 0, end: 5 },
    });
  });
});

describe("stretchTextsOf", () => {
  /** @scenario "Only what the model reads is sent and billed" */
  it("sends whitespace once and escapes as their letters, and places findings back", () => {
    const text = String.raw`xx  From:   \n\n  Gr\u00FCnwald,   Traudel  `;
    const [stretch] = stretchTextsOf({ text, windows: [{ start: 2, end: text.length }] });
    const start = stretch?.text.indexOf("Gr") ?? -1;

    expect(stretch?.text).toBe("From:\nGrünwald, Traudel");
    const places = placeInText({ stretch: stretch!, range: { start, end: start + 8 } });
    expect(places.map((place) => text.slice(place.start, place.end))).toEqual([
      String.raw`Gr\u00FCnwald`,
    ]);
  });

  it("sends nothing of a stretch of spaces", () => {
    const [stretch] = stretchTextsOf({ text: " \n ", windows: [{ start: 0, end: 3 }] });

    expect(stretch?.text).toBe("");
    expect(placeInText({ stretch: stretch!, range: { start: 0, end: 1 } })).toEqual([]);
  });
});
