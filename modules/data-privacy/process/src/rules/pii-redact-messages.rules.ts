/**
 * The strings the redact API reads from chat messages (text, text parts, each string, key and
 * number of JSON tool arguments), and the messages rebuilt with them redacted.
 * Spec: modules/data-privacy/specs/pii-redact-api.feature
 */
import type { PiiRedactMessage } from "@langwatch/data-privacy-contract";

/** One string to redact: the text's or message's position, and where in the message it sits. */
export type PiiRedactSlot = Readonly<{ index: number; path?: string; text: string }>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One string of a message and its path. */
type MessageString = Readonly<{ path: string; text: string }>;

/** The strings of one message and how to write their redacted forms onto a copy of it. */
type MessageStrings = Readonly<{
  strings: MessageString[];
  apply: (copy: Record<string, unknown>, values: readonly string[]) => void;
}>;

type Setter = (copy: Record<string, unknown>, values: readonly string[]) => void;
type Collected = { strings: MessageString[]; setters: Setter[] };

function collectContent(content: PiiRedactMessage["content"], into: Collected): void {
  const { strings, setters } = into;
  if (typeof content === "string") {
    const at = strings.length;
    strings.push({ path: "content", text: content });
    setters.push((copy, values) => (copy.content = values[at] ?? content));
    return;
  }
  if (!Array.isArray(content)) return;
  content.forEach((part: unknown, j) => {
    if (!isRecord(part) || part.type !== "text" || typeof part.text !== "string") return;
    const at = strings.length;
    const text = part.text;
    strings.push({ path: `content.${j}.text`, text });
    setters.push((copy, values) => {
      const parts = copy.content as unknown[];
      parts[j] = { ...(parts[j] as Record<string, unknown>), text: values[at] ?? text };
    });
  });
}

function collectToolCalls(toolCalls: unknown, into: Collected): void {
  if (!Array.isArray(toolCalls)) return;
  toolCalls.forEach((call: unknown, k) => {
    if (!isRecord(call) || !isRecord(call.function)) return;
    const args = call.function.arguments;
    if (typeof args !== "string") return;
    const from = into.strings.length;
    const tokens = argumentTokensOf({ k, args });
    into.strings.push(...tokens.map(({ path, text }) => ({ path, text })));
    into.setters.push((copy, values) => {
      const rebuilt = argumentsWith({ args, tokens, values: values.slice(from) });
      if (rebuilt !== args) setArgumentsOn(copy, k, rebuilt);
    });
  });
}

function stringsOf(message: PiiRedactMessage): MessageStrings {
  const into: Collected = { strings: [], setters: [] };
  collectContent(message.content, into);
  collectToolCalls(message.tool_calls, into);
  return {
    strings: into.strings,
    apply: (copy, values) => {
      for (const set of into.setters) set(copy, values);
    },
  };
}

function setArgumentsOn(copy: Record<string, unknown>, k: number, value: string): void {
  const calls = copy.tool_calls as Record<string, unknown>[];
  const original = calls[k] ?? {};
  calls[k] = {
    ...original,
    function: { ...(original.function as Record<string, unknown>), arguments: value },
  };
}

/** A string or number token of JSON arguments: its source span, path and the text sent. */
type ArgumentToken = Readonly<{
  path: string;
  text: string;
  start: number;
  end: number;
  kind: "string" | "number" | "whole";
}>;

const NUMBER_TOKEN = /-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y;
const LITERAL_TOKEN = /true|false|null/y;

/** Marks the path of a JSON key, so it never reads as the path of the member's value. */
const KEY_PATH_SUFFIX = "#key";

/** Where the string literal opening at `start` ends, past its closing quote. */
function stringEndOf(source: string, start: number): number {
  let at = start + 1;
  while (at < source.length && source[at] !== '"') at += source[at] === "\\" ? 2 : 1;
  return at + 1;
}

/** One open JSON container while walking the arguments: its path and the member being read. */
type Frame = { path: string; array: boolean; index: number; key: string | null; onKey: boolean };

function memberPathOf(frame: Frame): string {
  return `${frame.path}.${frame.array ? frame.index : (frame.key ?? "")}`;
}

/** The state of one walk over JSON arguments. */
type Walk = { source: string; root: string; at: number; stack: Frame[]; tokens: ArgumentToken[] };

function pathHere(walk: Walk): string {
  const frame = walk.stack.at(-1);
  return frame ? memberPathOf(frame) : walk.root;
}

