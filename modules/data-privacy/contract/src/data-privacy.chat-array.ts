/** Which turns to remove, and whether tool calls and results go with them. */
type StripRule = Readonly<{ roles: ReadonlySet<string>; stripToolCalls: boolean }>;

/** What is left of one list entry or block: nothing, or its stripped form. */
type Stripped = { kept: unknown[]; removed: number };

type StrippedRecord = { next: Record<string, unknown>; removed: number };

/** Tool parts and blocks: OTel GenAI and Pydantic AI, Vercel AI SDK, Anthropic, OpenAI Responses. */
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

/** Bedrock blocks carry no `type`: the key names the block, and these fields identify it. */
const BEDROCK_TOOL_KEYS: ReadonlySet<string> = new Set(["toolUse", "toolResult"]);
const BEDROCK_TOOL_FIELDS = ["toolUseId", "input", "content"] as const;

/** The message fields that hold parts or blocks. */
const PART_LIST_FIELDS: ReadonlySet<string> = new Set(["parts", "content"]);

/** The camelCase lists of the Vercel AI SDK and other JavaScript SDKs. */
const CAMEL_CASE_TOOL_LISTS: ReadonlySet<string> = new Set(["toolCalls", "toolResults"]);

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

/** An OpenAI call nests a `function`; a LangChain or flattened one names its arguments. */
function isNamedCall(entry: unknown): boolean {
  if (!isRecord(entry)) return false;
  if (isRecord(entry.function)) return true;
  const hasArguments = "args" in entry || "arguments" in entry;

  return hasArguments && ("id" in entry || "name" in entry || "function" in entry);
}

/** An entry of a camelCase list: the Vercel AI SDK's fields, or a call as in `tool_calls`. */
function isCamelCaseCall(entry: unknown): boolean {
  if (!isRecord(entry)) return false;

  return "toolCallId" in entry || "toolName" in entry || isNamedCall(entry);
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
  const entries: unknown[] = Array.isArray(value) ? value : [];
  if (field === "tool_calls") return hasRole ? isFilled(value) : entries.some(isNamedCall);
  if (CAMEL_CASE_TOOL_LISTS.has(field)) return entries.some(isCamelCaseCall);
  if (field !== "function_call" || !isRecord(value)) return false;

  return "name" in value || "arguments" in value;
}

/** Whether a nested or lone object is a chat message, rather than JSON that shares a key name. */
function isChatMessage(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const hasRole = typeof value.role === "string";
  if (hasRole && ("content" in value || "parts" in value)) return true;

  return Object.entries(value).some(([field, held]) =>
    isToolField({ field, value: held, hasRole }),
  );
}

function isBedrockToolEntry([key, value]: [string, unknown]): boolean {
  if (!BEDROCK_TOOL_KEYS.has(key) || !isRecord(value)) return false;

  return BEDROCK_TOOL_FIELDS.some((field) => field in value);
}

