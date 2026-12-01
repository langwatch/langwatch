/**
 * Reads TraceQL into tokens (ADR-202, amendment 2026-12-01). Strict on purpose: text it cannot
 * read is refused with its position, never guessed, and what is sent to Tempo is written again
 * from these tokens, so Tempo never sees the caller's own characters.
 */
import { StaffTraceQueryRefusedError } from "@langwatch/staff-access-contract";

export type TraceQlToken = Readonly<{
  kind: "string" | "number" | "duration" | "word" | "operator" | "punctuation";
  /** A string's decoded value; any other token as written. */
  text: string;
  position: number;
}>;

/** Longest first, so `!>>` is never read as `!` and `>>`. */
const OPERATORS = [
  "&>>",
  "&<<",
  "!>>",
  "!<<",
  "&&",
  "||",
  ">>",
  "<<",
  "!~",
  "=~",
  "!=",
  ">=",
  "<=",
  "&>",
  "&<",
  "&~",
  "!>",
  "!<",
  "=",
  "~",
  ">",
  "<",
  "!",
  "|",
] as const;
const PUNCTUATION = "{}(),";
const WHITESPACE = " \t\n\r";

const WORD_START = /[A-Za-z_.]/;
const WORD_REST = /[A-Za-z0-9_.:]/;
const NUMBER = /\d+(?:\.\d+)?/y;
const DURATION = /(?:\d+(?:\.\d+)?(?:ns|us|µs|ms|s|m|h))+/y;
/** What may follow a word or a number: anything else would belong to a name Tempo reads longer. */
const BOUNDARY = /[\s{}(),=!<>&|~]/;

const ESCAPES: Readonly<Record<string, string>> = {
  '"': '"',
  "\\": "\\",
  n: "\n",
  t: "\t",
  r: "\r",
};

const refuse = (reason: string, position: number): never => {
  throw new StaffTraceQueryRefusedError({ reason, position });
};

/** @throws {StaffTraceQueryRefusedError} naming the first position that cannot be read */
export function traceQlTokensOf(query: string): TraceQlToken[] {
  const tokens: TraceQlToken[] = [];
  let at = 0;
  while (at < query.length) {
    const char = query.charAt(at);
    if (WHITESPACE.includes(char)) {
      at += 1;
      continue;
    }
    if (query.startsWith("//", at) || query.startsWith("/*", at)) {
      at = endOfComment(query, at);
      continue;
    }
    const read = tokenAt(query, at);
    tokens.push(read.token);
    at = read.end;
  }
  return tokens;
}

function tokenAt(query: string, at: number): { token: TraceQlToken; end: number } {
  const char = query.charAt(at);
  if (char === '"' || char === "`") {
    const { value, end } = char === '"' ? quotedAt(query, at) : rawAt(query, at);
    return { token: { kind: "string", text: value, position: at }, end };
  }
  if (/\d/.test(char)) return numberAt(query, at);
  if (WORD_START.test(char)) return wordAt(query, at);
  const operator = OPERATORS.find((candidate) => query.startsWith(candidate, at));
  if (operator) {
    const token = { kind: "operator", text: operator, position: at } as const;
    return { token, end: at + operator.length };
  }
  if (PUNCTUATION.includes(char)) {
    return { token: { kind: "punctuation", text: char, position: at }, end: at + 1 };
  }
  return refuse("this character is not read", at);
}

function endOfComment(query: string, at: number): number {
  if (query.startsWith("//", at)) {
    const line = query.indexOf("\n", at);
    return line < 0 ? query.length : line + 1;
  }
  const close = query.indexOf("*/", at + 2);
  return close < 0 ? refuse("the comment is not closed", at) : close + 2;
}

function quotedAt(query: string, at: number): { value: string; end: number } {
  let value = "";
  let next = at + 1;
  while (next < query.length) {
    const char = query.charAt(next);
    if (char === '"') return { value: readableText(value, at), end: next + 1 };
    if (char === "\n" || char === "\r") return refuse("the string is not closed", at);
    if (char === "\\") {
      const { decoded, end } = escapeAt(query, next);
      value += decoded;
      next = end;
    } else {
      value += char;
      next += 1;
    }
  }
  return refuse("the string is not closed", at);
}

