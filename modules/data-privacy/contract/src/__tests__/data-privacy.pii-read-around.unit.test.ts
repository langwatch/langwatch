/**
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { LinearPatternError } from "../data-privacy.linear-pattern-syntax.ts";
import { LinearPattern } from "../data-privacy.linear-pattern.ts";
import {
  PII_NAMED_PATTERNS,
  PII_READ_AROUND_LIMITS,
  piiPatternProblemsOf,
  piiReadAroundSchema,
} from "../data-privacy.pii-read-around.ts";

function custom(pattern: string, reach = {}) {
  return { pattern, unit: "characters", before: 0, after: 80, ...reach };
}

function messagesOf(patterns: readonly unknown[]): string[] {
  const parsed = piiReadAroundSchema.safeParse({ mode: "redact", patterns });
  return parsed.success ? [] : parsed.error.issues.flatMap((issue) => flatMessages(issue));
}

function flatMessages(issue: object): string[] {
  const nested = "errors" in issue ? (issue.errors as object[][]) : [];
  const own = "message" in issue ? [String(issue.message)] : [];
  return [...own, ...nested.flat().flatMap(flatMessages)];
}

describe("pii.readAround", () => {
  /** @scenario "A rule takes named patterns and regular expressions together" */
  it("takes named patterns and regular expressions", () => {
    const setting = {
      mode: "redact",
      patterns: [
        ...PII_NAMED_PATTERNS.map((named) => ({ named })),
        { pattern: String.raw`Claimant\s{0,3}:`, unit: "lines", before: 0, after: 2 },
      ],
    };

    expect(piiReadAroundSchema.parse(setting)).toEqual(setting);
  });

  /** @scenario "A pattern the linear engine cannot run is refused" */
  it.each([
    ["(", "never closed"],
    ["(?=a)b", "Look"],
    ["(?<!a)b", "Look"],
    [String.raw`(a)\1`, "Back references"],
    [String.raw`(?<x>a)\k<x>`, "Back references"],
    ["a?", "empty"],
    ["^", "empty"],
    ["a{1001}", "may not pass 1000"],
    [String.raw`😀`, "rare characters"],
    [String.raw`[😀]`, "rare characters"],
    [String.raw`a\\\uDE00`, "rare characters"],
    ["(?:(?:a{1,99}b){1,99}c){1,99}", "large"],
    ["(?:(?:(?:(?:){1000}){1000}){1000}){1000}a", "large"],
    ["(?:(?:(?:(?:){0,1000}){0,1000}){0,1000}){0,1000}a", "large"],
  ])("refuses %s", (pattern, problem) => {
    expect(piiPatternProblemsOf(pattern).join(" ")).toContain(problem);
    expect(messagesOf([custom(pattern)]).join(" ")).toContain(problem);
  });

  it("takes an escaped backslash before what only looks like an escape", () => {
    expect(piiPatternProblemsOf(String.raw`a\\uD83D`)).toEqual([]);
  });

  /** @scenario "Pattern count, length and reach are limited" */
  it("limits the count, the length and the reach", () => {
    const { patterns, patternCharacters, characters, lines } = PII_READ_AROUND_LIMITS;

    expect(messagesOf(Array.from({ length: patterns + 1 }, () => custom("a")))).not.toEqual([]);
    expect(messagesOf([custom("a".repeat(patternCharacters + 1))])).not.toEqual([]);
    expect(messagesOf([custom("a", { after: characters + 1 })])).not.toEqual([]);
    expect(messagesOf([custom("a", { unit: "lines", after: 0, before: lines + 1 })])).toContain(
      "At most 20 lines can be read on one side",
    );
    expect(messagesOf([custom("a", { unit: "lines", after: 0, before: lines })])).toEqual([]);
    expect(messagesOf([])).not.toEqual([]);
  });

  /** @scenario "Pattern count, length and reach are limited" */
  it("publishes the reach of each unit in its JSON schema", () => {
    const published = z.toJSONSchema(piiReadAroundSchema, { io: "input" });

    expect(published).toMatchObject({
      properties: {
        patterns: {
          items: {
            anyOf: [
              {},
              { properties: { unit: { const: "characters" }, before: { maximum: 1_000 } } },
              { properties: { unit: { const: "lines" }, before: { maximum: 20 } } },
            ],
          },
        },
      },
    });
  });
});

/** A repeatable stream of numbers below `limit`. */
function numbersFrom(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) % limit;
  };
}