/** Removes a tool block; a Bedrock block that also carries something else keeps the rest. */
function stripBlock(block: unknown): Stripped {
  if (!isRecord(block)) return { kept: [block], removed: 0 };
  if (TOOL_PART_TYPES.has(block.type)) return { kept: [], removed: 1 };
  if (typeof block.type === "string") return { kept: [block], removed: 0 };

  const entries = Object.entries(block);
  const rest = entries.filter((entry) => !isBedrockToolEntry(entry));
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

    const parts = stripEach(value, stripBlock);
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
function stripWrappedMessage(entry: Record<string, unknown>, rule: StripRule): Stripped {
  const inner = stripTurn(entry.message, rule);
  if (inner.removed === 0) return { kept: [entry], removed: 0 };
  if (inner.kept.length > 0) {
    return { kept: [{ ...entry, message: inner.kept[0] }], removed: inner.removed };
  }

  const { message: _removed, ...rest } = entry;

  return { kept: Object.keys(rest).length === 0 ? [] : [rest], removed: inner.removed };
}

/** One entry of a conversation: a message, a wrapped message, or a bare block. */
function stripTurn(entry: unknown, rule: StripRule): Stripped {
  if (!isRecord(entry)) return { kept: [entry], removed: 0 };

  const hasRole = typeof entry.role === "string";
  if (hasDroppedRole(entry, rule)) return { kept: [], removed: 1 };
  if (!hasRole && isChatMessage(entry.message)) return stripWrappedMessage(entry, rule);
  if (!rule.stripToolCalls) return { kept: [entry], removed: 0 };

  const block = hasRole ? { kept: [entry], removed: 0 } : stripBlock(entry);
  if (block.removed > 0) return block;

  const { next, removed } = stripMessageTools(entry);
  // Without a role this may be a customer's own row, so what is left of it stays.
  const isEmptiedTurn = hasRole && removed > 0 && !hasContent(next);

  return { kept: isEmptiedTurn ? [] : [next], removed };
}

function hasDroppedRole(message: Record<string, unknown>, { roles }: StripRule): boolean {
  return typeof message.role === "string" && roles.has(message.role);
}

/** A choice is only a chat turn when it wraps a message; `choices` is also an everyday key. */
function stripChoice(choice: unknown, rule: StripRule): Stripped {
  return isRecord(choice) && isChatMessage(choice.message)
    ? stripWrappedMessage(choice, rule)
    : { kept: [choice], removed: 0 };
}

/** One object around a conversation, or a lone message. A lone dropped turn leaves `[]`. */
function stripObjectLevel(
  parsed: Record<string, unknown>,
  rule: StripRule,
): { next: unknown; removed: number } {
  let next = parsed;
  let removed = 0;
  const walk = (field: string, strip: (item: unknown, rule: StripRule) => Stripped): boolean => {
    const items = parsed[field];
    if (!Array.isArray(items)) return false;

    const result = stripEach(items, (item) => strip(item, rule));
    next = { ...next, [field]: result.kept };
    removed += result.removed;

    return true;
  };

  const wrapped = CONVERSATION_FIELDS.map((field) => walk(field, stripTurn));
  const isWrapper = [...wrapped, walk("choices", stripChoice)].includes(true);
  const isDroppedTurn = !isWrapper && isChatMessage(parsed) && hasDroppedRole(parsed, rule);
  if (isDroppedTurn) return { next: [], removed: 1 };

  if (isChatMessage(next.message)) {
    const unwrapped = stripWrappedMessage(next, rule);
    removed += unwrapped.removed;
    const [rest] = unwrapped.kept;
    if (!isRecord(rest)) return { next: [], removed };
    next = rest;
  }

  if (!rule.stripToolCalls) return { next, removed };

  const own = stripMessageTools(next);

  return { next: own.next, removed: removed + own.removed };
}

/** An object, and the object its `value` wraps: the SDK's JSON wrapper, one level deep. */
function stripObject(
  parsed: Record<string, unknown>,
  rule: StripRule,
): { next: unknown; removed: number } {
  const outer = stripObjectLevel(parsed, rule);
  if (!isRecord(outer.next) || !isRecord(outer.next.value)) return outer;

  const inner = stripObjectLevel(outer.next.value, rule);

  return {
    next: { ...outer.next, value: inner.next },
    removed: outer.removed + inner.removed,
  };
}

function stripConversation(parsed: unknown, rule: StripRule): { next: unknown; removed: number } {
  if (Array.isArray(parsed)) {
    const { kept, removed } = stripEach(parsed, (entry) => stripTurn(entry, rule));

    return { next: kept, removed };
  }

  return isRecord(parsed) ? stripObject(parsed, rule) : { next: parsed, removed: 0 };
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

  const { next, removed } = stripConversation(parsed, { roles, stripToolCalls });
  if (removed === 0) {
    return { kind: "unchanged" };
  }

  return { kind: "stripped", json: JSON.stringify(next), removed };
}
