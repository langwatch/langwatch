/**
 * Reads text that holds JSON the way its reader sees it: detectors match on the decoded copy, and
 * edits land on the text as sent, over whole escapes, so valid JSON stays valid.
 * Spec: specs/data-privacy/redaction-json-escapes.feature
 */

import { formatPiiMarker, REDACTION_MARKER_ENTITIES } from "./markers.ts";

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

type Windows = readonly { from: number; to: number }[];
const wholeView = (view: string): Windows => [{ from: 0, to: view.length }];

/** Every match, or the first alone for a pattern without `g`, as `String.replace` visits them. */
function matchesIn({
  view,
  regex,
  windows,
}: {
  view: string;
  regex: RegExp;
  windows: Windows;
}): { match: RegExpExecArray; at: number }[] {
  const found: { match: RegExpExecArray; at: number }[] = [];
  for (const { from, to } of windows) {
    const slice = view.slice(from, to);
    if (regex.global) {
      for (const match of slice.matchAll(regex)) found.push({ match, at: from + match.index });
      continue;
    }
    const match = regex.exec(slice);
    if (match !== null) return [{ match, at: from + match.index }];
  }
  return found;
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

function sourceMatchesIn(reading: JsonReading, rule: ReplaceRule): SourceMatch[] {
  const { view } = reading;
  const { regex, replacementOf, mayMatch, windowsOf = wholeView } = rule;
  if (mayMatch && !mayMatch(view)) return [];
  const found: SourceMatch[] = [];
  for (const { match, at } of matchesIn({ view, regex, windows: windowsOf(view) })) {
    const replacement = replacementOf(match);
    if (replacement === null) continue;
    const range = { start: at, end: at + match[0].length };
    const { start, end, marker } = changedPart(match[0], replacement);
    const edited = sourceRange(reading, { start: at + start, end: at + end });
    const edit = start === end && marker === "" ? null : { ...edited, marker };
    found.push({ ...sourceRange(reading, range), edit });
  }
  return found;
}

/** One rule's matches in every reading of the same text. */
function matchesInReadings(readings: readonly JsonReading[], rule: ReplaceRule): SourceMatch[] {
  let found: SourceMatch[] = [];
  for (const reading of readings) {
    if (found.length > 0 && !rule.regex.global) break;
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
    const from = starts === null ? start : firstFrom(starts, start);
    const to = starts === null ? end : firstFrom(starts, end);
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

const isDigitAt = (text: string, index: number): boolean => {
  const code = text.charCodeAt(index);
  return code >= 48 && code <= 57;
};
/** What may stand between two digit groups of one number. */
const GROUP_SEPARATORS = " .-";

/**
 * Where the number, its groups included, that runs through `index` ends in direction `step`,
 * read no further back than `from`.
 */
export function numberEdge({
  text,
  index,
  step,
  from = 0,
}: {
  text: string;
  index: number;
  step: 1 | -1;
  from?: number;
}): number {
  let at = index;
  for (;;) {
    if (at + step < from) return at;
    if (isDigitAt(text, at + step)) at += step;
    else if (GROUP_SEPARATORS.includes(text[at + step] ?? "x") && isDigitAt(text, at + 2 * step)) {
      at += 2 * step;
    } else return at;
  }
}

const IBAN =
  /\b[A-Z]{2}\d{2}(?:(?:\r\n|[\s.-])?[A-Za-z0-9]{4}){2,7}(?:(?:\r\n|[\s.-])?[A-Za-z0-9]{1,4})?\b/y;
/**
 * Phone numbers and IBANs as the Strict analysis service reads them: any whitespace, a line break
 * or a tab included, may stand between two of their groups, and a word may touch either side.
 */
const GROUPED_VALUES: readonly RegExp[] = [
  /(?<!\+)\+\d{1,3}(?:\r\n|[\s.-])?(?:\(\d{1,4}\)(?:\r\n|[\s.-])?)?\d{1,4}(?:(?:\r\n|[\s.-])?\d{2,5}){1,4}(?!\d)/y,
  /\(\d{2,5}\)(?:\r\n|[\s.-])?\d{3,4}(?:\r\n|[\s.-])\d{3,4}(?!\d)/y,
  /(?<![\d+./-])(?:\d{2,5}(?:\r\n|[\s.-])\d{3,4}(?:\r\n|[\s.-])\d{3,4}(?:(?:\r\n|[\s.-])\d{2,4})?|0\d{1,3}(?:(?:\r\n|[\s.-])\d{2}){3,4})(?!\d)/y,
  IBAN,
];
const GROUPED_VALUE_START = /[+(\dA-Z]/;
/** More characters than any of those values holds. */
const LONGEST_GROUPED_VALUE = 64;

/** A card number written in groups of four, which its check digit tells from other numbers. */
const GROUPED_CARD = /(?<!\d)[2-6]\d{3}([ -])\d{4}\1\d{4}\1\d{4}(?!\d)/y;
/** What check digits prove to be one value, whatever stands beside it. */
const CHECKED_VALUES: readonly RegExp[] = [IBAN, GROUPED_CARD];
/** The country code, and up to two groups after it, right before the rest of a phone number. */
const COUNTRY_CODE = /\+\d{1,3}(?:(?:\r\n|[\s.-])?\(?\d{1,4}\)?){0,2}(?:\r\n|[\s.-])?$/;
const LONGEST_COUNTRY_CODE = 24;
const PHONE_MARKER = formatPiiMarker("PHONE_NUMBER");
/** What the phone library reads an extension after, though a second number may follow it. */
const EXTENSION_START = /[,;#x~]\s{0,2}$/i;

/** An edit to widen: where the last one ended, and which of its edges may cut a value. */
type CutEdit = TextEdit & { after: number; atStart: boolean; atEnd: boolean };
/** The range of an edit in one reading, and the first character it may reach back to. */
type ViewRange = { view: string; first: number; from: number; to: number };

/** Whether the check digit of a card number is right. */
export function luhnValid(raw: string): boolean {
  const digits = raw.replace(/\D/g, "");
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/** Whether the mod 97 check digits of an IBAN are right. */
export function ibanValid(raw: string): boolean {
  const compact = raw.replace(/\s/g, "").toUpperCase();
  if (compact.length < 15 || compact.length > 34) return false;
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const code = ch.charCodeAt(0);
    const value = code >= 65 && code <= 90 ? (code - 55).toString() : ch; // A-Z -> 10..35
    for (const digitChar of value) {
      remainder = (remainder * 10 + (digitChar.charCodeAt(0) - 48)) % 97;
    }
  }
  return remainder === 1;
}

/** The IBAN `raw` starts with, or "": words after two letters and two digits can look like one. */
function ibanIn(raw: string): string {
  let iban = raw;
  while (iban !== "" && !ibanValid(iban.replace(/[.-]/g, ""))) {
    iban = iban.slice(0, Math.max(0, iban.search(/[\s.-]+[A-Za-z0-9]*$/)));
  }
  return iban;
}

/** What of a match of `pattern` its check digits, if any, prove to be one value. */
function provenPart(pattern: RegExp, found: string): string {
  if (pattern === IBAN) return ibanIn(found);
  return pattern === GROUPED_CARD && !luhnValid(found) ? "" : found;
}

/** The grouped value of `view` that a mask starting or ending at `index` would cut in two. */
function valueAcross(
  view: string,
  index: number,
  patterns: readonly RegExp[] = GROUPED_VALUES,
): { start: number; end: number } | undefined {
  const before = view.slice(Math.max(0, index - 4), index);
  if (!/[\dA-Z)][\s.()-]{0,3}$/i.test(before)) return undefined;
  if (!/^[\s.()-]{0,3}[\dA-Z]/i.test(view.slice(index, index + 4))) return undefined;
  for (let start = Math.max(0, index - LONGEST_GROUPED_VALUE); start < index; start++) {
    if (!GROUPED_VALUE_START.test(view[start]!)) continue;
    for (const pattern of patterns) {
      pattern.lastIndex = start;
      const found = pattern.exec(view)?.[0] ?? "";
      const end = start + provenPart(pattern, found).length;
      if (end > index) return { start, end };
    }
  }
  return undefined;
}

/** Where the value that a mask from `from` holds starts, no further back than `first`. */
function valueStart({
  view,
  first,
  from,
  isPhone,
}: {
  view: string;
  first: number;
  from: number;
  isPhone: boolean;
}): number {
  let start = from;
  while (start > first && isDigitAt(view, start) && isDigitAt(view, start - 1)) start--;
  const before = view.slice(Math.max(first, start - LONGEST_COUNTRY_CODE), start);
  if (isPhone) start -= COUNTRY_CODE.exec(before)?.[0].length ?? 0;
  for (let at = -1; at !== start && start > first;) {
    at = start;
    start = Math.max(first, valueAcross(view, start, CHECKED_VALUES)?.start ?? start);
  }
  return start;
}

/** Where the value that a mask from `from` to `to` holds ends. */
function valueEnd({
  view,
  from,
  to,
  isPhone,
}: {
  view: string;
  from: number;
  to: number;
  isPhone: boolean;
}): number {
  let end = to;
  while (isDigitAt(view, end - 1) && isDigitAt(view, end)) end++;
  const next = isPhone ? valueAcross(view, end) : undefined;
  if (next && next.start > from && EXTENSION_START.test(view.slice(from, next.start))) {
    end = next.end;
  }
  // By chance a check digit fits groups of two cards, so what it took can end inside one.
  for (let at = -1; at !== end;) {
    at = end;
    end = valueAcross(view, end, CHECKED_VALUES)?.end ?? end;
  }
  return end;
}

/** A run of backslashes counts as one character, so a long run is read once. */
const PASSWORD_CHARACTER = String.raw`(?:[^\s"',;&<>\\]|\\+(?!["ntr\\]))`;
/** The same, ending at whitespace written as a Unicode escape too. */
const JOINED_CHARACTER = String.raw`(?:[^\s"',;&<>\\]|\\+(?!["ntr\\]|u(?:000[9a-d]|0020|0085|00a0|20[02][\da-f])))`;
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
   * Widens what only decoding found so far over the rest of any number it cuts in two. The Strict
   * analysis service reads the redacted text, where half a number no longer reads as one.
   */
  keepNumbersWhole(): void {
    this.widen((cut) => this.wholeNumber(cut));
  }

  /**
   * Widens whole personal data matches only over digits that touch them, the country code of a
   * phone number and the card or IBAN they are part of: the next column holds another value.
   */
  keepValuesWhole(): void {
    this.widen((cut) => this.wholeValue(cut));
  }

  private widen(wholeOf: (cut: CutEdit) => { start: number; end: number }): void {
    if (this.written.length === 0) return;
    const starts = new Set(this.editsAsWritten.map(({ start }) => start));
    const ends = new Set(this.editsAsWritten.map(({ end }) => end));
    const widened: TextEdit[] = [];
    for (const edit of mergeRanges(this.edits)) {
      const after = widened.at(-1)?.end ?? 0;
      if (edit.end <= after) continue;
      const cut = { ...edit, after, atStart: !starts.has(edit.start), atEnd: !ends.has(edit.end) };
      const { start, end } = cut.atStart || cut.atEnd ? wholeOf(cut) : edit;
      widened.push({ ...edit, start, end });
    }
    this.edits = mergeRanges(widened);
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
      const range = sourceRange(this.asWritten, written);
      const isCut = !rest!.endsWith("]");
      joined.push({ ...range, end: isCut ? this.wholeValueEnd(range) : range.end, marker });
    }
    return this.mask(joined);
  }

  /** Where the grouped value that a mask over `range` would cut at its end stops. */
  private wholeValueEnd(range: { start: number; end: number }): number {
    const cut = { ...range, marker: "", after: 0, atStart: false, atEnd: true };
    return this.wholeIn(cut, ({ view, from, to }) => ({
      from,
      to: valueAcross(view, to)?.end ?? to,
    })).end;
  }

  /** The edit with the rest of the numbers it cuts, their edges found in each decoded reading. */
  private wholeNumber(cut: CutEdit) {
    return this.wholeIn(cut, ({ view, first, from, to }) => {
      // A value taken in whole can itself end inside the next one, as in a row of numbers.
      for (let at = -1; cut.atStart && at !== from && from > first;) {
        at = from;
        if (isDigitAt(view, from)) {
          from = numberEdge({ text: view, index: from, step: -1, from: first });
        }
        from = Math.max(first, valueAcross(view, from)?.start ?? from);
      }
      for (let at = -1; cut.atEnd && at !== to;) {
        at = to;
        if (isDigitAt(view, to - 1)) to = numberEdge({ text: view, index: to - 1, step: 1 }) + 1;
        to = valueAcross(view, to)?.end ?? to;
      }
      return { from, to };
    });
  }

  /** The edit with the digits, country code and IBAN groups that belong to the value it masks. */
  private wholeValue(cut: CutEdit) {
    return this.wholeIn(cut, ({ view, first, from, to }) => {
      const isPhone = cut.marker === PHONE_MARKER;
      return {
        from: cut.atStart ? valueStart({ view, first, from, isPhone }) : from,
        to: cut.atEnd ? valueEnd({ view, from, to, isPhone }) : to,
      };
    });
  }

  /** The widest range `widen` makes of the edit in any decoded reading, as a range of the text. */
  private wholeIn(
    { start, end, after }: CutEdit,
    widen: (at: ViewRange) => { from: number; to: number },
  ): { start: number; end: number } {
    const whole = { start, end };
    for (const reading of this.unmasked) {
      const { view, starts } = reading;
      const from = firstFrom(starts!, start);
      const to = firstFrom(starts!, end);
      if (from >= to) continue;
      const wide = widen({ view, first: firstFrom(starts!, after), from, to });
      const sent = sourceRange(reading, { start: wide.from, end: wide.to });
      whole.start = Math.min(whole.start, sent.start);
      whole.end = Math.max(whole.end, sent.end);
    }
    return whole;
  }

  redacted(): string {
    const { text, asWritten, edits, editsAsWritten } = this;
    const extra = beyondDecoded({ asWritten, matches: editsAsWritten, found: edits });
    return applyEdits({ text, edits: mergeRanges(edits.concat(extra)) });
  }
}
