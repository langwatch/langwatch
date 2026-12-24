function isChatMessage(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Tool parts and blocks: OTel GenAI and Pydantic AI, Vercel AI SDK, then Anthropic. */
const TOOL_PART_TYPES: ReadonlySet<unknown> = new Set([
  "tool_call",
  "tool_call_response",
  "tool-call",
  "tool-result",
  "tool-error",
  "tool_use",
  "tool_result",
]);

/** The message fields that hold parts or blocks. */
const PART_LIST_FIELDS = ["parts", "content"] as const;

/** The object fields that wrap a conversation: the LangWatch wrapper and `ai.prompt`. */
const WRAPPER_FIELDS = ["value", "messages"] as const;

function isToolPart(value: unknown): boolean {
  return isChatMessage(value) && TOOL_PART_TYPES.has(value.type);
}

/** `kept` is empty when the turn held nothing but tool parts. */
function stripToolParts(message: unknown): { kept: unknown[]; removed: number } {
  if (!isChatMessage(message)) return { kept: [message], removed: 0 };
  const next = { ...message };
  let removed = 0;
  let emptied = false;
  for (const field of PART_LIST_FIELDS) {
    const parts = message[field];
    if (!Array.isArray(parts)) continue;

    const rest = parts.filter((part) => !isToolPart(part));
    if (rest.length === parts.length) continue;

    removed += parts.length - rest.length;
    emptied = rest.length === 0;
    next[field] = rest;
  }

  if (removed === 0) return { kept: [message], removed };

  return { kept: emptied ? [] : [next], removed };
}

function stripToolCallsKey(message: unknown): { kept: unknown[]; removed: number } {
  if (!isChatMessage(message) || message.tool_calls == null) {
    return { kept: [message], removed: 0 };
  }

  const { tool_calls: _dropped, ...rest } = message;

  return { kept: [rest], removed: 1 };
}

function stripMessages({
  messages,
  roles,
  stripToolCalls,
}: {
  messages: unknown[];
  roles: ReadonlySet<string>;
  stripToolCalls: boolean;
}): { next: unknown[]; removed: number } {
  let removed = 0;
  const next: unknown[] = [];
  for (const message of messages) {
    const role = isChatMessage(message) ? message.role : undefined;
    if (typeof role === "string" && roles.has(role)) {
      removed++;
      continue;
    }

    if (!stripToolCalls) {
      next.push(message);
      continue;
    }

    const calls = stripToolCallsKey(message);
    const parts = stripToolParts(calls.kept[0]);
    removed += calls.removed + parts.removed;
    next.push(...parts.kept);
  }
  return { next, removed };
}

type Conversation =
  | { kind: "conversation"; messages: unknown[]; rewrap: (next: unknown[]) => unknown }
  | { kind: "other" };

function readConversation(parsed: unknown): Conversation {
  if (Array.isArray(parsed)) {
    return { kind: "conversation", messages: parsed, rewrap: (next) => next };
  }

  if (!isChatMessage(parsed)) return { kind: "other" };

  for (const field of WRAPPER_FIELDS) {
    const messages = parsed[field];
    if (Array.isArray(messages)) {
      const rewrap = (next: unknown[]) => ({ ...parsed, [field]: next });

      return { kind: "conversation", messages, rewrap };
    }
  }

  return { kind: "other" };
}

/**
 * Remove message roles (and optionally tool calls and results) from JSON chat
 * conversations. `unchanged` when it is not a conversation or nothing was removed.
 * Pure contract function used by ingestion and read paths.
 */
export type ChatArrayRoleStrip =
  | { kind: "stripped"; json: string; removed: number }
  | { kind: "unchanged" };

export function stripRolesFromChatArrayJson(
  json: string,
  roles: ReadonlySet<string>,
  stripToolCalls: boolean,
): ChatArrayRoleStrip {
  if (roles.size === 0 && !stripToolCalls) {
    return { kind: "unchanged" };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { kind: "unchanged" };
  }

  const conversation = readConversation(parsed);
  if (conversation.kind === "other") {
    return { kind: "unchanged" };
  }

  const { messages, rewrap } = conversation;
  const { next, removed } = stripMessages({ messages, roles, stripToolCalls });
  if (removed === 0) {
    return { kind: "unchanged" };
  }

  return { kind: "stripped", json: JSON.stringify(rewrap(next)), removed };
}
