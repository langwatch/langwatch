/**
 * Removes tool calls and results from the JSON chat messages of a span. Only the
 * ingestion drop of the tools category calls it; every other rule uses the role strip.
 * Spec: modules/data-privacy/specs/span-content-drop.feature
 */
import type { ChatArrayRoleStrip } from "@langwatch/data-privacy-contract";

import { TOOL_ROLES } from "./tool-span-content.rules.ts";

/** What is left of one list entry or block: nothing, or its stripped form. */
type Stripped = { kept: unknown[]; removed: number };

type StrippedRecord = { next: Record<string, unknown>; removed: number };

/** The `type` of the tool parts and blocks inside a message. */
const TOOL_PART_TYPES: ReadonlySet<unknown> = new Set([
  "tool_call",
  "tool_call_response",
  "tool-call",
  "tool-result",
  "tool-error",
  "tool_use",
  "tool_result",
  "function_call",
  "function_call_output",
]);

/** The fields that tie a tool block or a tool message to its call. */
const CALL_ID_FIELDS = [
  "call_id",
  "tool_call_id",
  "tool_use_id",
  "toolCallId",
  "toolUseId",
] as const;

/** The fields that hold a call's arguments or result; beside an `id` they mark a tool block. */
const TOOL_PAYLOAD_FIELDS = ["input", "arguments", "result", "response", "output"] as const;

/** Bedrock blocks carry no `type`: the key names the block, and these fields identify it. */
const BEDROCK_TOOL_KEYS: ReadonlySet<string> = new Set(["toolUse", "toolResult"]);
const BEDROCK_TOOL_FIELDS = ["toolUseId", "input", "content"] as const;

/** The message fields that hold parts or blocks. */
const PART_LIST_FIELDS: ReadonlySet<string> = new Set(["parts", "content"]);

/** The camelCase lists of the Vercel AI SDK and other JavaScript SDKs. */
const CAMEL_CASE_TOOL_LISTS: ReadonlySet<string> = new Set(["toolCalls", "toolResults"]);

/** Beside a `toolName`, one of these marks an entry of those lists as a call or a result. */
const NAMED_TOOL_FIELDS = ["args", "input", "result", "output"] as const;

/** The object fields that wrap a conversation: the LangWatch wrapper and `ai.prompt`. */
const CONVERSATION_FIELDS = ["value", "messages"] as const;

