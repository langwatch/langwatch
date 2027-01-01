/**
 * The stretches of a text the PII redaction model reads under `pii.readAround`: what stands around
 * each match of the rule's patterns, overlapping stretches as one.
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import { readEscapedLineBreaks } from "./escaped-line-breaks.rules.ts";
import { readEscapedCharacters } from "./pii-escaped-letters.rules.ts";
import type { TextRange } from "./pii-name-rule.rules.ts";
import {
  type NamedPattern,
  namedPatternsOf,
  type PatternReach,
} from "./pii-named-patterns.rules.ts";

/** One entry of the setting: a named pattern, or a regular expression with its reach. */
export type ReadAroundPattern =
  | Readonly<{ named: NamedPattern }>
  | (PatternReach & Readonly<{ pattern: string; ignoreCase?: boolean | undefined }>);

/** Finds a pattern's next match at or after a place, as a list of one or none. */
export type PatternMatcher = Readonly<{
  /** `shouldStop` is asked while it searches; once it says so the match is not to be used. */
  findNext: (input: {
    text: string;
    from: number;
    shouldStop: () => boolean;
  }) => readonly TextRange[];
}>;

/** Compiles a rule's own pattern for the linear engine, the only one it may run on. */
export type PatternCompiler = (input: { source: string; ignoreCase: boolean }) => PatternMatcher;

export type ReachingMatcher = PatternReach & Readonly<{ matcher: PatternMatcher }>;

/** What the patterns found; `unsearched` is text the search had no time for, masked locally. */
export type AroundPatterns = Readonly<{
  windows: readonly TextRange[];
  unsearched: TextRange | undefined;
}>;

/** The most read on one side, however many spaces or lines it holds. */
const MAX_REACH_CHARACTERS = 5_000;

/** The most read on one side when a reach is given in lines, which may be of any length. */
const MAX_LINE_REACH_CHARACTERS = 1_000;

/** The processor time all of a rule's patterns may take on one text. */
export const PATTERN_SEARCH_BUDGET_MS = 1_000;

/** How far a stretch grows to start and end at whitespace, or else between two words. */
const MAX_WORD_REST = 24;