const STRUCTURE: Readonly<Record<string, (walk: Walk, frame: Frame | undefined) => void>> = {
  "{": (walk) => walk.stack.push(openFrame(walk, false)),
  "[": (walk) => walk.stack.push(openFrame(walk, true)),
  "}": (walk) => walk.stack.pop(),
  "]": (walk) => walk.stack.pop(),
  ",": (_, frame) => {
    if (!frame) return;
    if (frame.array) frame.index++;
    else frame.onKey = true;
  },
  ":": (_, frame) => {
    if (frame) frame.onKey = false;
  },
};

function openFrame(walk: Walk, array: boolean): Frame {
  return { path: pathHere(walk), array, index: 0, key: null, onKey: !array };
}

function readString(walk: Walk, frame: Frame | undefined): void {
  const start = walk.at;
  const end = stringEndOf(walk.source, start);
  const text = JSON.parse(walk.source.slice(start, end)) as string;
  const isKey = frame !== void 0 && !frame.array && frame.onKey;
  if (isKey) frame.key = text;
  const path = isKey ? `${pathHere(walk)}${KEY_PATH_SUFFIX}` : pathHere(walk);
  walk.tokens.push({ path, text, start, end, kind: "string" });
  walk.at = end;
}

function readScalar(walk: Walk): void {
  NUMBER_TOKEN.lastIndex = walk.at;
  const number = NUMBER_TOKEN.exec(walk.source)?.[0];
  if (number) {
    const end = walk.at + number.length;
    walk.tokens.push({ path: pathHere(walk), text: number, start: walk.at, end, kind: "number" });
    walk.at = end;
    return;
  }
  LITERAL_TOKEN.lastIndex = walk.at;
  walk.at += LITERAL_TOKEN.exec(walk.source)?.[0].length ?? 1;
}

/**
 * Every string (keys included) and number of valid JSON arguments, at its place in the source,
 * so keys and numbers reach the model too and the source is changed only where a value changed.
 */
function jsonTokensOf(source: string, root: string): ArgumentToken[] {
  const walk: Walk = { source, root, at: 0, stack: [], tokens: [] };
  while (walk.at < source.length) {
    const char = source[walk.at] ?? "";
    const frame = walk.stack.at(-1);
    const structural = STRUCTURE[char];
    if (structural) {
      structural(walk, frame);
      walk.at++;
    } else if (char === '"') readString(walk, frame);
    else readScalar(walk);
  }
  return walk.tokens;
}

/**
 * A tool call's arguments to redact. In JSON arguments (an object or array) every string, key
 * and number is read on its own, so a mapping value is plain text; other arguments are one string.
 */
function argumentTokensOf({ k, args }: { k: number; args: string }): ArgumentToken[] {
  const at = `tool_calls.${k}.function.arguments`;
  let parsed: unknown;
  try {
    parsed = JSON.parse(args);
  } catch {
    parsed = void 0;
  }
  if (!Array.isArray(parsed) && !isRecord(parsed)) {
    return [{ path: at, text: args, start: 0, end: args.length, kind: "whole" }];
  }
  return jsonTokensOf(args, at);
}

/**
 * The arguments with each changed token replaced in place: a JSON token by its redacted text as a
 * JSON string, so every byte that did not change is kept as sent.
 */
function argumentsWith({
  args,
  tokens,
  values,
}: {
  args: string;
  tokens: readonly ArgumentToken[];
  values: readonly string[];
}): string {
  let out = "";
  let cursor = 0;
  tokens.forEach((token, i) => {
    const value = values[i] ?? token.text;
    if (value === token.text) return;
    if (token.kind === "whole") {
      out += value;
      cursor = args.length;
      return;
    }
    out += args.slice(cursor, token.start) + JSON.stringify(value);
    cursor = token.end;
  });
  return out + args.slice(cursor);
}

export function slotsOfMessages(messages: readonly PiiRedactMessage[]): PiiRedactSlot[] {
  return messages.flatMap((message, index) =>
    stringsOf(message).strings.map(({ path, text }) => ({ index, path, text })),
  );
}

/** The messages with each slot's string replaced by `redacted`, in `slotsOfMessages` order. */
export function messagesWithRedacted({
  messages,
  redacted,
}: {
  messages: readonly PiiRedactMessage[];
  redacted: readonly string[];
}): PiiRedactMessage[] {
  let next = 0;
  return messages.map((message) => {
    const { strings, apply } = stringsOf(message);
    if (strings.length === 0) return message;
    const copy: Record<string, unknown> = { ...message };
    if (Array.isArray(message.content)) copy.content = [...message.content];
    if (Array.isArray(message.tool_calls)) copy.tool_calls = [...message.tool_calls];
    apply(
      copy,
      strings.map((string, i) => redacted[next + i] ?? string.text),
    );
    next += strings.length;
    return copy as PiiRedactMessage;
  });
}
