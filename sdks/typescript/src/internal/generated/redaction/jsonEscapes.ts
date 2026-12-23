/**
 * Reads text that holds JSON the way its reader sees it: detectors match on the decoded copy, and
 * edits land on the text as sent, over whole escapes, so valid JSON stays valid.
 * Spec: specs/data-privacy/redaction-json-escapes.feature
 */

/** One way to read a text: a copy, and where each of its characters starts in the text as sent. */
export interface JsonReading {
  text: string;
  view: string;
  /** One entry per character of `view` plus the end; null when the view is the text itself. */
  starts: Int32Array | null;
  /** Where an edit may start and end, when the view is the text itself but holds escapes. */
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
  private isValidJson: boolean | undefined;
  private readonly starts: Int32Array;
  private readonly parts: string[] = [];
  private length = 0;

  constructor(text: string, rule: LooseRule) {
    this.text = text;
    this.rule = rule;
    this.starts = new Int32Array(text.length + 1);
  }

  /** Whether the whole text is JSON, so that every quoted string in it surely is one. */
  isJson(): boolean {
    return (this.isValidJson ??= JSON_START.test(this.text) && isJson(this.text));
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
function decode(text: string, rule: LooseRule): Decoded {
  const builder = new ViewBuilder(text, rule);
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
  if (!hasEscapes || !inner.includes("\\")) {
    builder.add(inner, (index) => at[index]!);
    return;
  }
  const nested = decode(inner, builder.rule);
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

/** The text as written, for a customer's pattern made for that spelling. */
export function asWrittenReading({ text, starts }: JsonReading): JsonReading {
  return { text, view: text, starts: null, boundaries: starts ?? undefined };
}

/** Whether `text` may hold JSON, so its escapes and its structure count. */
export function mayHoldJson(text: string): boolean {
  return JSON_START.test(text) || (text.includes("\\") && text.includes('"'));
}

/** The first boundary at or after `index`. */
function boundaryAfter(boundaries: Int32Array, index: number): number {
  let low = 0;
  let high = boundaries.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (boundaries[middle]! < index) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The range of the text as sent that `[start, end)` of the view covers, over whole escapes. */
export function sourceRange(
  { starts, boundaries }: JsonReading,
  range: { start: number; end: number },
): { start: number; end: number } {
  if (starts !== null) {
    let { end } = range;
    while (end > range.start && end + 1 < starts.length && starts[end] === starts[end - 1]) end++;
    return { start: starts[range.start]!, end: starts[end]! };
  }
  if (boundaries === undefined) return { start: range.start, end: range.end };
  const first = boundaryAfter(boundaries, range.start);
  const start = boundaries[first]! > range.start ? boundaries[first - 1]! : range.start;
  return { start, end: boundaries[boundaryAfter(boundaries, range.end)]! };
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
    if (NESTED_JSON_START.test(inner) && isJson(inner)) {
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

function editsIn({
  reading,
  regex,
  replacementOf,
  windowsOf,
}: {
  reading: JsonReading;
  regex: RegExp;
  replacementOf: (match: string[]) => string | null;
  windowsOf: (view: string) => Windows;
}): { edits: TextEdit[]; count: number } {
  const edits: TextEdit[] = [];
  let count = 0;
  const { view } = reading;
  for (const { match, at } of matchesIn({ view, regex, windows: windowsOf(view) })) {
    const replacement = replacementOf(match);
    if (replacement === null) continue;
    count++;
    const { start, end, marker } = changedPart(match[0], replacement);
    if (start === end && marker === "") continue;
    edits.push({ ...sourceRange(reading, { start: at + start, end: at + end }), marker });
  }
  return { edits, count };
}

/**
 * `String.replace` on every reading of a text, applied to the text as sent. `replacementOf`
 * returns null to leave a match alone; `windowsOf` cuts a long view into the pieces to scan.
 */
export function replaceInReadings({
  readings,
  shouldReadAsWritten = false,
  windowsOf = wholeView,
  ...rule
}: {
  readings: readonly JsonReading[];
  regex: RegExp;
  replacementOf: (match: string[]) => string | null;
  shouldReadAsWritten?: boolean;
  windowsOf?: (view: string) => Windows;
}): { readings: readonly JsonReading[]; count: number } {
  let current = readings;
  let count = 0;
  const scan = (reading: JsonReading): void => {
    if (count > 0 && !rule.regex.global) return;
    const found = editsIn({ reading, windowsOf, ...rule });
    count += found.count;
    if (found.edits.length > 0) {
      current = readJsonText(applyEdits({ text: reading.text, edits: found.edits }));
    }
  };
  for (let i = 0; i < current.length; i++) scan(current[i]!);
  if (shouldReadAsWritten && current[0]!.starts !== null) scan(asWrittenReading(current[0]!));
  return { readings: current, count };
}
