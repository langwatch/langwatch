/**
 * The strings of chat messages the redact API reads, and the messages rebuilt with them redacted.
 * Only message text, text parts and tool call arguments are read; roles, ids, names and any other
 * field go back as they came. Spec: modules/data-privacy/specs/pii-redact-api.feature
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
      strings.push({
        path: `tool_calls.${k}.function.arguments`,
        text: args,
        set: (copy, value) => {
          const calls = copy.tool_calls as Record<string, unknown>[];
          const original = calls[k] ?? {};
          calls[k] = {
            ...original,
            function: { ...(original.function as Record<string, unknown>), arguments: value },
          };
        },
      });
    });
  }
  return strings;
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