/** Fields that describe a turn; a turn left with only these holds no content. */
const TURN_METADATA_FIELDS: ReadonlySet<string> = new Set([
  "role",
  "id",
  "name",
  "type",
  "status",
  "finish_reason",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFilled(value: unknown): boolean {
  if (value == null || value === "") return false;

  return typeof value !== "object" || Object.keys(value).length > 0;
}

function isToolTurn(message: Record<string, unknown>): boolean {
  return typeof message.role === "string" && TOOL_ROLES.has(message.role);
}

function carriesCallId(value: Record<string, unknown>): boolean {
  return CALL_ID_FIELDS.some((field) => isFilled(value[field]));
}

/** Whether a typed block outside a message is a tool's, not a row that shares its `type`. */
function isIdentifiedToolBlock(block: Record<string, unknown>): boolean {
  if (carriesCallId(block)) return true;
  if (typeof block.name === "string" && "arguments" in block) return true;

  return isFilled(block.id) && TOOL_PAYLOAD_FIELDS.some((field) => field in block);
}

/** The parsed value, or `undefined` when the text is not JSON. */
function parseJson(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

/** A call that nests a `function` or `custom` tool, or a flattened one with its arguments. */
function isNamedCall(entry: unknown): boolean {
  if (!isRecord(entry)) return false;
  if (isRecord(entry.function)) return true;
  if (isRecord(entry.custom) && "name" in entry.custom && "input" in entry.custom) return true;
  if ("name" in entry && ("input" in entry || "parameters" in entry)) return true;
  const hasArguments = "args" in entry || "arguments" in entry;

  return hasArguments && ("id" in entry || "name" in entry || "function" in entry);
}

/** An entry of a camelCase list: the Vercel AI SDK's fields, or a call as in `tool_calls`. */
function isCamelCaseCall(entry: unknown): boolean {
  if (!isRecord(entry)) return false;

  if ("toolCallId" in entry || isNamedCall(entry)) return true;

  return "toolName" in entry && NAMED_TOOL_FIELDS.some((field) => field in entry);
}

/** Whether a message field holds tool calls or results; without a role its shape decides. */
function isToolField({
  field,
  value,
  hasRole,
}: {
  field: string;
  value: unknown;
  hasRole: boolean;
}): boolean {
  if (field === "tool_calls") {
    if (hasRole) return isFilled(value);
    const listed = typeof value === "string" ? parseJson(value) : value;

    return Array.isArray(listed) && listed.some(isNamedCall);
  }

  const entries: unknown[] = Array.isArray(value) ? value : [];
  if (CAMEL_CASE_TOOL_LISTS.has(field)) return entries.some(isCamelCaseCall);
  if (field !== "function_call" || !isRecord(value)) return false;

  return "name" in value || "arguments" in value;
}

/** Whether a nested object is a chat message, rather than JSON that shares a key name. */
function isChatMessage(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const hasRole = typeof value.role === "string";
  if (hasRole && ("content" in value || "parts" in value)) return true;

  return Object.entries(value).some(([field, held]) =>
    isToolField({ field, value: held, hasRole }),
  );
}

function isBedrockToolEntry({
  key,
  value,
  inMessage,
}: {
  key: string;
  value: unknown;
  inMessage: boolean;
}): boolean {
  if (!BEDROCK_TOOL_KEYS.has(key) || !isRecord(value)) return false;

  return inMessage ? BEDROCK_TOOL_FIELDS.some((field) => field in value) : carriesCallId(value);
}

/**
 * Removes a tool block; a Bedrock block that also carries something else keeps the rest.
 * Outside a message with a role, a block needs a tool's own fields, or it may be a customer's row.
 */
function stripBlock({ block, inMessage }: { block: unknown; inMessage: boolean }): Stripped {
  if (!isRecord(block)) return { kept: [block], removed: 0 };
  if (typeof block.type === "string") {
    const isTool = TOOL_PART_TYPES.has(block.type) && (inMessage || isIdentifiedToolBlock(block));

    return isTool ? { kept: [], removed: 1 } : { kept: [block], removed: 0 };
  }

  const entries = Object.entries(block);
  const rest = entries.filter(([key, value]) => !isBedrockToolEntry({ key, value, inMessage }));
  if (rest.length === entries.length) return { kept: [block], removed: 0 };

  return { kept: rest.length === 0 ? [] : [Object.fromEntries(rest)], removed: 1 };
}

function stripEach(items: unknown[], strip: (item: unknown) => Stripped): Stripped {
  const results = items.map(strip);

  return {
    kept: results.flatMap((result) => result.kept),
    removed: results.reduce((total, result) => total + result.removed, 0),
  };
}

/** Removes the tool fields of one message, and the tool blocks among its parts. */
function stripMessageTools(message: Record<string, unknown>): StrippedRecord {
  const hasRole = typeof message.role === "string";
  let removed = 0;
  const entries: [string, unknown][] = [];
  for (const [field, value] of Object.entries(message)) {
    if (isToolField({ field, value, hasRole })) {
      removed++;
      continue;
    }

    if (!PART_LIST_FIELDS.has(field) || !Array.isArray(value)) {
      entries.push([field, value]);
      continue;
    }

    const parts = stripEach(value, (block) => stripBlock({ block, inMessage: hasRole }));
    removed += parts.removed;
    entries.push([field, parts.kept]);
  }

  return removed === 0
    ? { next: message, removed }
    : { next: Object.fromEntries(entries), removed };
}

/** An unknown field counts as content, so a turn is only deleted when nothing is lost. */
function hasContent(message: Record<string, unknown>): boolean {
  return Object.entries(message).some(
    ([field, value]) => !TURN_METADATA_FIELDS.has(field) && isFilled(value),
  );
}

/** One `{ message: {...} }` entry; the wrapper's own fields outlive a removed message. */
function stripWrappedMessage(
  entry: Record<string, unknown>,
  strip: (message: unknown) => Stripped,
): Stripped {
  const inner = strip(entry.message);
  if (inner.removed === 0) return { kept: [entry], removed: 0 };
  if (inner.kept.length > 0) {
    return { kept: [{ ...entry, message: inner.kept[0] }], removed: inner.removed };
  }

  const { message: _removed, ...rest } = entry;

  return { kept: Object.keys(rest).length === 0 ? [] : [rest], removed: inner.removed };
}

/** One entry of a conversation: a message, a wrapped message, or a bare block. */
function stripTurn(entry: unknown): Stripped {
  if (!isRecord(entry)) return { kept: [entry], removed: 0 };
  if (isToolTurn(entry)) return { kept: [], removed: 1 };

  const hasRole = typeof entry.role === "string";
  if (!hasRole && isChatMessage(entry.message)) {
    const unwrapped = stripWrappedMessage(entry, stripTurn);
    const [rest] = unwrapped.kept;
    if (!isRecord(rest)) return unwrapped;

    const own = stripMessageTools(rest);
    const isEmptied = Object.keys(own.next).length === 0;

    return { kept: isEmptied ? [] : [own.next], removed: unwrapped.removed + own.removed };
  }

  const block = hasRole
    ? { kept: [entry], removed: 0 }
    : stripBlock({ block: entry, inMessage: false });
  if (block.removed > 0) return block;

  const { next, removed } = stripMessageTools(entry);
  // Without a role this may be a customer's own row, so what is left of it stays.
  const isEmptiedTurn = hasRole && removed > 0 && !hasContent(next);

  return { kept: isEmptiedTurn ? [] : [next], removed };
}

/** A message outside a list: a `role` of "tool" alone may be a customer's own field. */
function stripLoneMessage(message: unknown): Stripped {
  if (!isRecord(message)) return { kept: [message], removed: 0 };
  if (!isToolTurn(message) || carriesCallId(message)) return stripTurn(message);

  const { next, removed } = stripMessageTools(message);

  return { kept: [next], removed };
}

/** A choice is only a chat turn when it wraps a message; `choices` is also an everyday key. */
function stripChoice(choice: unknown): Stripped {
  return isRecord(choice) && isChatMessage(choice.message)
    ? stripWrappedMessage(choice, stripTurn)
    : { kept: [choice], removed: 0 };
}

/** One object around a conversation, or a lone message. A lone tool message leaves `[]`. */
function stripObjectLevel(parsed: Record<string, unknown>): { next: unknown; removed: number } {
  if (isToolTurn(parsed) && carriesCallId(parsed)) return { next: [], removed: 1 };

  let next = parsed;
  let removed = 0;
  const walk = (field: string, strip: (item: unknown) => Stripped): void => {
    const items = parsed[field];
    if (!Array.isArray(items)) return;

    const result = stripEach(items, strip);
    next = { ...next, [field]: result.kept };
    removed += result.removed;
  };

  for (const field of CONVERSATION_FIELDS) walk(field, stripTurn);
  walk("choices", stripChoice);

  if (isChatMessage(next.message)) {
    const unwrapped = stripWrappedMessage(next, stripLoneMessage);
    removed += unwrapped.removed;
    const [rest] = unwrapped.kept;
    if (!isRecord(rest)) return { next: [], removed };
    next = rest;
  }

  const own = stripMessageTools(next);

  return { next: own.next, removed: removed + own.removed };
}

/** An object, and the object its `value` wraps: the SDK's JSON wrapper, one level deep. */
function stripObject(parsed: Record<string, unknown>): { next: unknown; removed: number } {
  const outer = stripObjectLevel(parsed);
  if (!isRecord(outer.next) || !isRecord(outer.next.value)) return outer;

  const inner = stripObjectLevel(outer.next.value);

  return {
    next: { ...outer.next, value: inner.next },
    removed: outer.removed + inner.removed,
  };
}

function stripConversation(parsed: unknown): { next: unknown; removed: number } {
  if (Array.isArray(parsed)) {
    const { kept, removed } = stripEach(parsed, stripTurn);

    return { next: kept, removed };
  }

  return isRecord(parsed) ? stripObject(parsed) : { next: parsed, removed: 0 };
}

/**
 * Removes tool turns, tool calls and tool blocks from a JSON conversation or message.
 * `unchanged` when the value is not JSON, or holds nothing recognised as a tool's.
 */
export function stripToolsFromChatJson(json: string): ChatArrayRoleStrip {
  const { next, removed } = stripConversation(parseJson(json));
  if (removed === 0) return { kind: "unchanged" };

  return { kind: "stripped", json: JSON.stringify(next), removed };
}
