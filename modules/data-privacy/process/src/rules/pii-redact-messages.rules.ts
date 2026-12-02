/**
 * The strings the redact API reads from chat messages (text, text parts, each string value of JSON
 * tool arguments), and the messages rebuilt with them redacted; other fields pass through.
 * Spec: modules/data-privacy/specs/pii-redact-api.feature
 */
import type { PiiRedactMessage } from "@langwatch/data-privacy-contract";

/** One string to redact: the text's or message's position, and where in the message it sits. */
export type PiiRedactSlot = Readonly<{ index: number; path?: string; text: string }>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Each string of one message, with its path and a setter onto a copy of the message. */
type MessageString = Readonly<{
  path: string;
  text: string;
  set: (copy: Record<string, unknown>, value: string) => void;
}>;

function stringsOf(message: PiiRedactMessage): MessageString[] {
  const strings: MessageString[] = [];
  const { content, tool_calls: toolCalls } = message;
  if (typeof content === "string") {
    strings.push({ path: "content", text: content, set: (copy, value) => (copy.content = value) });
  } else if (Array.isArray(content)) {
    content.forEach((part: unknown, j) => {
      if (!isRecord(part) || part.type !== "text" || typeof part.text !== "string") return;
      strings.push({
        path: `content.${j}.text`,
        text: part.text,
        set: (copy, value) => {
          const parts = copy.content as unknown[];
          parts[j] = { ...(parts[j] as Record<string, unknown>), text: value };
        },
      });
    });
  }
  if (Array.isArray(toolCalls)) {
    toolCalls.forEach((call: unknown, k) => {
      if (!isRecord(call) || !isRecord(call.function)) return;
      const args = call.function.arguments;
      if (typeof args !== "string") return;
      strings.push(...argumentStringsOf({ k, args }));
    });
  }
  return strings;
}

/** The arguments string of tool call `k` on a copy of the message. */
function argumentsOn(copy: Record<string, unknown>, k: number): string {
  const call = (copy.tool_calls as Record<string, unknown>[])[k];
  const fn = call?.function as Record<string, unknown> | undefined;
  return fn?.arguments as string;
}

function setArgumentsOn(copy: Record<string, unknown>, k: number, value: string): void {
  const calls = copy.tool_calls as Record<string, unknown>[];
  const original = calls[k] ?? {};
  calls[k] = {
    ...original,
    function: { ...(original.function as Record<string, unknown>), arguments: value },
  };
}

/** Each string value inside parsed JSON, with its key path, outermost first. */
function jsonStringsOf(value: unknown, path: readonly (string | number)[] = []) {
  const found: { path: readonly (string | number)[]; text: string }[] = [];
  if (typeof value === "string") found.push({ path, text: value });
  else if (Array.isArray(value)) {
    value.forEach((item, i) => found.push(...jsonStringsOf(item, [...path, i])));
  } else if (isRecord(value)) {
    for (const [key, item] of Object.entries(value)) {
      found.push(...jsonStringsOf(item, [...path, key]));
    }
  }
  return found;
}

function withJsonString(value: unknown, path: readonly (string | number)[], text: string): unknown {
  const [head, ...rest] = path;
  if (head === void 0) return text;
  if (Array.isArray(value)) {
    return value.map((item, i) => (i === head ? withJsonString(item, rest, text) : item));
  }
  if (isRecord(value)) {
    return { ...value, [head]: withJsonString(value[head as string], rest, text) };
  }
  return value;
}

/**
 * A tool call's arguments to redact. JSON arguments are read value by value, so each value is
 * mapped as plain text and restores after the caller parses them; a changed call is written back
 * as compact JSON. Other arguments are read as one string.
 */
function argumentStringsOf({ k, args }: { k: number; args: string }): MessageString[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(args);
  } catch {
    parsed = void 0;
  }
  const at = `tool_calls.${k}.function.arguments`;
  if (!Array.isArray(parsed) && !isRecord(parsed)) {
    return [{ path: at, text: args, set: (copy, value) => setArgumentsOn(copy, k, value) }];
  }
  return jsonStringsOf(parsed).map(({ path, text }) => ({
    path: [at, ...path].join("."),
    text,
    set: (copy, value) => {
      if (value === text) return;
      const current: unknown = JSON.parse(argumentsOn(copy, k));
      setArgumentsOn(copy, k, JSON.stringify(withJsonString(current, path, value)));
    },
  }));
}

export function slotsOfMessages(messages: readonly PiiRedactMessage[]): PiiRedactSlot[] {
  return messages.flatMap((message, index) =>
    stringsOf(message).map(({ path, text }) => ({ index, path, text })),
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
    const strings = stringsOf(message);
    if (strings.length === 0) return message;
    const copy: Record<string, unknown> = { ...message };
    if (Array.isArray(message.content)) copy.content = [...message.content];
    if (Array.isArray(message.tool_calls)) copy.tool_calls = [...message.tool_calls];
    for (const string of strings) {
      string.set(copy, redacted[next] ?? string.text);
      next++;
    }
    return copy as PiiRedactMessage;
  });
}
