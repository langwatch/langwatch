/**
 * Reads text that holds JSON the way its reader sees it: detectors match on the decoded copy, and
 * edits land on the text as sent, over whole escapes, so valid JSON stays valid.
 * Spec: specs/data-privacy/redaction-json-escapes.feature
 */

/** The decoded copy of a text, and where each of its characters starts in the text as sent. */
export interface JsonReading {
  text: string;
  view: string;
  /** One entry per character of `view` plus the end; null when the view is the text itself. */
  starts: Int32Array | null;
  /** The letters read as part of a line break or tab where the backslash may be ordinary text. */
  looseLetters: ReadonlySet<number>;
}

type Decoded = { view: string; starts: Int32Array; looseLetters: Set<number> };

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
const JSON_START = /^\s*["[{]/;
const NESTED_JSON_START = /^\s*[[{]/;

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
  readonly looseLetters = new Set<number>();
  private readonly text: string;
  private readonly starts: Int32Array;
  private readonly parts: string[] = [];
  private length = 0;

  constructor(text: string) {
    this.text = text;
    this.starts = new Int32Array(text.length + 1);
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
    return { view: this.parts.join(""), starts, looseLetters: this.looseLetters };
  }
}

/** The content of one quoted string, its escapes read once, and where each character starts. */
type DecodedContent = { inner: string; at: number[]; hasEscapes: boolean };

function decodeContent(text: string, from: number, to: number): DecodedContent {
  const parts: string[] = [];
  const at: number[] = [];
  let plainFrom = from;
  let i = from;
  while (i < to) {
    const escape = text.charCodeAt(i) === BACKSLASH ? escapeAt(text, i) : undefined;
    if (escape === undefined || i + escape.length > to) {
      at.push(i++);
      continue;
    }
    parts.push(text.slice(plainFrom, i), escape.char);
    at.push(i);
    i += escape.length;
    plainFrom = i;
  }
  parts.push(text.slice(plainFrom, to));
  return { inner: parts.join(""), at, hasEscapes: plainFrom > from };
}

/** One pass over the text; a quoted string that breaks off at a line end is read as plain text. */
function decode(text: string): Decoded {
  const builder = new ViewBuilder(text);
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
    addContent(builder, decodeContent(text, i, end));
    plainFrom = end;
    i = end + 1;
  }
  builder.copy(plainFrom, text.length);
  return builder.build();
}

function addContent(builder: ViewBuilder, content: DecodedContent): void {
  const { inner, at, hasEscapes } = content;
  // An escape still there is one more level: JSON inside this string, such as a tool's arguments.
  if (!hasEscapes || !inner.includes("\\")) {
    builder.add(inner, (index) => at[index]!);
    return;
  }
  const nested = decode(inner);
  builder.add(nested.view, (index) => at[nested.starts[index]!]!);
  for (const letter of nested.looseLetters) builder.looseLetters.add(at[letter]!);
}

/**
 * The run of backslashes at `index`, outside a quoted string. Only a line break or a tab is read
 * there, however many times it was escaped; `\"` never opens a string.
 */
function addLooseEscape(builder: ViewBuilder, text: string, index: number): number {
  let last = index;
  while (text.charCodeAt(last + 1) === BACKSLASH) last++;
  const escape = escapeAt(text, last);
  if (escape !== undefined && LINE_BREAKS.includes(escape.char)) {
    builder.add(escape.char, () => index);
    if (escape.length === 2) builder.looseLetters.add(last + 1);
    return last + escape.length;
  }
  const isQuoteEscaped = (last - index) % 2 === 0 && text.charCodeAt(last + 1) === QUOTE;
  const end = last + (isQuoteEscaped ? 2 : 1);
  builder.copy(index, end);
  return end;
}

/** The text as detectors should read it; text with no quote or no backslash reads as written. */
export function readJsonText(text: string): JsonReading {
  if (!text.includes("\\") || !text.includes('"')) {
    return { text, view: text, starts: null, looseLetters: new Set() };
  }
  return { text, ...decode(text) };
}

/** Whether `text` may hold JSON, so its escapes and its structure count. */
export function mayHoldJson(text: string): boolean {
  return JSON_START.test(text) || (text.includes("\\") && text.includes('"'));
}

/** Where `index` of the view stands in the text as sent. */
export function sourceIndex(reading: JsonReading, index: number): number {
  return reading.starts === null ? index : reading.starts[index]!;
}

/**
 * Where a match starts in the text as sent. An address after a `\t` that may be ordinary text, as
 * in `CORP\tom@example.com`, takes that letter too, so none of the name stays.
 */
export function sourceStart(reading: JsonReading, index: number, isAddress = false): number {
  const start = sourceIndex(reading, index);
  return isAddress && reading.looseLetters.has(start - 1) ? start - 1 : start;
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * What each character of valid JSON is: 0 inside a string, else the nesting level, from 1, of the
 * JSON whose punctuation, number or quote it is.
 */
function structureOf(text: string, level: number): Uint8Array {
  const levels = new Uint8Array(text.length).fill(level);
  let open = text.indexOf('"');
  while (open !== -1) {
    const close = closingQuote(text, open + 1);
    if (typeof close !== "number") break;
    levels.fill(0, open + 1, close);
    const { inner, at } = decodeContent(text, open + 1, close);
    if (NESTED_JSON_START.test(inner) && isJson(inner)) {
      const nested = structureOf(inner, level + 1);
      for (let i = 0; i < nested.length; i++) levels.fill(nested[i]!, at[i], at[i + 1] ?? close);
    }
    open = text.indexOf('"', close + 1);
  }
  return levels;
}

/** A double quote as written at a nesting level: `"`, then `\"`, then `\\\"`. */
function quoteAt(level: number): string {
  let quote = '"';
  for (let i = 1; i < level; i++) quote = JSON.stringify(quote).slice(1, -1);
  return quote;
}

const NUMBER_START = /[-\d]/;
const NUMBER_CHARACTER = /[-+.\deE]/;

/** The JSON number around `index`, which may start before the edit that touches it. */
function numberAround(text: string, levels: Uint8Array, index: number): [number, number] {
  const isPart = (at: number): boolean =>
    levels[at] === levels[index] && NUMBER_CHARACTER.test(text[at] ?? "");
  let start = index;
  while (start > 0 && isPart(start - 1)) start--;
  let end = index + 1;
  while (end < text.length && isPart(end)) end++;
  return [start, end];
}

/**
 * One edit as the edits that keep the JSON valid: text inside strings goes, a number becomes a
 * quoted marker, and the punctuation between them stays.
 */
function editsWithinStructure(text: string, levels: Uint8Array, edit: TextEdit): TextEdit[] {
  const parts: TextEdit[] = [];
  let i = edit.start;
  while (i < edit.end) {
    const level = levels[i]!;
    if (level === 0) {
      const start = i;
      while (i < edit.end && levels[i] === 0) i++;
      parts.push({ start, end: i, marker: edit.marker });
    } else if (NUMBER_START.test(text[i]!)) {
      const [start, end] = numberAround(text, levels, i);
      parts.push({ start, end, marker: `${quoteAt(level)}${edit.marker}${quoteAt(level)}` });
      i = end;
    } else i++;
  }
  return parts;
}

/** The text with every edit applied; edits are in order and do not overlap. */
export function applyEdits({ text, edits }: { text: string; edits: readonly TextEdit[] }): string {
  if (edits.length === 0) return text;
  const levels = JSON_START.test(text) && isJson(text) ? structureOf(text, 1) : null;
  const applied =
    levels === null ? edits : edits.flatMap((edit) => editsWithinStructure(text, levels, edit));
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

/**
 * `String.replace` on the decoded copy, applied to the text as sent. `replacementOf` returns null
 * to leave a match alone; `windows` are the pieces of the view to scan, all of it when omitted.
 */
export function replaceInReading({
  reading,
  regex,
  replacementOf,
  isAddress = false,
  windows = [{ from: 0, to: reading.view.length }],
}: {
  reading: JsonReading;
  regex: RegExp;
  replacementOf: (match: string[]) => string | null;
  isAddress?: boolean;
  windows?: readonly { from: number; to: number }[];
}): { text: string; count: number } {
  const edits: TextEdit[] = [];
  let count = 0;
  for (const { from, to } of windows) {
    for (const match of reading.view.slice(from, to).matchAll(regex)) {
      const replacement = replacementOf(match);
      if (replacement === null) continue;
      count++;
      const { start, end, marker } = changedPart(match[0], replacement);
      if (start === end && marker === "") continue;
      edits.push({
        start: sourceStart(reading, from + match.index + start, isAddress),
        end: sourceIndex(reading, from + match.index + end),
        marker,
      });
    }
  }
  return { text: applyEdits({ text: reading.text, edits }), count };
}
