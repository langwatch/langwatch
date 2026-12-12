/** A JSON parser that keeps each string's offsets, so a value can be replaced in place. */
export type StringNode = { kind: "string"; start: number; end: number; value: string };
export type ObjectNode = { kind: "object"; entries: { key: string; value: JsonNode }[] };
export type JsonNode =
  | StringNode
  | ObjectNode
  | { kind: "array"; items: JsonNode[] }
  | { kind: "scalar" };
export type Parsed<N extends JsonNode = JsonNode> = { node: N; end: number };

/** Valid JSON nested deeper than the parser follows: neither JSON it read nor prose. */
export const TOO_DEEP = "too-deep";
export type TooDeep = typeof TOO_DEEP;

/** Deeper JSON is left to the floor rather than walked. */
const MAX_JSON_DEPTH = 64;

/** Thrown, as one shared value, when the depth limit is passed. */
const JSON_TOO_DEEP = SyntaxError("JSON too deep");

/** `text` as one JSON object, array or string with only whitespace around it, else null. */
export function parseWholeJson(text: string): JsonNode | TooDeep | null {
  const start = skipWhitespace(text, 0);
  const first = text[start];
  if (first !== "{" && first !== "[" && first !== '"') return null;
  const parsed = parseJsonAt(text, start);
  if (parsed === null || parsed === TOO_DEEP) return parsed;
  if (skipWhitespace(text, parsed.end) !== text.length) return null;
  return parsed.node;
}

/** The JSON value starting at `start`, with string offsets into `text`; null when invalid. */
export function parseJsonAt(text: string, start: number): Parsed | TooDeep | null {
  try {
    return parseValue({ text, at: start, depth: 0 });
  } catch (error) {
    if (error === JSON_TOO_DEEP) return TOO_DEEP;
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

/** Every parse failure is a SyntaxError, as JSON.parse's own are. */
function invalidJson(): SyntaxError {
  return SyntaxError("Invalid JSON");
}

const NUMBER = /-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const LITERALS = ["true", "false", "null"] as const;

function parseValue({ text, at, depth }: { text: string; at: number; depth: number }): Parsed {
  if (depth > MAX_JSON_DEPTH) throw JSON_TOO_DEEP;
  const i = skipWhitespace(text, at);
  const c = text[i];
  if (c === '"') return parseString(text, i);
  if (c === "{") return parseObject({ text, start: i, depth });
  if (c === "[") return parseArray({ text, start: i, depth });
  const literal = LITERALS.find((candidate) => text.startsWith(candidate, i));
  if (literal !== undefined) return { node: { kind: "scalar" }, end: i + literal.length };
  NUMBER.lastIndex = i;
  const number = NUMBER.exec(text);
  if (number === null || number[0].length === 0) throw invalidJson();
  return { node: { kind: "scalar" }, end: i + number[0].length };
}

function parseString(text: string, start: number): Parsed<StringNode> {
  let escaped = false;
  for (let j = start + 1; j < text.length; j++) {
    const code = text.charCodeAt(j);
    if (code === 0x5c) {
      escaped = true;
      j++;
    } else if (code === 0x22) {
      const literal = text.slice(start, j + 1);
      const value = escaped ? decodeEscaped(literal) : literal.slice(1, -1);
      return { node: { kind: "string", start, end: j + 1, value }, end: j + 1 };
    } else if (code < 0x20) {
      throw invalidJson();
    }
  }
  throw invalidJson();
}

function decodeEscaped(literal: string): string {
  try {
    return JSON.parse(literal) as string;
  } catch {
    throw invalidJson();
  }
}

function parseObject({
  text,
  start,
  depth,
}: {
  text: string;
  start: number;
  depth: number;
}): Parsed {
  const entries: ObjectNode["entries"] = [];
  let i = skipWhitespace(text, start + 1);
  if (text[i] === "}") return { node: { kind: "object", entries }, end: i + 1 };
  while (i < text.length) {
    if (text[i] !== '"') break;
    const key = parseString(text, i);
    i = skipWhitespace(text, key.end);
    if (text[i] !== ":") break;
    const value = parseValue({ text, at: i + 1, depth: depth + 1 });
    entries.push({ key: key.node.value, value: value.node });
    i = skipWhitespace(text, value.end);
    if (text[i] === "}") return { node: { kind: "object", entries }, end: i + 1 };
    if (text[i] !== ",") break;
    i = skipWhitespace(text, i + 1);
  }
  throw invalidJson();
}

function parseArray({
  text,
  start,
  depth,
}: {
  text: string;
  start: number;
  depth: number;
}): Parsed {
  const items: JsonNode[] = [];
  let i = skipWhitespace(text, start + 1);
  if (text[i] === "]") return { node: { kind: "array", items }, end: i + 1 };
  while (i < text.length) {
    const value = parseValue({ text, at: i, depth: depth + 1 });
    items.push(value.node);
    i = skipWhitespace(text, value.end);
    if (text[i] === "]") return { node: { kind: "array", items }, end: i + 1 };
    if (text[i] !== ",") break;
    i++;
  }
  throw invalidJson();
}

function skipWhitespace(text: string, from: number): number {
  let i = from;
  while (i < text.length) {
    const code = text.charCodeAt(i);
    if (code !== 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) return i;
    i++;
  }
  return i;
}