const ESCAPED_SIGN = /(?<!\\)\\+(?:u00([0-7][\da-fA-F])|(["/]))/g;

/**
 * `text` at the same length with its escaped line breaks and signs read, each behind spaces.
 * Letters stay escaped, since padding would cut their word.
 */
export function readableViewOf(text: string): string {
  if (!text.includes("\\")) return text;
  return readEscapedLineBreaks(text).replace(
    ESCAPED_SIGN,
    (escape, code?: string, sign?: string) => {
      const read = sign ?? String.fromCharCode(Number.parseInt(code ?? "", 16));
      return /[a-z\d]/i.test(read) ? escape : read.padStart(escape.length);
    },
  );
}

export function reachingMatchersOf({
  patterns,
  compile,
}: {
  patterns: readonly ReadAroundPattern[];
  compile: PatternCompiler;
}): ReachingMatcher[] {
  return patterns.flatMap((entry) => {
    if ("named" in entry) {
      return namedPatternsOf(entry.named).map(({ expression, unit, before, after }) => ({
        matcher: matcherOf(expression),
        unit,
        before,
        after,
      }));
    }
    const { pattern, ignoreCase = false, unit, before, after } = entry;
    return [{ matcher: compile({ source: pattern, ignoreCase }), unit, before, after }];
  });
}

/**
 * One of our own expressions, whose repeats are all bounded, on the built-in engine. It is searched
 * with itself, not a copy: a copy of a large one is compiled anew, which takes up to 0.3 s.
 */
export function matcherOf(expression: RegExp): PatternMatcher {
  return {
    findNext: ({ text, from }) => {
      expression.lastIndex = from;
      const match = expression.exec(text);
      return match ? [{ start: match.index, end: match.index + match[0].length }] : [];
    },
  };
}

/** This thread's own time, so a busy machine never shortens a search. */
function threadTimeMs(): number {
  const { user, system } = process.threadCpuUsage();
  return (user + system) / 1_000;
}

/** The stretches around every match, in order and apart from each other. */
export function windowsAround({
  text,
  matchers,
  clock = threadTimeMs,
}: {
  text: string;
  matchers: readonly ReachingMatcher[];
  clock?: () => number;
}): AroundPatterns {
  const { text: view, sourceOf } = readEscapedCharacters(readEscapedLineBreaks(text));
  const deadline = clock() + PATTERN_SEARCH_BUDGET_MS;
  const shouldStop = () => clock() > deadline;
  const windows: TextRange[] = [];
  for (const { matcher, ...reach } of matchers) {
    for (let from = 0; from < view.length;) {
      const [match] = matcher.findNext({ text: view, from, shouldStop });
      if (shouldStop()) return { windows: [], unsearched: { start: 0, end: text.length } };
      if (!match) break;
      windows.push(stretchAround({ view, match, reach }));
      from = Math.max(match.end, from + 1);
    }
  }
  return { windows: mergedRanges(windows).map(sourceOf), unsearched: undefined };
}

function stretchAround({
  view,
  match,
  reach: { unit, before, after },
}: {
  view: string;
  match: TextRange;
  reach: PatternReach;
}): TextRange {
  if (unit === "lines") {
    return {
      start: wordStartAt({ view, at: lineStartBefore({ view, at: match.start, lines: before }) }),
      end: wordEndAt({ view, at: lineEndAfter({ view, at: match.end, lines: after }) }),
    };
  }
  const start = reachedFrom({ view, at: match.start, characters: before, step: -1 });
  const end = reachedFrom({ view, at: match.end, characters: after, step: 1 });
  return {
    start: before === 0 ? start : wordStartAt({ view, at: start }),
    end: after === 0 ? end : wordEndAt({ view, at: end }),
  };
}

/** The place `characters` away from `at`, a run of whitespace counted as one. */
function reachedFrom({
  view,
  at,
  characters,
  step,
}: {
  view: string;
  at: number;
  characters: number;
  step: 1 | -1;
}): number {
  const limit = Math.min(view.length, Math.max(0, at + step * MAX_REACH_CHARACTERS));
  let reached = at;
  let isInSpace = false;
  for (let left = characters; reached !== limit; reached += step) {
    const isSpace = isWhitespace(view.charCodeAt(step === 1 ? reached : reached - 1));
    if (!(isSpace && isInSpace)) {
      if (left === 0) break;
      left -= 1;
    }
    isInSpace = isSpace;
  }
  return reached;
}

function isWhitespace(code: number): boolean {
  return code === 32 || (code >= 9 && code <= 13) || (code > 127 && /\s/.test(charOf(code)));
}

function charOf(code: number): string {
  return String.fromCharCode(code);
}

/** The start of the line `lines` above the one `at` stands in; zero is that line itself. */
function lineStartBefore({ view, at, lines }: { view: string; at: number; lines: number }): number {
  const limit = Math.max(0, at - MAX_LINE_REACH_CHARACTERS);
  let start = at;
  for (let line = 0; line <= lines && start > limit; line += 1) {
    const before = line === 0 ? start - 1 : start - 2;
    const previous = before < 0 ? -1 : view.lastIndexOf("\n", before);
    start = Math.max(limit, previous + 1);
  }
  return start;
}

function lineEndAfter({ view, at, lines }: { view: string; at: number; lines: number }): number {
  const limit = Math.min(view.length, at + MAX_LINE_REACH_CHARACTERS);
  const reachable = view.slice(at, limit);
  let end = -1;
  for (let line = 0; line <= lines; line += 1) {
    end = reachable.indexOf("\n", end + 1);
    if (end === -1) return limit;
  }
  return at + end;
}

function wordStartAt({ view, at }: { view: string; at: number }): number {
  let betweenWords: number | undefined;
  for (let start = at; start >= 0 && at - start <= MAX_WORD_REST; start -= 1) {
    if (start === 0 || isWhitespace(view.charCodeAt(start - 1))) return start;
    if (!isInsideWord({ view, at: start })) betweenWords ??= start;
  }
  return betweenWords ?? (isInsidePair({ view, at }) ? at - 1 : at);
}

function wordEndAt({ view, at }: { view: string; at: number }): number {
  let betweenWords: number | undefined;
  for (let end = at; end <= view.length && end - at <= MAX_WORD_REST; end += 1) {
    if (end === view.length || isWhitespace(view.charCodeAt(end))) return end;
    if (!isInsideWord({ view, at: end })) betweenWords ??= end;
  }
  return betweenWords ?? (isInsidePair({ view, at }) ? at + 1 : at);
}

/** Letters, digits and halves of a character of two code units. */
const WORD_UNIT = /[\p{L}\p{M}\p{N}\uD800-\uDFFF]/u;
const NAME_JOINER = /[-'‑’]/;

/** Whether a cut at `at` would split a word, "Berg-Smit" and "O'Neil" each read as one. */
function isInsideWord({ view, at }: { view: string; at: number }): boolean {
  const isWord = (index: number) => WORD_UNIT.test(view.charAt(index));
  const isJoiner = (index: number) => NAME_JOINER.test(view.charAt(index));
  if (isWord(at - 1)) return isWord(at) || (isJoiner(at) && isWord(at + 1));
  return isWord(at) && isJoiner(at - 1) && isWord(at - 2);
}

/** Whether a cut at `at` would split a character of two code units. */
function isInsidePair({ view, at }: { view: string; at: number }): boolean {
  return /[\uD800-\uDBFF]/.test(view.charAt(at - 1)) && /[\uDC00-\uDFFF]/.test(view.charAt(at));
}

/** The ranges in order, those that touch or overlap as one. */
export function mergedRanges(ranges: readonly TextRange[]): TextRange[] {
  const merged: { start: number; end: number }[] = [];
  for (const { start, end } of ranges.toSorted((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && start <= last.end) last.end = Math.max(last.end, end);
    else merged.push({ start, end });
  }
  return merged;
}
