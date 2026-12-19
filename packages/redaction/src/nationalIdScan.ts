/**
 * One linear pass that finds national ID and tax numbers by their check digits: one regex finds
 * digit spots, each widens to its runs, and only a window whose shape (`d3.d3.d3-d2`) the table
 * knows reaches that shape's validators. Spec: specs/data-privacy/pii-redaction.feature
 */
import { nowEpochMs } from "@langwatch/time";

import {
  FORMATS,
  type IdFormat,
  MAX_WINDOW_LENGTH,
  MAX_WINDOW_RUNS,
  WINDOW_SIZES,
} from "./nationalIdFormats.ts";

const D_KEYS = Array.from({ length: MAX_WINDOW_LENGTH + 1 }, (_, n) => `d${n}`);
const X_KEYS = Array.from({ length: MAX_WINDOW_LENGTH + 1 }, (_, n) => `x${n}`);

/** One national ID the scan found: the text as written, where it starts, its entity. */
export interface NationalIdMatch {
  raw: string;
  index: number;
  entity: string;
  isSelfProving: boolean;
}

const isDigitCode = (code: number): boolean => code >= 48 && code <= 57;
const isUpperCode = (code: number): boolean => code >= 65 && code <= 90;
const isLowerCode = (code: number): boolean => code >= 97 && code <= 122;
const isAlnumCode = (code: number): boolean =>
  isDigitCode(code) || isUpperCode(code) || isLowerCode(code);

/** Space, `.`, `-`, `/`, `(` and `+`: what a document writes between its digit groups. */
const isSeparatorCode = (code: number): boolean =>
  code === 32 || code === 46 || code === 45 || code === 47 || code === 40 || code === 43;

/** Characters that glue a number into something longer: `_`, `+`, `#`, `@`, `$`, `%`, `&`, `\`. */
const isGlueCode = (code: number): boolean =>
  code === 95 ||
  code === 43 ||
  code === 35 ||
  code === 64 ||
  code === 36 ||
  code === 37 ||
  code === 38 ||
  code === 92;

/**
 * Whether the window starting at `start` continues a longer value to its left: glued to it, or
 * joined by a separator other than a space, or, in a window spaced itself, by a space to a digit.
 */
function continuesLeft(text: string, start: number, spaced: boolean): boolean {
  if (start === 0) return false;
  const before = text.charCodeAt(start - 1);
  if (isGlueCode(before) || isAlnumCode(before)) return true;
  if (!isSeparatorCode(before) || start < 2) return false;
  const previous = text.charCodeAt(start - 2);
  if (!isAlnumCode(previous)) return false;
  return before !== 32 || (spaced && isDigitCode(previous));
}

/** The same for the right edge, plus a decimal comma (`12345678,5`). */
function continuesRight(text: string, end: number, spaced: boolean): boolean {
  if (end >= text.length) return false;
  const after = text.charCodeAt(end);
  const next = text.charCodeAt(end + 1);
  if (after === 95 || after === 64 || after === 37 || isAlnumCode(after)) return true;
  if (after === 44) return isDigitCode(next);
  if (!isSeparatorCode(after) || !isAlnumCode(next)) return false;
  return after !== 32 || (spaced && isDigitCode(next));
}

const MS_PER_YEAR = 365.25 * 24 * 3600 * 1000;

/**
 * Whether thirteen bare digits read as a millisecond timestamp from three years back to one year
 * ahead. Traces are full of those, and their digits drift through date-like values for weeks, so
 * one there counts as a national ID only beside an ID word.
 */
function isRecentMsTimestamp(digits: string): boolean {
  const value = Number(digits);
  const now = nowEpochMs();
  return value >= now - 3 * MS_PER_YEAR && value <= now + MS_PER_YEAR;
}

const ID_CUE =
  /\b(?:cnp|jmbg|em[sš]o|id(?:entity)?\s*(?:no|nr|number|card)|national\s*id|identity|identificaci[oó]n)\b/i;
const ID_CUE_WINDOW = 40;

/** Whether an ID word stands in the few characters before `start`. */
function hasIdCue(text: string, start: number): boolean {
  return ID_CUE.test(text.slice(Math.max(0, start - ID_CUE_WINDOW), start));
}

/** The first selected document a window of this shape proves itself to be, if any. */
function matchWindow({
  text,
  start,
  end,
  formats,
  key,
  allowed,
}: {
  text: string;
  start: number;
  end: number;
  formats: readonly IdFormat[];
  key: string;
  allowed: ReadonlySet<string> | null;
}): NationalIdMatch | undefined {
  let stop = end;
  if (key.includes("(")) {
    if (text.charCodeAt(end) !== 41) return undefined;
    stop = end + 1;
  }
  const spaced = key.includes(" ");
  if (continuesLeft(text, start, spaced) || continuesRight(text, stop, spaced)) return undefined;
  const raw = text.slice(start, stop);
  const format = formats.find(
    ({ entity, validate }) => (allowed === null || allowed.has(entity)) && validate(raw),
  );
  if (format === undefined) return undefined;
  if (key === "d13" && isRecentMsTimestamp(raw) && !hasIdCue(text, start)) return undefined;
  return { raw, index: start, entity: format.entity, isSelfProving: !!format.isSelfProving };
}

/**
 * The shape key of the run `[start, end)`, or undefined when no window may hold it: a run longer
 * than any document, one with a lower-case letter (except Chile's `k`), or a word of three
 * letters or more with no digit.
 */
