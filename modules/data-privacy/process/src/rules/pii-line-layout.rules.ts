/**
 * A text as lines for Strict redaction (ADR-207 decision 16): real and escaped breaks, the tokens
 * that are never sent, and the markers a mask never covers.
 * Spec: modules/data-privacy/specs/pii-line-answer-reuse.feature
 */
import { redactionMarkerRanges } from "@langwatch/redaction";

import { mayReadAsJson, skipSpaces } from "./pii-redaction-split.rules.ts";
import { isPythonSpace } from "./python-whitespace.rules.ts";

/** Shorter lines are sent every time: alone, a name or a number is too open to context to reuse. */
export const PII_LINE_ANSWER_MIN_CHARACTERS = 40;

/** The fewest characters of a hex run that is never sent: a trace id or a digest. */
const SKIPPED_HEX_CHARACTERS = 32;

/** The fewest characters of a base64 or random token that is never sent. */
const SKIPPED_TOKEN_CHARACTERS = 64;

/** Bits per character over which a token reads as random, not as words. */
const SKIPPED_TOKEN_ENTROPY = 4.5;

/** Below this share of vowels among its letters, a token holds no words. */
const SKIPPED_TOKEN_VOWEL_SHARE = 0.3;

export type Range = Readonly<{ start: number; end: number }>;

/**
 * One line of a text, trimmed: `cacheable` lines are reused, `short` ones are always sent, `inert`
 * ones (no letter or digit) are never sent. No skipped token stands between lines of one `block`.
 */
export type Segment = Range & Readonly<{ block: number; kind: "cacheable" | "short" | "inert" }>;

/** A text as lines, what is never sent, and the markers a mask never covers. */
export type TextLayout = Readonly<{
  segments: readonly Segment[];
  skipped: readonly Range[];
  markers: readonly Range[];
}>;

/** `text` as lines, real or escaped (`\n` in JSON), cut again around every skipped token. */
export function layoutOf(text: string): TextLayout {
  const skipped = skippedRangesOf(text);
  const cuts = [...lineBreaksOf(text), ...skipped.map((range) => ({ ...range, skip: true }))]
    .toSorted((a, b) => a.start - b.start)
    .reduce<(Range & { skip: boolean })[]>((merged, cut) => {
      const last = merged.at(-1);
      if (last && cut.start <= last.end) {
        merged[merged.length - 1] = {
          start: last.start,
          end: Math.max(last.end, cut.end),
          skip: last.skip || cut.skip === true,
        };
      } else merged.push({ ...cut, skip: cut.skip === true });
      return merged;
    }, []);
  const segments: Segment[] = [];
  let block = 0;
  let from = 0;
  for (const cut of [...cuts, { start: text.length, end: text.length, skip: false }]) {
    const segment = trimmedRange({ text, start: from, end: cut.start });
    if (segment.end > segment.start)
      segments.push({ ...segment, block, kind: kindOf(text.slice(segment.start, segment.end)) });
    if (cut.skip) block++;
    from = cut.end;
  }
  return { segments, skipped, markers: redactionMarkerRanges(text) };
}

function kindOf(line: string): Segment["kind"] {
  if (!/[\p{L}\p{N}]/u.test(line)) return "inert";
  return line.length >= PII_LINE_ANSWER_MIN_CHARACTERS ? "cacheable" : "short";
}

/** `[start, end)` less the spaces the model trims at both ends; empty when it is only spaces. */
export function trimmedRange({ text, start, end }: { text: string } & Range): Range {
  const from = skipSpaces({ text, from: start, to: end });
  let to = end;
  while (to > from && isPythonSpace(text[to - 1])) to--;
  return { start: from, end: to };
}

/** Real line breaks, and `\n` or `\r` escapes a JSON string holds (an odd run of backslashes). */
function lineBreaksOf(text: string): (Range & { skip?: false })[] {
  const breaks: Range[] = [];
  let at = 0;
  while (at < text.length) {
    const found = breakAt({ text, at });
    if (found.range) breaks.push(found.range);
    at = found.end;
  }
  return breaks;
}

/**
 * What starts at `at`: a run of real breaks, a run of backslashes with the escaped break after it
 * (a break only when the run is odd), or another character. Each run is read once.
 */
function breakAt({ text, at }: { text: string; at: number }): { end: number; range?: Range } {
  const char = text[at];
  if (char !== "\r" && char !== "\n" && char !== "\\") return { end: at + 1 };
  let end = at;
  if (char !== "\\") {
    while (end < text.length && (text[end] === "\r" || text[end] === "\n")) end++;
    return { end, range: { start: at, end } };
  }
  while (end < text.length && text[end] === "\\") end++;
  const escape = escapedBreakLength({ text, at: end });
  if (escape === 0 || (end - at) % 2 === 0) return { end: end + escape };
  return { end: end + escape, range: { start: end - 1, end: end + escape } };
}

/** The length of an escaped break's letters after its backslashes: `n`, `r` or `u000a`. */
function escapedBreakLength({ text, at }: { text: string; at: number }): number {
  if (text[at] === "n" || text[at] === "r") return 1;
  return /^u000[aAdD]$/.test(text.slice(at, at + 5)) ? 5 : 0;
}

/**
 * Runs never masked and not sent, unless a line sends the text whole: a data URI's base64, a hex
 * run (a digest, a trace id), and a long token that reads as random, with too few vowels to hold
 * words.
 */
export function skippedRangesOf(text: string): Range[] {
  const ranges: Range[] = [];
  for (const match of text.matchAll(/;base64,([A-Za-z0-9+/]{16,}={0,2})/g)) {
    const start = match.index + match[0].length - (match[1]?.length ?? 0);
    ranges.push({ start, end: match.index + match[0].length });
  }
  for (const match of text.matchAll(/[A-Za-z0-9+/_-]{32,}={0,2}/g)) {
    const inside = ranges.some((range) => range.start <= match.index && match.index < range.end);
    if (inside) continue;
    const token = match[0];
    if (isHexRun(token) || isRandomToken(token)) {
      ranges.push({ start: match.index, end: match.index + token.length });
    }
  }
  return ranges.toSorted((a, b) => a.start - b.start);
}

function isHexRun(token: string): boolean {
  return (
    token.length >= SKIPPED_HEX_CHARACTERS &&
    /^[0-9a-fA-F]+$/.test(token) &&
    /\d/.test(token) &&
    /[a-fA-F]/.test(token)
  );
}

function isRandomToken(token: string): boolean {
  if (token.length < SKIPPED_TOKEN_CHARACTERS) return false;
  const mixed = /\d/.test(token) && /[a-z]/.test(token);
  if (!mixed || !/[A-Z]/.test(token)) return false;
  const letters = token.replace(/[^A-Za-z]/g, "");
  const vowels = letters.replace(/[^aeiouAEIOU]/g, "").length;
  return (
    vowels / letters.length < SKIPPED_TOKEN_VOWEL_SHARE && entropyOf(token) >= SKIPPED_TOKEN_ENTROPY
  );
}

/** Shannon entropy of a token, in bits per character. */
function entropyOf(token: string): number {
  const counts = new Map<string, number>();
  for (const char of token) counts.set(char, (counts.get(char) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) {
    const share = count / token.length;
    bits -= share * Math.log2(share);
  }
  return bits;
}

/** Whether the model would read the whole text as JSON and so unfold its escapes. */
export function readsAsEscapedJson(text: string): boolean {
  return text.includes("\\") && mayReadAsJson(text);
}