const ATOMS = [
  ["a", "b", "c", "A", " ", ".", "é", "[ab]", "[^a]", "[b-é]"],
  ["\\n", "\\w", "\\s", "\\d", "\\.", "[\\s\\S]", "\\p{Lu}"],
].flat();
const REPEATS = ["*", "+", "?", "*?", "+?", "{2}", "{1,3}", "{0,2}?", "{2,}"];
const LETTERS = Array.from("abcAB \n\r.éÉ1-_\u212A\u017F\u{1F600}");

function patternFrom(next: (limit: number) => number, depth = 2): string {
  const item = (): string => {
    const kind = next(12);
    if (kind === 0) return String.raw`\b`;
    if (kind === 1) return next(2) === 0 ? "^" : "$";
    const isGroup = depth > 0 && kind < 5;
    const atom = isGroup ? `(?:${patternFrom(next, depth - 1)})` : ATOMS[next(ATOMS.length)];
    return `${atom}${next(3) === 0 ? REPEATS[next(REPEATS.length)] : ""}`;
  };
  const branch = () => Array.from({ length: 1 + next(4) }, item).join("");
  return Array.from({ length: next(4) === 0 ? 2 : 1 }, branch).join("|");
}

function matchesOf({ pattern, text }: { pattern: LinearPattern; text: string }): string[] {
  const matches: string[] = [];
  for (let from = 0; ;) {
    const [match] = pattern.findNext({ text, from });
    if (!match) return matches;
    matches.push(`${match.start}-${match.end}`);
    from = match.end;
  }
}

function compiledOrRefused(input: { source: string; ignoreCase: boolean }): LinearPattern[] {
  try {
    return [LinearPattern.compile(input)];
  } catch (error) {
    if (error instanceof LinearPatternError) return [];
    throw error;
  }
}

describe("LinearPattern", () => {
  /** @scenario "The linear engine finds what JavaScript finds" */
  it("agrees with JavaScript on random patterns and texts", () => {
    const next = numbersFrom(22);
    const differences: string[] = [];
    let compared = 0;
    for (let round = 0; round < 1_000; round += 1) {
      const source = patternFrom(next);
      const ignoreCase = next(2) === 0;
      const text = Array.from({ length: next(25) }, () => LETTERS[next(LETTERS.length)]).join("");
      const expression = new RegExp(source, ignoreCase ? "gimu" : "gmu");
      for (const pattern of compiledOrRefused({ source, ignoreCase })) {
        const expected = Array.from(
          text.matchAll(expression),
          (match) => `${match.index}-${match.index + match[0].length}`,
        );
        const found = matchesOf({ pattern, text });
        if (found.join() !== expected.join()) differences.push(`${source} on ${text}`);
        compared += 1;
      }
    }
    expect(differences).toEqual([]);
    expect(compared).toBeGreaterThan(400);
  });

  it.each([
    ["(?i)regards", "REGARDS", ["0-7"]],
    ["(?i:name): [A-Z]", "NAME: a Name: B", ["8-15"]],
    ["(?m)^b$", "a\nb\nc", ["2-3"]],
    ["<q>[\\s\\S]*?</q>", "<q>a\n</q> <q></q>", ["0-9", "10-17"]],
    ["(?i:\\bk\\b)", "a \u212A", ["2-3"]],
    ["\\b\u212A\\b", "\u212A", []],
    [".", "\u{1F600}a", ["0-2", "2-3"]],
  ])("reads %s", (source, text, expected) => {
    const pattern = LinearPattern.compile({ source, ignoreCase: false });

    expect(matchesOf({ pattern, text })).toEqual(expected);
  });

  /** @scenario "A stopped search finds nothing" */
  it("gives no match when it is stopped on the way back to a match's start", () => {
    const pattern = LinearPattern.compile({ source: "a{600}", ignoreCase: false });
    const search = { text: "a".repeat(600), from: 0 };

    expect(pattern.findNext(search)).toEqual([{ start: 0, end: 600 }]);
    expect(pattern.findNext({ ...search, shouldStop: () => true })).toEqual([]);
  });

  /** @scenario "A pattern that backtracks elsewhere takes linear time" */
  it.each([
    ["(?:a|a)*b", "a"],
    ["(?:a*)*b", "a"],
    ["a*a*a*b", "a"],
    ["(?:[ab]*a[ab]{12})c", "ab"],
  ])("ends on %s, which doubles its work per character when it backtracks", (source, unit) => {
    const pattern = LinearPattern.compile({ source, ignoreCase: false });

    expect(matchesOf({ pattern, text: unit.repeat(100_000) })).toEqual([]);
  });
});
