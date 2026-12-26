/**
 * A stretch of a text as the PII redaction model is sent it: escapes read and each run of spaces
 * or line breaks as one, so only what it reads is sent, counted and priced.
 * Spec: modules/data-privacy/specs/pii-read-around-patterns.feature
 */
import type { TextRange } from "./pii-name-rule.rules.ts";
import { readableViewOf } from "./pii-read-around.rules.ts";

/** What is sent, and for each code unit of it the range of the whole text it stands for. */
export type StretchText = Readonly<{ text: string; places: readonly TextRange[] }>;

/** A run of whitespace, or a letter written as an escape such as `ë`. */
const REWRITTEN = /\s+|\\{1,8}u([\da-fA-F]{4})/g;

/** `view` is `readableViewOf` the whole text, whose offsets are the text's own. */
export function stretchTextOf({
  view,
  start,
  end,
}: TextRange & Readonly<{ view: string }>): StretchText {
  const written = view.slice(start, end);
  let text = "";
  const places: TextRange[] = [];
  const keep = (range: TextRange) => {
    for (let at = range.start; at < range.end; at += 1) {
      text += written.charAt(at);
      places.push({ start: start + at, end: start + at + 1 });
    }
  };
  let from = 0;
  for (const match of written.matchAll(REWRITTEN)) {
    keep({ start: from, end: match.index });
    from = match.index + match[0].length;
    text += readOf(match);
    places.push({ start: start + match.index, end: start + from });
  }
  keep({ start: from, end: written.length });
  return trimmed({ text, places });
}

function readOf([run, code]: RegExpExecArray): string {
  const letter = code === undefined ? 0 : Number.parseInt(code, 16);
  if (letter >= 32) return String.fromCharCode(letter);
  return run.includes("\n") ? "\n" : " ";
}

/** The model trims what it is sent, so its offsets start at the first character left. */
function trimmed({ text, places }: StretchText): StretchText {
  const start = text.length - text.trimStart().length;
  const end = Math.max(start, text.trimEnd().length);
  return { text: text.slice(start, end), places: places.slice(start, end) };
}

export function stretchTextsOf({
  text,
  windows,
}: {
  text: string;
  windows: readonly TextRange[];
}): StretchText[] {
  if (windows.length === 0) return [];
  const view = readableViewOf(text);
  return windows.map((window) => stretchTextOf({ view, ...window }));
}

/** A range of what was sent as a range of the whole text. */
export function placeInText({
  stretch,
  range,
}: {
  stretch: StretchText;
  range: TextRange;
}): TextRange[] {
  const first = stretch.places[range.start];
  const last = stretch.places[range.end - 1];
  return first && last ? [{ start: first.start, end: last.end }] : [];
}
