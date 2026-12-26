/**
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import { LinearPattern } from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import { likelyNamesIn } from "../pii-likely-names.rules.ts";
import type { NamedPattern } from "../pii-named-patterns.rules.ts";
import {
  matcherOf,
  PATTERN_SEARCH_BUDGET_MS,
  type PatternCompiler,
  reachingMatchersOf,
  type ReadAroundPattern,
  windowsAround,
} from "../pii-read-around.rules.ts";
import { placeInText, stretchTextsOf } from "../pii-stretch-text.rules.ts";

const FILLER = "the policy covers damage to the roof and the walls of the house. ";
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

function masked(text: string): string {
  const names = likelyNamesIn({ text, within: [{ start: 0, end: text.length }] });
  return names
    .toReversed()
    .reduce((out, { start, end }) => `${out.slice(0, start)}#${out.slice(end)}`, text);
}

describe("windowsAround", () => {
  /** @scenario "Only the text around a match is read" */
  it("reads from the sign-off to a word a little after it", () => {
    const text = `${FILLER.repeat(50)}\nKind regards,\nMira Oldenkamp\n${FILLER.repeat(50)}`;
    const [stretch, ...others] = stretchesOf(text, [{ named: "sign_off" }]);

    expect(others).toEqual([]);
    expect(stretch).toMatch(/^Kind regards,\nMira Oldenkamp\n/);
    expect(stretch?.length).toBeLessThan(220);
    expect(FILLER.repeat(3)).toContain(stretch?.split("\n").at(-1)?.trim() ?? "none");
    expect(stretchesOf(FILLER, EVERY_NAMED)).toEqual([]);
  });

  /** @scenario "A reach in lines reads whole lines" */
  it("reads whole lines", () => {
    const text = ["one", "two", "file: Claim 12 opened", "four", "five", "six"].join("\n");
    const pattern = String.raw`Claim \d{1,6}`;

    expect(stretchesOf(text, [{ pattern, unit: "lines", before: 1, after: 2 }])).toEqual([
      "two\nfile: Claim 12 opened\nfour\nfive",
    ]);
    expect(stretchesOf(text, [{ pattern, unit: "lines", before: 0, after: 0 }])).toEqual([
      "file: Claim 12 opened",
    ]);
    expect(stretchesOf(text, [{ pattern, unit: "lines", before: 9, after: 9 }])).toEqual([text]);
  });

  /** @scenario "Overlapping stretches are read once" */
  it("joins stretches that overlap", () => {
    const text = `Dear Mira, ${FILLER.slice(0, 20)} dear Tobin, ${FILLER}`;

    expect(stretchesOf(text, [{ named: "greeting" }])).toHaveLength(1);
  });

  it("matches a pattern as written unless it ignores case", () => {
    const reach = { unit: "characters", before: 0, after: 0 } as const;

    expect(stretchesOf("CLAIM claim", [{ pattern: "claim", ...reach }])).toEqual(["claim"]);
    expect(
      stretchesOf("CLAIM claim", [{ pattern: "claim", ignoreCase: true, ...reach }]),
    ).toHaveLength(2);
  });

  /** @scenario "Patterns read escaped JSON as the text it holds" */
  it.each([1, 2])("reads JSON escaped %i times", (times) => {
    let text = `x\nFrom: Mira Oldenkamp\n${FILLER.repeat(4)}\n{"guestName":"Tobin Achterveld"}\n${FILLER.repeat(4)}\nMvg\nWenka Duinhof`;
    for (let time = 0; time < times; time += 1) {
      text = JSON.stringify(text);
    }
    const stretches = stretchesOf(text, [
      { named: "mail_header" },
      { named: "contact_person" },
      { named: "sign_off" },
    ]);

    expect(stretches).toHaveLength(3);
    expect(stretches[0]).toContain("Mira Oldenkamp");
    expect(stretches[1]).toContain("Tobin Achterveld");
    expect(stretches[2]).toContain("Wenka Duinhof");
  });

  /** @scenario "Patterns read escaped JSON as the text it holds" */
  it.each([1, 2, 3])("finds keys and quoted values of a JSON record escaped %i times", (times) => {
    const record = { from: "Mira Oldenkamp", claim: FILLER.repeat(4), person: "Tobin Achterveld" };
    let text = JSON.stringify(record);
    for (let time = 0; time < times; time += 1) text = JSON.stringify({ result: text });
    const stretches = stretchesOf(text, [
      { named: "mail_header" },
      { pattern: '"person":"', unit: "characters", before: 0, after: 20 },
    ]);

    expect(stretches).toHaveLength(2);
    expect(stretches[0]).toContain("Mira Oldenkamp");
    expect(stretches[1]).toContain("Tobin Achterveld");
  });

  /** @scenario "Each named pattern finds its place in invented letters" */
  it.each<[NamedPattern, string, string]>([
    ["sign_off", "Met vriendelijke groet,\n\nmira oldenkamp", "mira oldenkamp"],
    ["sign_off", "mira oldenkamp\nT +31 20 000 0000", "mira oldenkamp"],
    ["mail_header", "Van: oldenkamp, mira\nVerzonden: maandag", "oldenkamp, mira"],
    ["mail_header", "*Subject:* file oldenkamp", "oldenkamp"],
    ["greeting", "Beste mira,", "mira"],
    ["greeting", "besproken met mevrouw oldenkamp", "oldenkamp"],
    ["contact_person", "Contactpersoon: mira oldenkamp", "mira oldenkamp"],
    ["contact_person", '{"key":"GuestName","values":["mira oldenkamp"]}', "mira oldenkamp"],
    ["initials", "advice by M.J. van der Oldenkamp today", "M.J. van der Oldenkamp"],
    ["full_name", String.raw`advice by Mira van Oldënkamp today`, "Mira van Old"],
  ])("%s reads %j", (named, text, name) => {
    expect(stretchesOf(`${FILLER}\n${text}`, [{ named }]).join("|")).toContain(name);
  });

  /** @scenario "A stretch never cuts a word, with or without spaces" */
  it.each([
    ['"person":"Oldenkamp","city":"Utrecht"', 6, '"person":"Oldenkamp'],
    ['"person":"Berg-Smit","city":"Utrecht"', 6, '"person":"Berg-Smit'],
    ['"person":"O\'Neil","city":"Utrecht"', 3, '"person":"O\'Neil'],
  ])("ends between two words of %s", (record, after, expected) => {
    const text = `{"claim":${"1".repeat(40)},${record},"note":"${"x".repeat(60)}"}`;
    const pattern = '"person":"';

    expect(stretchesOf(text, [{ pattern, unit: "characters", before: 0, after }])).toEqual([
      expected,
    ]);
  });

  /** @scenario "A stretch never cuts a word, with or without spaces" */
  it("starts between two words where nothing is spaced", () => {
    const text = `${"x".repeat(60)}"Mira","Oldenkamp","role":"tenant"`;

    expect(
      stretchesOf(text, [{ pattern: '"role"', unit: "characters", before: 6, after: 0 }]),
    ).toEqual(['Oldenkamp","role"']);
  });

  /** @scenario "Spaces and line breaks count as one character" */
  it("counts a run of whitespace as one character of the reach", () => {
    const text = `name:${" ".repeat(400)}\n${" ".repeat(400)}mira oldenkamp ${FILLER}`;
    const [stretch] = stretchesOf(text, [
      { pattern: "name:", unit: "characters", before: 0, after: 12 },
    ]);

    expect(stretch?.replace(/\s+/g, " ")).toBe("name: mira oldenkamp");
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
    ["matches up to the end", [{ start: 0, end: 4 }]],
  ])("reads nothing of a text whose last search %s after the time is up", (_, found) => {
    let time = 0;
    const findNext = () => {
      time += PATTERN_SEARCH_BUDGET_MS + 1;
      return found;
    };
    const matchers = [{ matcher: { findNext }, unit: "characters" as const, before: 0, after: 0 }];

    expect(windowsAround({ text: "Mira", matchers, clock: () => time })).toEqual({
      windows: [],
      unsearched: { start: 0, end: 4 },
    });
  });
});

