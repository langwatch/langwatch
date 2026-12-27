import type { ContentCategory } from "@langwatch/data-privacy-contract";

import { isUnknownRecord } from "./otlp-content-strip.rules.ts";

type DroppedCategories = ReadonlySet<ContentCategory>;

/** The raw body as it may be stored; `removed` when nothing of it may, or it cannot be read. */
type RawBodyDrop = { kind: "kept" } | { kind: "replaced"; json: string } | { kind: "removed" };

/** What a model answered besides its text: the cost canonicaliser reads the cache split here. */
const RESPONSE_METADATA_KEYS = ["id", "type", "role", "model", "stop_reason", "usage"] as const;

/** `tool_use`, `tool_result` and the server-side spellings such as `web_search_tool_result`. */
const TOOL_BLOCK = /(?:^|_)tool_(?:use|result)$/;

type ParsedBody = { kind: "read"; body: Record<string, unknown> } | { kind: "unreadable" };

function parseBody(text: string): ParsedBody {
  try {
    const parsed: unknown = JSON.parse(text);

    return isUnknownRecord(parsed) ? { kind: "read", body: parsed } : { kind: "unreadable" };
  } catch {
    return { kind: "unreadable" };
  }
}

function isToolBlock(block: unknown): boolean {
  return isUnknownRecord(block) && typeof block.type === "string" && TOOL_BLOCK.test(block.type);
}

/** One message without its tool blocks, or undefined when it held nothing else. */
function withoutToolBlocks(message: unknown): unknown {
  if (!isUnknownRecord(message)) return message;
  const { tool_calls: _calls, ...rest } = message;
  if (rest.role === "tool" || rest.role === "function") return undefined;
  if (!Array.isArray(rest.content)) return rest;
  const content = rest.content.filter((block) => !isToolBlock(block));

  return content.length === 0 ? undefined : { ...rest, content };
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
  if (Array.isArray(body.messages)) {
    const messages = body.messages.filter((message) => !hasDroppedRole(message, dropped));
    body.messages = dropped.has("tools")
      ? messages.map(withoutToolBlocks).filter((message) => message !== undefined)
      : messages;
  }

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
    body.content = body.content.filter((block) => !isToolBlock(block));
  }

  return { kind: "replaced", json: JSON.stringify(body) };
}
