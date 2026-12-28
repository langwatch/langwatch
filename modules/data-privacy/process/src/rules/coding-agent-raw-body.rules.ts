import type { ContentCategory } from "@langwatch/data-privacy-contract";

import { isUnknownRecord } from "./otlp-content-strip.rules.ts";

type DroppedCategories = ReadonlySet<ContentCategory>;

/** The raw body as it may be stored; `removed` when nothing of it may, or it cannot be read. */
type RawBodyDrop = { kind: "kept" } | { kind: "replaced"; json: string } | { kind: "removed" };

/** What a model answered besides its text: the cost canonicaliser reads the cache split here. */
const RESPONSE_METADATA_KEYS = ["id", "type", "role", "model", "stop_reason", "usage"] as const;

/** `tool_use`, `tool_result` and the server-side spellings such as `web_search_tool_result`. */
const TOOL_BLOCK = /(?:^|_)tool_(?:use|result)$/;

const TOOL_RESULT_BLOCK = /(?:^|_)tool_result$/;

/** What the agent itself puts inside a person's turn; the rest of the turn is theirs. */
const SYSTEM_REMINDER = /<system-reminder(?:\s[^<>]*)?>[\s\S]*?(?:<\/system-reminder>|$)/g;

type ParsedBody = { kind: "read"; body: Record<string, unknown> } | { kind: "unreadable" };

function parseBody(text: string): ParsedBody {
  try {
    const parsed: unknown = JSON.parse(text);

    return isUnknownRecord(parsed) ? { kind: "read", body: parsed } : { kind: "unreadable" };
  } catch {
    return { kind: "unreadable" };
  }
}

function isBlockOf(block: unknown, kinds: RegExp): boolean {
  return isUnknownRecord(block) && typeof block.type === "string" && kinds.test(block.type);
}

/** One message without the given blocks, or undefined when it held nothing else. */
function withoutBlocks(message: unknown, kinds: RegExp): unknown {
  if (!isUnknownRecord(message)) return message;
  if (message.role === "tool" || message.role === "function") return undefined;
  if (!Array.isArray(message.content)) return message;
  const content = message.content.filter((block) => !isBlockOf(block, kinds));

  return content.length === 0 ? undefined : { ...message, content };
}

function withoutToolCalls(message: unknown): unknown {
  if (!isUnknownRecord(message)) return message;
  const { tool_calls: _calls, ...rest } = message;

  return rest;
}

/** A message or a block without reminders in its text, or in the blocks a tool result holds. */
function withoutReminders(value: unknown): unknown {
  if (typeof value === "string") return value.replace(SYSTEM_REMINDER, "");
  if (Array.isArray(value)) return value.map(withoutReminders);
  if (!isUnknownRecord(value)) return value;
  const cut = ["content", "text"].filter((key) => key in value);

  return { ...value, ...Object.fromEntries(cut.map((key) => [key, withoutReminders(value[key])])) };
}

/** The turns of a request without what the policy drops; a tool's result is output too. */
function strippedMessages(messages: readonly unknown[], dropped: DroppedCategories): unknown[] {
  let kept = messages.filter((message) => !hasDroppedRole(message, dropped));
  if (dropped.has("system")) kept = kept.map(withoutReminders);
  if (dropped.has("tools")) kept = kept.map(withoutToolCalls);
  if (dropped.has("tools") || dropped.has("output")) {
    const kinds = dropped.has("tools") ? TOOL_BLOCK : TOOL_RESULT_BLOCK;
    kept = kept.map((message) => withoutBlocks(message, kinds));
  }

  return kept.filter((message) => message !== undefined);
}

function hasDroppedRole(message: unknown, dropped: DroppedCategories): boolean {
  if (!isUnknownRecord(message)) return false;

  return (
    (message.role === "assistant" && dropped.has("output")) ||
    (message.role === "system" && dropped.has("system"))
  );
}

/**
 * A model request as an agent sent it. It repeats the conversation so far, so each category has
 * a part in it: the whole body is input, and the other three are turns or blocks inside it.
 */
export function dropFromRequestBody(text: string, dropped: DroppedCategories): RawBodyDrop {
  if (dropped.size === 0) return { kind: "kept" };
  if (dropped.has("input")) return { kind: "removed" };
  const parsed = parseBody(text);
  if (parsed.kind === "unreadable") return { kind: "removed" };
  const { body } = parsed;
  if (dropped.has("system")) delete body.system;
  if (Array.isArray(body.messages)) body.messages = strippedMessages(body.messages, dropped);

  return { kind: "replaced", json: JSON.stringify(body) };
}

/** One GenAI message sent as JSON text, without its tool calls; plain text holds none. */
export function dropToolCallsFromMessage(text: string): RawBodyDrop {
  if (!text.trimStart().startsWith("{")) return { kind: "kept" };
  const parsed = parseBody(text);
  if (parsed.kind === "unreadable") return { kind: "removed" };
  const { tool_calls: calls, ...body } = parsed.body;
  const { message } = body;
  const hasInner = isUnknownRecord(message) && message.tool_calls !== undefined;
  if (calls === undefined && !hasInner) return { kind: "kept" };
  if (hasInner) body.message = withoutToolCalls(message);

  return { kind: "replaced", json: JSON.stringify(body) };
}

/** A model answer as an agent received it: its text is output, its tool calls are tools. */
export function dropFromResponseBody(text: string, dropped: DroppedCategories): RawBodyDrop {
  if (!dropped.has("output") && !dropped.has("tools")) return { kind: "kept" };
  const parsed = parseBody(text);
  if (parsed.kind === "unreadable") return { kind: "removed" };
  const { body } = parsed;
  if (dropped.has("output")) {
    const metadata = RESPONSE_METADATA_KEYS.filter((key) => body[key] !== undefined);

    return {
      kind: "replaced",
      json: JSON.stringify(Object.fromEntries(metadata.map((key) => [key, body[key]]))),
    };
  }
  if (Array.isArray(body.content)) {
    body.content = body.content.filter((block) => !isBlockOf(block, TOOL_BLOCK));
  }

  return { kind: "replaced", json: JSON.stringify(body) };
}