function runKey(text: string, start: number, end: number): string | undefined {
  const length = end - start;
  if (length > MAX_WINDOW_LENGTH) return undefined;
  let digits = 0;
  for (let i = start; i < end; i++) {
    const code = text.charCodeAt(i);
    if (isDigitCode(code)) digits++;
    else if (isLowerCode(code) && !(length === 1 && code === 107)) return undefined;
  }
  if (digits === length) return D_KEYS[length];
  if (digits === 0 && length > 2) return undefined;
  return X_KEYS[length];
}

/** The shortest document as written (an Irish PPS number has eight characters). */
const MIN_LENGTH = 8;

const OTHER = 0;
const DIGIT = 1;
const CAPITAL = 2;
const SEPARATOR = 3;

/** What each ASCII character is to the first pass; anything else ends a compound. */
const CHAR_CLASS = (() => {
  const table = new Uint8Array(128);
  for (let code = 48; code <= 57; code++) table[code] = DIGIT;
  for (let code = 65; code <= 90; code++) table[code] = CAPITAL;
  table[107] = CAPITAL; // Chile writes its check character K as k as well.
  for (const separator of " .-/(+") table[separator.charCodeAt(0)] = SEPARATOR;
  return table;
})();

/**
 * Six digits, each at most three capitals or separators after the one before: every document
 * has such a spot, so the first pass is this one native sweep. A gap never holds a digit, so a
 * failed start costs a few characters, never a backtracking search.
 */
const DIGIT_SPOT = /\d(?:[A-Z .\-/(+]{0,3}\d){5}/g;

const kindAt = (text: string, index: number): number => {
  const code = text.charCodeAt(index);
  return code < 128 ? CHAR_CLASS[code]! : OTHER;
};

const isRunKind = (kind: number): boolean => kind === DIGIT || kind === CAPITAL;

/** Where the compound around `index` starts: back over runs joined by single separators. */
function compoundStart(text: string, index: number): number {
  let start = index;
  while (start > 0) {
    const kind = kindAt(text, start - 1);
    if (isRunKind(kind)) start--;
    else if (kind === SEPARATOR && start > 1 && isRunKind(kindAt(text, start - 2))) start -= 2;
    else break;
  }
  return start;
}

/** Where the compound from `index` ends, the same way forward. */
function compoundEnd(text: string, index: number): number {
  let end = index;
  while (end < text.length) {
    const kind = kindAt(text, end);
    if (isRunKind(kind)) end++;
    else if (kind === SEPARATOR && end + 1 < text.length && isRunKind(kindAt(text, end + 1))) {
      end += 2;
    } else break;
  }
  return end;
}

/**
 * Every check-digit-valid national ID in `text`, in order of where its window ends. Each digit
 * spot is widened to its compound (runs of digits and capitals joined by single separators),
 * read once when it has eight characters or more; the sweep resumes after it.
 */
export function scanNationalIds({
  text,
  allowed = null,
}: {
  text: string;
  /** The entities a caller wants; a window is read only as one of these. Null means all. */
  allowed?: ReadonlySet<string> | null;
}): NationalIdMatch[] {
  const found: NationalIdMatch[] = [];
  const spots = new RegExp(DIGIT_SPOT);
  let spot = spots.exec(text);
  while (spot !== null) {
    const from = compoundStart(text, spot.index);
    const to = compoundEnd(text, spot.index);
    if (to - from >= MIN_LENGTH) scanCompound({ text, from, to, allowed, found });
    spots.lastIndex = Math.max(to, spot.index + 1);
    spot = spots.exec(text);
  }
  return found;
}

/** The windows of one compound, read run by run. */
function scanCompound({
  text,
  from,
  to,
  allowed,
  found,
}: {
  text: string;
  from: number;
  to: number;
  allowed: ReadonlySet<string> | null;
  found: NationalIdMatch[];
}): void {
  const starts: number[] = [];
  const ends: number[] = [];
  const keys: string[] = [];
  let i = from;
  while (i < to) {
    if (!isAlnumCode(text.charCodeAt(i))) {
      i++;
      continue;
    }
    const start = i;
    while (i < to && isAlnumCode(text.charCodeAt(i))) i++;
    const key = runKey(text, start, i);
    const last = ends.length - 1;
    const joined =
      last >= 0 && start - ends[last]! === 1 && isSeparatorCode(text.charCodeAt(start - 1));
    if (key === undefined || !joined) {
      starts.length = 0;
      ends.length = 0;
      keys.length = 0;
    }
    if (key === undefined) continue;
    if (starts.length === MAX_WINDOW_RUNS) {
      starts.shift();
      ends.shift();
      keys.shift();
    }
    starts.push(start);
    ends.push(i);
    keys.push(key);
    collectWindowsEndingHere({ text, starts, ends, keys, allowed, found });
  }
}

/** Tries every window that ends at the newest run, longest last, while it fits a document. */
function collectWindowsEndingHere({
  text,
  starts,
  ends,
  keys,
  allowed,
  found,
}: {
  text: string;
  starts: readonly number[];
  ends: readonly number[];
  keys: readonly string[];
  allowed: ReadonlySet<string> | null;
  found: NationalIdMatch[];
}): void {
  const newest = keys.length - 1;
  const end = ends[newest]!;
  let length = 0;
  for (let first = newest; first >= 0; first--) {
    length += ends[first]! - starts[first]!;
    if (length > MAX_WINDOW_LENGTH) return;
    const runs = newest - first + 1;
    if (!WINDOW_SIZES.has(runs * 100 + length)) continue;
    let windowKey = keys[first]!;
    for (let run = first + 1; run <= newest; run++) {
      windowKey += text[ends[run - 1]!]! + keys[run]!;
    }
    const formats = FORMATS.get(windowKey);
    if (formats === undefined) continue;
    const match = matchWindow({
      text,
      start: starts[first]!,
      end,
      formats,
      key: windowKey,
      allowed,
    });
    if (match) found.push(match);
  }
}