describe("stretchTextsOf", () => {
  /** @scenario "Only what the model reads is sent and billed" */
  it("sends whitespace once and escapes as their letters, and places findings back", () => {
    const text = String.raw`xx  From:   \n\n  Old\u00EBnkamp,   Mira  `;
    const [stretch] = stretchTextsOf({ text, windows: [{ start: 2, end: text.length }] });
    const start = stretch?.text.indexOf("Old") ?? -1;

    expect(stretch?.text).toBe("From:\nOldënkamp, Mira");
    const places = placeInText({ stretch: stretch!, range: { start, end: start + 9 } });
    expect(places.map((place) => text.slice(place.start, place.end))).toEqual([
      String.raw`Old\u00EBnkamp`,
    ]);
  });

  it("sends nothing of a stretch of spaces", () => {
    const [stretch] = stretchTextsOf({ text: " \n ", windows: [{ start: 0, end: 3 }] });

    expect(stretch?.text).toBe("");
    expect(placeInText({ stretch: stretch!, range: { start: 0, end: 1 } })).toEqual([]);
  });
});

describe("likelyNamesIn", () => {
  /** @scenario "Likely names leave ordinary words alone" */
  it("leaves words the text writes small, labels and markers", () => {
    expect(masked("Subject: Roof of Mira Oldenkamp. The roof leaks. [EMAIL REDACTED]")).toBe(
      "Subject: Roof of # #. The roof leaks. [EMAIL REDACTED]",
    );
  });

  /** @scenario "A likely name in brackets is masked, a marker is not" */
  it("masks a name in brackets and keeps every marker", () => {
    expect(masked("see [Mira Oldenkamp](mailto:x), [Tobin] called")).toBe(
      "see [# #](mailto:x), [#] called",
    );
    expect(masked("[PERSON] lives in [LOCATION], [EMAIL REDACTED]")).toBe(
      "[PERSON] lives in [LOCATION], [EMAIL REDACTED]",
    );
  });

  it("masks initials and particles with the name, and an escaped letter in it", () => {
    expect(masked("from M.J. van der Oldenkamp-Smit")).toBe("from #");
    expect(masked(String.raw`from M\u00edra and \u00c9va now`)).toBe("from # and # now");
    expect(masked(String.raw`from Oldenkëmp now`)).toBe("from # now");
  });

  it("masks a name again outside the stretch it was found in", () => {
    const text = "Dear Mira, the file of Mira is closed";

    expect(likelyNamesIn({ text, within: [{ start: 0, end: 11 }] })).toEqual([
      { start: 5, end: 9 },
      { start: 23, end: 27 },
    ]);
  });
});