function escapeAt(query: string, at: number): { decoded: string; end: number } {
  const kind = query.charAt(at + 1);
  const simple = ESCAPES[kind];
  if (simple !== undefined) return { decoded: simple, end: at + 2 };
  const unicode = /^[0-9a-fA-F]{4}$/.exec(query.slice(at + 2, at + 6));
  if (kind === "u" && unicode) {
    return { decoded: String.fromCharCode(Number.parseInt(unicode[0], 16)), end: at + 6 };
  }
  return refuse("this escape is not read", at);
}

function rawAt(query: string, at: number): { value: string; end: number } {
  const close = query.indexOf("`", at + 1);
  if (close < 0) return refuse("the string is not closed", at);
  return { value: readableText(query.slice(at + 1, close), at), end: close + 1 };
}

/** Control characters and broken surrogates have no one spelling, so they are refused. */
function readableText(value: string, at: number): string {
  // oxlint-disable-next-line no-control-regex -- the control characters are what is refused
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ufeff]/.test(value)) {
    return refuse("the string holds a control character", at);
  }
  return /\p{Surrogate}/u.test(value) ? refuse("the string is not valid unicode", at) : value;
}

function numberAt(query: string, at: number): { token: TraceQlToken; end: number } {
  for (const [kind, pattern] of [
    ["duration", DURATION],
    ["number", NUMBER],
  ] as const) {
    pattern.lastIndex = at;
    const text = pattern.exec(query)?.[0];
    if (text !== undefined && isBoundary(query, at + text.length)) {
      // Sent as ASCII, so a position in characters is one in bytes.
      const sent = text.replaceAll("µs", "us");
      return { token: { kind, text: sent, position: at }, end: at + text.length };
    }
  }
  return refuse("this number is not read", at);
}

/** A field, scope, stage or keyword; `span."http.route"` reads as `span.http.route`. */
function wordAt(query: string, at: number): { token: TraceQlToken; end: number } {
  let text = "";
  let next = at;
  while (next < query.length && !isBoundary(query, next)) {
    const char = query.charAt(next);
    const isQuoted = char === '"' && text.endsWith(".");
    if (!isQuoted && !WORD_REST.test(char)) return refuse("this character is not read", next);
    const part = isQuoted ? quotedNameAt(query, next) : char;
    text += part;
    next += part.length + (isQuoted ? 2 : 0);
  }
  return { token: { kind: "word", text, position: at }, end: next };
}

/** The name between the quote at `at` and the next one, which ends the word. */
function quotedNameAt(query: string, at: number): string {
  const close = query.indexOf('"', at + 1);
  const name = close < 0 ? "" : query.slice(at + 1, close);
  const isRead = /^[A-Za-z0-9_.]+$/.test(name) && isBoundary(query, close + 1);
  return isRead ? name : refuse("this quoted name is not read", at);
}

const isBoundary = (query: string, at: number): boolean =>
  at >= query.length || BOUNDARY.test(query.charAt(at));

/** A string token as TraceQL text with the one escaping this module writes. */
export function traceQlString(value: string): string {
  const escaped = value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\n", "\\n")
    .replaceAll("\t", "\\t")
    .replaceAll("\r", "\\r")
    .replaceAll(/[^\u0020-\u007e]/gu, escapedChar);
  return `"${escaped}"`;
}

/** Half of a surrogate pair is no character, and reads as the replacement one. */
function escapedChar(char: string): string {
  const code = char.codePointAt(0) ?? 0xfffd;
  const hex = (code >= 0xd800 && code <= 0xdfff ? 0xfffd : code).toString(16);
  return hex.length > 4 ? `\\U${hex.padStart(8, "0")}` : `\\u${hex.padStart(4, "0")}`;
}
