/**
 * Reads text that holds JSON the way its reader sees it: detectors match on the decoded copy, and
 * edits land on the text as sent, over whole escapes, so valid JSON stays valid.
 * Spec: specs/data-privacy/redaction-json-escapes.feature
 */

import { REDACTION_MARKER_ENTITIES, SECRET_MARKER } from "./markers.ts";

/** One way to read a text: a copy, and where each of its characters starts in the text as sent. */
export interface JsonReading {
  text: string;
  view: string;
  /** One entry per character of `view` plus the end; null when the view is the text itself. */
  starts: Int32Array | null;
  /** Where an edit may start and end, for the text as written when it holds escapes. */
  boundaries?: Int32Array;
}

/** How a backslash that may be ordinary text is read: as that text, or as part of an escape. */
type LooseRule = "literal" | "break";
type Decoded = { view: string; starts: Int32Array; isLoose: boolean };

/** Replaces `[start, end)` of the text as sent with a marker. */
export interface TextEdit {
  start: number;
  end: number;
  marker: string;
}

const BACKSLASH = 92;
const QUOTE = 34;
const LINE_FEED = 10;
const CARRIAGE_RETURN = 13;

const ESCAPED_CHARACTERS: Readonly<Record<string, string>> = {
  n: "\n",
  t: "\t",
  r: "\r",
  b: "\b",
  f: "\f",
  '"': '"',
  "\\": "\\",
  "/": "/",
};
const HEX_CODE = /^[0-9a-fA-F]{4}$/;
/** The escapes also read outside a quoted string, where a backslash may be an ordinary one. */
const LINE_BREAKS = "\n\t\r";
/** An escape whose letter reads as part of the word after it when its backslash is ordinary. */
const LETTER_ESCAPE = /\\[bfnrtu]/;
const JSON_START = /^\s*["[{]/;
const NESTED_JSON_START = /^\s*[[{]/;
/** A quoted path in a message parses as JSON too, so inside a string only these surely are JSON. */
const SURELY_NESTED_JSON = /^\s*(?:\{|\[\s*[[{])/;
/** How deep JSON inside JSON strings is read; what lies deeper is read as written. */
const MAX_LEVELS = 6;

/** The JSON escape at `index`, a backslash: its character and length, or undefined. */
function escapeAt(text: string, index: number): { char: string; length: number } | undefined {
  const letter = text[index + 1];
  if (letter === undefined) return undefined;
  if (letter === "u") {
    const code = text.slice(index + 2, index + 6);
    if (!HEX_CODE.test(code)) return undefined;
    return { char: String.fromCharCode(Number.parseInt(code, 16)), length: 6 };
  }
  const char = ESCAPED_CHARACTERS[letter];
  return char === undefined ? undefined : { char, length: 2 };
}

/** Where the quoted string opened just before `from` closes, or why it does not. */
function closingQuote(text: string, from: number): number | "cut" | "none" {
  for (let i = from; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === BACKSLASH) i++;
    else if (code === QUOTE) return i;
    else if (code === LINE_FEED || code === CARRIAGE_RETURN) return "none";
  }
  return "cut";
}

/** Collects the view; it is never longer than the text, so one array of starts holds it. */
class ViewBuilder {
  /** Whether a backslash that may be ordinary text was read as part of an escape. */
  isLoose = false;
  readonly rule: LooseRule;
  readonly text: string;
  readonly level: number;
  private isValidJson: boolean | undefined;
  private readonly starts: Int32Array;
  private readonly parts: string[] = [];
  private length = 0;

  constructor({ text, rule, level }: { text: string; rule: LooseRule; level: number }) {
    this.text = text;
    this.rule = rule;
    this.level = level;
    this.starts = new Int32Array(text.length + 1);
  }

  /** Whether the whole text is JSON, so that every quoted string in it surely is one. */
  isJson(): boolean {
    const start = this.level === 1 ? JSON_START : SURELY_NESTED_JSON;
    return (this.isValidJson ??= start.test(this.text) && isJson(this.text));
  }

  /** Text that reads as written. */
  copy(from: number, to: number): void {
    if (to <= from) return;
    this.parts.push(this.text.slice(from, to));
    for (let i = from; i < to; i++) this.starts[this.length++] = i;
  }

  add(chars: string, startOf: (index: number) => number): void {
    this.parts.push(chars);
    for (let i = 0; i < chars.length; i++) this.starts[this.length++] = startOf(i);
  }

  build(): Decoded {
    this.starts[this.length] = this.text.length;
    const starts = this.starts.subarray(0, this.length + 1);
    return { view: this.parts.join(""), starts, isLoose: this.isLoose };
  }
}

/** The content of one quoted string, its escapes read once, and where each character starts. */
type DecodedContent = { inner: string; at: Int32Array; hasEscapes: boolean };

function decodeContent(text: string, from: number, to: number): DecodedContent {
  const parts: string[] = [];
  const at = new Int32Array(to - from);
  let length = 0;
  let plainFrom = from;
  let i = from;
  while (i < to) {
    const escape = text.charCodeAt(i) === BACKSLASH ? escapeAt(text, i) : undefined;
    if (escape === undefined || i + escape.length > to) {
      at[length++] = i++;
      continue;
    }
    parts.push(text.slice(plainFrom, i), escape.char);
    at[length++] = i;
    i += escape.length;
    plainFrom = i;
  }
  parts.push(text.slice(plainFrom, to));
  return { inner: parts.join(""), at: at.subarray(0, length), hasEscapes: plainFrom > from };
}

/** One pass over the text; a quoted string that breaks off at a line end is read as plain text. */
function decode(text: string, rule: LooseRule, level = 1): Decoded {
  const builder = new ViewBuilder({ text, rule, level });
  const mayBeCut = JSON_START.test(text);
  let plainFrom = 0;
  let i = 0;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    if (code === BACKSLASH) {
      builder.copy(plainFrom, i);
      i = addLooseEscape(builder, text, i);
      plainFrom = i;
      continue;
    }
    i++;
    if (code !== QUOTE) continue;
    const close = closingQuote(text, i);
    if (close === "none" || (close === "cut" && !mayBeCut)) continue;
    const end = close === "cut" ? text.length : close;
    builder.copy(plainFrom, i);
    addQuoted(builder, i, end);
    plainFrom = end;
    i = end + 1;
  }
  builder.copy(plainFrom, text.length);
  return builder.build();
}

/** Quotes in prose or code may not be a JSON string, so nor may the escapes in them be escapes. */
function addQuoted(builder: ViewBuilder, from: number, to: number): void {
  const content = builder.text.slice(from, to);
  const isUnsure = LETTER_ESCAPE.test(content) && !builder.isJson();
  builder.isLoose ||= isUnsure;
  if (isUnsure && builder.rule === "literal") addAsWritten(builder, content, from);
  else addContent(builder, decodeContent(builder.text, from, to));
}

/** Quoted text as written; an edit that starts inside one of its escapes covers all of it. */
function addAsWritten(builder: ViewBuilder, content: string, from: number): void {
  let i = 0;
  while (i < content.length) {
    const length = content[i] === "\\" ? (escapeAt(content, i)?.length ?? 1) : 1;
    const start = from + i;
    builder.add(content.slice(i, i + length), () => start);
    i += length;
  }
}

function addContent(builder: ViewBuilder, content: DecodedContent): void {
  const { inner, at, hasEscapes } = content;
  // An escape still there is one more level: JSON inside this string, such as a tool's arguments.
  if (!hasEscapes || !inner.includes("\\") || builder.level === MAX_LEVELS) {
    builder.add(inner, (index) => at[index]!);
    return;
  }
  const nested = decode(inner, builder.rule, builder.level + 1);
  builder.add(nested.view, (index) => at[nested.starts[index]!]!);
  builder.isLoose ||= nested.isLoose;
}

/**
 * The run of backslashes at `index`, outside a quoted string. Only a line break or a tab is read
 * there, however many times it was escaped; `\"` never opens a string.
 */
function addLooseEscape(builder: ViewBuilder, text: string, index: number): number {
  let last = index;
  while (text.charCodeAt(last + 1) === BACKSLASH) last++;
  const escape = escapeAt(text, last);
  if (builder.rule === "break" && escape && LINE_BREAKS.includes(escape.char)) {
    builder.add(escape.char, () => index);
    builder.isLoose = true;
    return last + escape.length;
  }
  const isQuoteEscaped = (last - index) % 2 === 0 && text.charCodeAt(last + 1) === QUOTE;
  const end = last + (isQuoteEscaped ? 2 : 1);
  builder.copy(index, end);
  return end;
}

/**
 * The readings detectors match on. One is enough unless a backslash may be ordinary text, as in
 * `CORP\tom@example.com`: then both readings are scanned, so neither hides a value.
 */
export function readJsonText(text: string): JsonReading[] {
  if (!text.includes("\\") || !text.includes('"')) return [{ text, view: text, starts: null }];
  const { isLoose, ...decoded } = decode(text, "break");
  if (!isLoose) return [{ text, ...decoded }];
  const { view, starts } = decode(text, "literal");
  return [
    { text, view, starts },
    { text, ...decoded },
  ];
}

/** Every reading and, when the text holds escapes, the text as written, which may show more. */
export function allReadings(text: string): JsonReading[] {
  const readings = readJsonText(text);
  return readings[0]!.starts === null ? readings : [...readings, asWrittenReading(readings[0]!)];
}

/** The text as written, its edits widened to whole escapes. */
function asWrittenReading({ text, starts }: JsonReading): JsonReading {
  return { text, view: text, starts: null, boundaries: starts ?? undefined };
}

/** Whether `text` may hold JSON, so its escapes and its structure count. */
export function mayHoldJson(text: string): boolean {
  return JSON_START.test(text) || (text.includes("\\") && text.includes('"'));
}

/** The index of the first of `positions`, which are in order, at or after `position`. */
function firstFrom(positions: Int32Array, position: number): number {
  let low = 0;
  let high = positions.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (positions[middle]! < position) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The range of the text as sent that `[start, end)` of the view covers, over whole escapes. */
export function sourceRange(
  reading: JsonReading,
  range: { start: number; end: number },
): { start: number; end: number } {
  const { boundaries } = reading;
  const { start, end } = writtenRange(reading, range);
  if (boundaries === undefined) return { start, end };
  const first = firstFrom(boundaries, start);
  return {
    start: boundaries[first]! > start ? boundaries[first - 1]! : start,
    end: boundaries[firstFrom(boundaries, end)]!,
  };
}

/** The same range before it is widened to whole escapes, for the text as written. */
function writtenRange(
  { starts }: JsonReading,
  range: { start: number; end: number },
): { start: number; end: number } {
  if (starts === null) return { start: range.start, end: range.end };
  let { end } = range;
  while (end > range.start && end + 1 < starts.length && starts[end] === starts[end - 1]) end++;
  return { start: starts[range.start]!, end: starts[end]! };
}

/** Every range once, those that overlap as one with the earlier one's other fields; in order. */
export function mergeRanges<T extends { start: number; end: number }>(ranges: readonly T[]): T[] {
  const merged: T[] = [];
  for (const range of ranges.toSorted((a, b) => a.start - b.start || b.end - a.end)) {
    const last = merged.at(-1);
    if (last === undefined || range.start >= last.end) merged.push(range);
    else if (range.end > last.end) merged[merged.length - 1] = { ...last, end: range.end };
  }
  return merged;
}

/** Where a range of the text as sent lies in the view of a reading. */
export function rangeInView(
  { starts }: JsonReading,
  { start, end }: { start: number; end: number },
): { start: number; end: number } {
  if (starts === null) return { start, end };
  return { start: firstFrom(starts, start), end: firstFrom(starts, end) };
}

/**
 * The matches in the text as written, widened to whole escapes. One that starts with the letter
 * of an escape, as `nada@example.com` does after `\n`, is left out when `found`, what the decoded
 * readings show, covers the rest of it: the line break is not part of the value.
 */
export function beyondDecoded<T extends { start: number; end: number }>({
  asWritten,
  matches,
  found,
}: {
  asWritten: JsonReading;
  matches: readonly T[];
  found: readonly { start: number; end: number }[];
}): T[] {
  if (matches.length === 0) return [];
  const covered = mergeRanges(found);
  const ends = Int32Array.from(covered, ({ end }) => end);
  const isCovered = (start: number, end: number): boolean => {
    const range = covered[firstFrom(ends, end)];
    return range !== undefined && range.start <= start && range.end >= end;
  };
  return matches
    .map((match) => ({ match, whole: sourceRange(asWritten, match) }))
    .filter(({ match, whole }) => {
      if (whole.start === match.start) return true;
      let from = asWritten.boundaries![firstFrom(asWritten.boundaries!, match.start)]!;
      while (from < whole.end && asWritten.text[from] === " ") from++;
      return !isCovered(from, whole.end);
    })
    .map(({ match, whole }) => ({ ...match, ...whole }));
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** Added to the level of a character that is part of a number, `true`, `false` or `null`. */
const SCALAR = 128;
const SCALAR_CHARACTER = /[-+.\w]/;

/**
 * What each character of valid JSON is: 0 inside a string, else the nesting level, from 1, of the
 * JSON whose punctuation, quote or (with `SCALAR` added) bare value it is.
 */
function structureOf(text: string, level: number): Uint8Array {
  const levels = new Uint8Array(text.length);
  let i = 0;
  while (i < text.length) {
    levels[i] = SCALAR_CHARACTER.test(text[i]!) ? level + SCALAR : level;
    const close = text.charCodeAt(i) === QUOTE ? closingQuote(text, i + 1) : "none";
    i++;
    if (typeof close !== "number") continue;
    const { inner, at } = decodeContent(text, i, close);
    if (level < MAX_LEVELS && NESTED_JSON_START.test(inner) && isJson(inner)) {
      const nested = structureOf(inner, level + 1);
      for (let n = 0; n < nested.length; n++) levels.fill(nested[n]!, at[n], at[n + 1] ?? close);
    }
    levels[close] = level;
    i = close + 1;
  }
  return levels;
}

/** A double quote as written at a nesting level: `"`, then `\"`, then `\\\"`. */
function quoteAt(level: number): string {
  let quote = '"';
  for (let i = 1; i < level; i++) quote = JSON.stringify(quote).slice(1, -1);
  return quote;
}

/** The run of characters of the same kind around `index`. */
function runAround(levels: Uint8Array, index: number): { start: number; end: number } {
  let start = index;
  while (start > 0 && levels[start - 1] === levels[index]) start--;
  let end = index + 1;
  while (end < levels.length && levels[end] === levels[index]) end++;
  return { start, end };
}

/**
 * Edits as those that keep the JSON valid: text inside strings goes, a number or other bare value
 * becomes one quoted marker, and the punctuation between them stays.
 */
function editsWithinStructure(levels: Uint8Array, edits: readonly TextEdit[]): TextEdit[] {
  const parts: TextEdit[] = [];
  let cursor = 0;
  for (const edit of edits) {
    let i = Math.max(cursor, edit.start);
    while (i < edit.end) {
      const level = levels[i]!;
      if (level === 0) {
        const start = i;
        while (i < edit.end && levels[i] === 0) i++;
        parts.push({ start, end: i, marker: edit.marker });
      } else if (level > SCALAR) {
        const quote = quoteAt(level - SCALAR);
        const run = runAround(levels, i);
        parts.push({ ...run, marker: `${quote}${edit.marker}${quote}` });
        i = run.end;
      } else i++;
    }
    cursor = Math.max(cursor, i);
  }
  return parts;
}

/** The text with every edit applied; edits are in order and do not overlap. */
export function applyEdits({ text, edits }: { text: string; edits: readonly TextEdit[] }): string {
  if (edits.length === 0) return text;
  const levels = JSON_START.test(text) && isJson(text) ? structureOf(text, 1) : null;
  const applied = levels === null ? edits : editsWithinStructure(levels, edits);
  let result = "";
  let cursor = 0;
  for (const edit of applied) {
    if (edit.start < cursor) continue;
    result += text.slice(cursor, edit.start) + edit.marker;
    cursor = edit.end;
  }
  return result + text.slice(cursor);
}

/** The edit a replacement makes to its match: what both begin or end with stays as sent. */
function changedPart(match: string, replacement: string): TextEdit {
  const shortest = Math.min(match.length, replacement.length);
  let before = 0;
  while (before < shortest && match[before] === replacement[before]) before++;
  let after = 0;
  while (after < shortest - before && match.at(-1 - after) === replacement.at(-1 - after)) after++;
  return {
    start: before,
    end: match.length - after,
    marker: replacement.slice(before, replacement.length - after),
  };
}

/** Text longer than this is scanned in pieces. */
export const MAX_SCAN_LENGTH = 250_000;

/**
 * How far a piece around a cut reaches to each side: longer than any credential and its label. A
 * value that a piece still cuts is that long already, so no rule turns it down for its length.
 */
export const CUT_REACH = 16_384;

/** More than any rule reads past a value, such as for the bracket that makes a name a call. */
const LOOK_PAST_VALUE = 256;

/** A piece of a view to scan. */
export type ScanWindow = {
  from: number;
  to: number;
  /** Where the text that a lookbehind reads starts, when that is before `from`. */
  seenFrom?: number;
  /** Matches from here on are another piece's to find. */
  startsBefore?: number;
  /** So are those from here on that end close to `to`, where a rule may not see what follows. */
  openFrom?: number;
  /** Where the unbroken value that runs on past `to` ends. */
  valueEnd?: number;
};
type Windows = readonly ScanWindow[];
const wholeView = (view: string): Windows => [{ from: 0, to: view.length }];

/** A match, and where it ends in the view: past its own text for a value that a piece cuts. */
type ViewMatch = { match: RegExpExecArray; at: number; end: number };

/** A pattern without `g` masks its first match alone, except in text scanned in pieces. */
const masksOne = (reading: JsonReading, regex: RegExp): boolean =>
  !regex.global && reading.text.length <= MAX_SCAN_LENGTH;

/** Every match, or the first alone, as `String.replace` visits them. */
function* matchesIn({
  reading,
  regex,
  windows,
}: {
  reading: JsonReading;
  regex: RegExp;
  windows: Windows;
}): Generator<ViewMatch> {
  const { view } = reading;
  if (masksOne(reading, regex)) {
    const match = regex.exec(view);
    if (match !== null) yield { match, at: match.index, end: match.index + match[0].length };
    return;
  }
  const everyMatch = new RegExp(regex, regex.global ? regex.flags : `${regex.flags}g`);
  for (const window of windows) yield* matchesInWindow({ view, regex: everyMatch, window });
}

/**
 * One piece's matches. The pattern reads this piece only, so its cost is bounded however long the
 * view is. A value that is cut at `to` is taken to its end unread.
 */
function* matchesInWindow({
  view,
  regex,
  window,
}: {
  view: string;
  regex: RegExp;
  window: ScanWindow;
}): Generator<ViewMatch> {
  const { from, to, seenFrom = from, startsBefore = Infinity, valueEnd = to } = window;
  const { openFrom = Infinity } = window;
  regex.lastIndex = from - seenFrom;
  for (const match of view.slice(seenFrom, to).matchAll(regex)) {
    const at = seenFrom + match.index;
    if (at >= startsBefore) break;
    const end = at + match[0].length;
    if (at >= openFrom && end > to - LOOK_PAST_VALUE) continue;
    yield { match, at, end: end === to ? valueEnd : end };
  }
}

/** One match: the range it covers in the text as sent, and the edit it makes, if any. */
type SourceMatch = { start: number; end: number; edit: TextEdit | null };

export type ReplaceRule = {
  regex: RegExp;
  replacementOf: (match: string[]) => string | null;
  /** Whether a view may match at all, asked before the pattern runs on it. */
  mayMatch?: (view: string) => boolean;
  /** Cuts a long view into the pieces to scan. */
  windowsOf?: (view: string) => Windows;
};

/** The pieces of each reading. Most rules mask nothing, so the next one scans the same reading. */
const WINDOWS = new WeakMap<
  JsonReading,
  { windowsOf: ReplaceRule["windowsOf"]; windows: Windows }
>();

function windowsIn(reading: JsonReading, windowsOf: ReplaceRule["windowsOf"]): Windows {
  const known = WINDOWS.get(reading);
  if (known !== undefined && known.windowsOf === windowsOf) return known.windows;
  const windows = (windowsOf ?? wholeView)(reading.view);
  WINDOWS.set(reading, { windowsOf, windows });
  return windows;
}

function sourceMatchesIn(reading: JsonReading, rule: ReplaceRule): SourceMatch[] {
  const { view } = reading;
  const { regex, replacementOf, mayMatch, windowsOf } = rule;
  if (mayMatch && !mayMatch(view)) return [];
  const found: SourceMatch[] = [];
  const windows = windowsIn(reading, windowsOf);
  for (const { match, at, end } of matchesIn({ reading, regex, windows })) {
    const replacement = replacementOf(match);
    if (replacement === null) continue;
    const part = changedPart(match[0], replacement);
    const edit = { start: at + part.start, end: at + part.end, marker: part.marker };
    // Only a value that is masked to the end of the match goes on past it.
    const isLonger = end > at + match[0].length && replacement.endsWith(SECRET_MARKER);
    if (isLonger) Object.assign(edit, { end, marker: replacement.slice(part.start) });
    const isEmpty = edit.start === edit.end && edit.marker === "";
    found.push({
      ...sourceRange(reading, { start: at, end: isLonger ? end : at + match[0].length }),
      edit: isEmpty ? null : { ...edit, ...sourceRange(reading, edit) },
    });
  }
  return found;
}

/** One rule's matches in every reading of the same text. */
function matchesInReadings(readings: readonly JsonReading[], rule: ReplaceRule): SourceMatch[] {
  let found: SourceMatch[] = [];
  for (const reading of readings) {
    if (found.length > 0 && masksOne(reading, rule.regex)) break;
    found = found.concat(sourceMatchesIn(reading, rule));
  }
  return found;
}

const editsOf = (matches: readonly SourceMatch[]): TextEdit[] =>
  mergeRanges(matches.flatMap(({ edit }) => edit ?? []));

/** The readings with each edit's marker in their view, standing for the range it replaced. */
function withMarkers(readings: JsonReading[], edits: readonly TextEdit[]): JsonReading[] {
  return edits.length === 0 ? readings : readings.map((reading) => withMarker(reading, edits));
}

function withMarker(reading: JsonReading, edits: readonly TextEdit[]): JsonReading {
  const { view, starts } = reading;
  const added = edits.reduce((total, { marker }) => total + marker.length, 0);
  const next = new Int32Array(view.length + 1 + added);
  const parts: string[] = [];
  let length = 0;
  let cursor = 0;
  const keepUntil = (index: number): void => {
    parts.push(view.slice(cursor, index));
    for (; cursor < index; cursor++) next[length++] = starts === null ? cursor : starts[cursor]!;
  };
  for (const { start, end, marker } of edits) {
    const { start: from, end: to } = rangeInView(reading, { start, end });
    if (from < cursor || from === to) continue;
    keepUntil(from);
    parts.push(marker);
    next.fill(start, length, length + marker.length);
    length += marker.length;
    cursor = to;
  }
  keepUntil(view.length);
  next[length] = reading.text.length;
  return { ...reading, view: parts.join(""), starts: next.subarray(0, length + 1) };
}

/** How many of `ranges`, overlapping ones as one, overlap none of `taken`. */
function countApart(
  ranges: readonly { start: number; end: number }[],
  taken: readonly { start: number; end: number }[],
): number {
  const inOrder = mergeRanges(taken);
  let next = 0;
  return mergeRanges(ranges).filter(({ start, end }) => {
    while (next < inOrder.length && inOrder[next]!.end <= start) next++;
    return next === inOrder.length || inOrder[next]!.start >= end;
  }).length;
}

/** A run of backslashes counts as one character, so a long run is read once. */
const PASSWORD_CHARACTER = String.raw`(?:[^\s"',;&<>\\]|\\+(?!["ntr\\]))`;
/** The same, ending at whitespace written as a Unicode escape too. */
const JOINED_CHARACTER = String.raw`(?:[^\s"',;&<>\\]|\\+(?!["ntr\\]|u(?:000[9a-d]|0020|0085|00a0|1680|200[\da]|202[89f]|205f|3000|feff)))`;
/** An escaped character, a line feed after a carriage return included. */
const ESCAPED_BREAK = String.raw`(?:\\+(?:r|u000d))?\\+(?:[bfnrt/]|u[\da-f]{4})`;
/**
 * A labelled password as the Strict analysis service reads it, in group 1, that a masked value
 * follows on the next line, with whatever stands right after that value.
 */
const JOINED_PASSWORD = new RegExp(
  String.raw`(?:password|passwd|pwd|passphrase|secret)(?:\s|\\+[ntr])*[=:](?:\s|\\+[ntr])*(?:\\*["'])?` +
    String.raw`(${PASSWORD_CHARACTER}{0,1000}?)` +
    String.raw`((?:${ESCAPED_BREAK}\[(?:${[...REDACTION_MARKER_ENTITIES].join("|")})\]${JOINED_CHARACTER}*)+)`,
  "gi",
);
const MARKERS_ONLY = new RegExp(String.raw`^(?:${ESCAPED_BREAK}\[[A-Z_]+\])+$`, "i");
/** The shortest password the service masks. */
const SHORTEST_PASSWORD = 6;

/**
 * One text on its way through every redaction pass. The decoded readings and the text as written
 * are kept apart to the end, each with only its own markers, so what one shows a pass never hides
 * a value from a later pass over the other. All edits are applied together, once.
 */
export class TextScan {
  readonly text: string;
  /** The text as sent, for widening an edit to whole escapes. */
  readonly asWritten: JsonReading;
  /** The decoded readings, or the text itself when it holds no escapes. */
  decoded: JsonReading[];
  /** The same readings before any pass. */
  readonly unmasked: readonly JsonReading[];
  /** The text as written, when it holds escapes and so may show more. */
  written: JsonReading[];
  edits: TextEdit[] = [];
  editsAsWritten: TextEdit[] = [];

  constructor(text: string) {
    this.text = text;
    this.decoded = readJsonText(text);
    this.unmasked = this.decoded;
    const first = this.decoded[0]!;
    this.asWritten = asWrittenReading(first);
    this.written = first.starts === null ? [] : [{ ...first, view: text, starts: null }];
  }

  /** The text as the passes so far leave it when no escape is decoded. */
  get view(): string {
    return (this.written[0] ?? this.decoded[0]!).view;
  }

  /** Runs one rule after another, as `String.replace` would; how many values they matched. */
  replace(rules: readonly ReplaceRule[]): number {
    const before = { edits: this.edits, editsAsWritten: this.editsAsWritten };
    let found: SourceMatch[] = [];
    let foundAsWritten: SourceMatch[] = [];
    let count = 0;
    for (const rule of rules) {
      const matches = matchesInReadings(this.decoded, rule);
      count += countApart(matches, before.editsAsWritten);
      this.decoded = withMarkers(this.decoded, editsOf(matches));
      found = found.concat(matches);
      const extra = matchesInReadings(this.written, rule);
      this.written = withMarkers(this.written, editsOf(extra));
      foundAsWritten = foundAsWritten.concat(extra);
    }
    this.edits = before.edits.concat(editsOf(found));
    this.editsAsWritten = before.editsAsWritten.concat(editsOf(foundAsWritten));
    return count + countApart(foundAsWritten, [...before.edits, ...found]);
  }

  /** Adds the values the last pass found; how many of them no earlier pass had. */
  mask(edits: readonly TextEdit[]): number {
    const count = countApart(edits, [...this.edits, ...this.editsAsWritten]);
    this.edits = this.edits.concat(edits);
    return count;
  }

  /**
   * Masks a labelled password together with a masked value on the next line and the text right
   * after it, as in `ghp_...:second`. The service hides that text only when it is all one value.
   * Returns how many of these no earlier pass had.
   */
  maskJoinedPasswords(marker: string): number {
    if (this.written.length === 0) return 0;
    const joined: TextEdit[] = [];
    const sent: JsonReading = { text: this.text, view: this.text, starts: null };
    const [reading] = withMarkers([sent], mergeRanges(this.edits));
    for (const { index, 0: labelled, 1: value, 2: rest } of reading!.view.matchAll(
      JOINED_PASSWORD,
    )) {
      const isShort = value!.length > 0 && value!.length < SHORTEST_PASSWORD;
      if (MARKERS_ONLY.test(rest!) && !isShort) continue;
      const end = index + labelled.length;
      const start = end - rest!.length - value!.length;
      const written = writtenRange(reading!, { start, end });
      joined.push({ ...sourceRange(this.asWritten, written), marker });
    }
    return this.mask(joined);
  }

  redacted(): string {
    const { text, asWritten, edits, editsAsWritten } = this;
    const extra = beyondDecoded({ asWritten, matches: editsAsWritten, found: edits });
    return applyEdits({ text, edits: mergeRanges(edits.concat(extra)) });
  }
}
