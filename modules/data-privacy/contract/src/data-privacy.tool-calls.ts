/**
 * Where a tool's arguments and results sit inside a conversation, by convention: the one table
 * the ingestion drop reads when tool calls are Dropped.
 * Spec: modules/data-privacy/specs/span-content-drop.feature
 */

type UnknownRecord = Record<string, unknown>;

/** The tool parts of each convention, by where they sit in a message or a model request. */
const TOOL_CALL_LOCATIONS = {
  /** A message with one of these roles is a tool's result, so it goes whole. */
  toolRoles: new Set(["tool", "function"]),
  /**
   * LangChain names a message's role in its `type`, read so only on an entry with these fields; a
   * tool or function `type` asks for the ids LangChain's own tool messages carry, not text.
   */
  langChainFields: ["content", "tool_call_id", "additional_kwargs", "kwargs"],
  langChainToolFields: ["tool_call_id", "additional_kwargs", "kwargs"],
  langChainRoles: new Map([
    ["human", "user"],
    ["ai", "assistant"],
    ["system", "system"],
    ["tool", "tool"],
    ["function", "function"],
  ]),
  /** Fields of a message that hold its tool calls: OpenAI, LangChain, the legacy one, Vercel v4. */
  messageFields: ["tool_calls", "function_call", "toolInvocations"],
  /** Of those, the ones that hold tool calls only as a list, so any other value is a project's. */
  listOnlyFields: ["toolInvocations"],
  /** Where LangChain and LlamaIndex keep the provider's raw tool calls of a message. */
  extraFields: "additional_kwargs",
  /** Fields of a message that hold its parts or blocks. */
  partLists: ["content", "parts"],
  /** Part types that are a tool call or its result: OpenTelemetry, Anthropic, Vercel, OpenAI. */
  partTypes: new Set([
    "tool_call",
    "tool_call_response",
    "tool_use",
    "tool_result",
    "server_tool_use",
    "mcp_tool_use",
    "mcp_tool_result",
    "function_call",
    "function_call_output",
    "dynamic-tool",
  ]),
  /**
   * Vercel's `tool-call`, `tool-result`, `tool-error` and UI `tool-<name>`, with a `toolCallId`,
   * and v4's `tool-invocation`, with its `toolInvocation`; hosted tool results, with `tool_use_id`.
   */
  partTypePrefix: { prefix: "tool-", ids: ["toolCallId", "toolInvocation"] },
  partTypeSuffix: { suffix: "_tool_result", id: "tool_use_id" },
  /** Keys of an untyped part that hold a call or a result: Bedrock, Gemini. */
  partKeys: ["toolUse", "toolResult", "functionCall", "functionResponse"],
  /** OpenAI Responses items, which carry no role, that are tool calls or results. */
  itemTypes: new Set([
    "function_call",
    "function_call_output",
    "custom_tool_call",
    "custom_tool_call_output",
    "mcp_call",
    "computer_call",
    "computer_call_output",
    "web_search_call",
    "file_search_call",
    "code_interpreter_call",
  ]),
  /** Where a model request holds its conversation: OpenAI, Anthropic, Bedrock, Gemini. */
  requestLists: ["messages", "contents", "input"],
  /** Where a model answer holds its message: OpenAI choices, Gemini candidates, Bedrock output. */
  answerMessages: [
    { list: "choices", field: "message" },
    { list: "candidates", field: "content" },
  ],
  /** The LangWatch wrapper type that declares its value a conversation. */
  declaredConversation: "chat_messages",
  /** The roles of a chat message, for a list no convention names, LangChain's own included. */
  chatRoles: new Set([
    "user",
    "assistant",
    "system",
    "developer",
    "model",
    "tool",
    "function",
    "human",
    "ai",
  ]),
  /** The fields of a chat message, one of which every entry of a chat list carries. */
  chatContentFields: [
    "content",
    "parts",
    "blocks",
    "tool_calls",
    "function_call",
    "refusal",
    "tool_call_id",
  ],
} as const;

const L = TOOL_CALL_LOCATIONS;

/** What is left of a value after its tool parts are removed, and how many went. */
type Stripped = { next: unknown; removed: number };

/**
 * How a value is read: a chat list only when declared or made of chat messages, a model's own
 * payload, one message of a message event, or the parts of a message event's text.
 */
export type ToolCallReading = "declared" | "payload" | "message" | "parts";

function isRecord(value: unknown): value is UnknownRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A message's role: its `role`, or the role LangChain spells as a message's `type`; "" if none. */
function roleOf(entry: UnknownRecord): string {
  if (typeof entry.role === "string") return entry.role;
  const role = (typeof entry.type === "string" && L.langChainRoles.get(entry.type)) || "";
  const fields = L.toolRoles.has(role) ? L.langChainToolFields : L.langChainFields;

  return fields.some((field) => Object.hasOwn(entry, field)) ? role : "";
}

/** Whether a role names a tool's turn: `tool` or `function`. */
export function isToolRole(role: unknown): boolean {
  return typeof role === "string" && L.toolRoles.has(role);
}

/** A typed part that is a tool's: a known type, or a prefixed or suffixed one with its id. */
function isToolPart(part: UnknownRecord, type: string): boolean {
  const { prefix, ids } = L.partTypePrefix;
  const { suffix, id: useId } = L.partTypeSuffix;

  return (
    L.partTypes.has(type) ||
    (type.startsWith(prefix) && ids.some((id) => Object.hasOwn(part, id))) ||
    (type.endsWith(suffix) && Object.hasOwn(part, useId))
  );
}

/** A message field that holds tool calls: a named one with a value, a list where only a list is. */
function isToolCallField(field: string, value: unknown): boolean {
  if (!L.messageFields.includes(field as never) || value == null) return false;

  return !L.listOnlyFields.includes(field as never) || Array.isArray(value);
}

/** One part of a message: gone when it is a tool's, or without its tool keys. */
function stripPart(part: unknown): Stripped {
  if (!isRecord(part)) return { next: part, removed: 0 };
  if (typeof part.type === "string") {
    return isToolPart(part, part.type)
      ? { next: undefined, removed: 1 }
      : { next: part, removed: 0 };
  }
  const kept = Object.entries(part).filter(([key]) => !L.partKeys.includes(key as never));
  const removed = Object.keys(part).length - kept.length;
  if (removed === 0) return { next: part, removed };

  return { next: kept.length === 0 ? undefined : Object.fromEntries(kept), removed };
}

function stripEach(items: readonly unknown[], strip: (item: unknown) => Stripped): Stripped {
  const results = items.map(strip);

  return {
    next: results.map((result) => result.next).filter((next) => next !== undefined),
    removed: results.reduce((total, result) => total + result.removed, 0),
  };
}

/** One field of a message: a list of parts loses its tool parts, extra fields their tool calls. */
function stripMessageField(field: string, value: unknown): Stripped {
  if (L.partLists.includes(field as never) && Array.isArray(value)) {
    return stripEach(value, stripPart);
  }

  return field === L.extraFields && isRecord(value)
    ? stripCallFields(value)
    : { next: value, removed: 0 };
}

/** A message without its tool calls and tool parts; its text and every other field stay. */
function stripMessageFields(message: UnknownRecord): Stripped {
  let removed = 0;
  const kept: [string, unknown][] = [];
  for (const [field, value] of Object.entries(message)) {
    if (isToolCallField(field, value)) {
      removed++;
      continue;
    }
    const parts = stripMessageField(field, value);
    removed += parts.removed;
    kept.push([field, parts.next]);
  }

  // Built from entries, so an own `__proto__` field stays a field.
  return removed === 0 ? { next: message, removed } : { next: Object.fromEntries(kept), removed };
}

/** A message inside a conversation: gone when its role says it is a tool's result. */
function stripToolPartsOfMessage(message: UnknownRecord): Stripped {
  return L.toolRoles.has(roleOf(message))
    ? { next: undefined, removed: 1 }
    : stripMessageFields(message);
}

/** A copy of an object with one field replaced, keeping every other own field, `__proto__` too. */
function withField(owner: UnknownRecord, field: string, value: unknown): UnknownRecord {
  return Object.fromEntries(
    Object.entries(owner).map(([key, held]) => [key, key === field ? value : held]),
  );
}

/** Whether an entry without a role still carries a message's fields, which a convention allows. */
function hasMessageFields(entry: UnknownRecord): boolean {
  return L.chatContentFields.some((field) => Object.hasOwn(entry, field));
}

/** A message's tool call fields only, as main removed them; its parts stay. */
function stripCallFields(entry: UnknownRecord): Stripped {
  const kept = Object.entries(entry).filter(([field, value]) => !isToolCallField(field, value));
  const removed = Object.keys(entry).length - kept.length;

  return removed === 0 ? { next: entry, removed } : { next: Object.fromEntries(kept), removed };
}

/**
 * One entry of a conversation a convention names: a message (its role may be left out), a
 * wrapped `{message}`, a Responses item, or any other value, which stays.
 */
function stripEntry(entry: unknown): Stripped {
  if (!isRecord(entry)) return { next: entry, removed: 0 };
  if (roleOf(entry) !== "") return stripToolPartsOfMessage(entry);
  if (typeof entry.type === "string" && L.itemTypes.has(entry.type)) {
    return { next: undefined, removed: 1 };
  }
  if (!isRecord(entry.message)) {
    return hasMessageFields(entry) ? stripToolPartsOfMessage(entry) : { next: entry, removed: 0 };
  }
  const inner = stripToolPartsOfMessage(entry.message);
  if (inner.next === undefined) return { next: undefined, removed: inner.removed };
  // Tool calls kept beside the wrapped message go too, as main removed them.
  const outer = stripCallFields(
    inner.removed === 0 ? entry : withField(entry, "message", inner.next),
  );

  return { next: outer.next, removed: inner.removed + outer.removed };
}

function stripConversation(list: readonly unknown[]): Stripped {
  return stripEach(list, stripEntry);
}

/** A field of an object, replaced by what stripping it left. */
function stripField(
  owner: UnknownRecord,
  field: string,
  strip: (value: unknown) => Stripped,
): Stripped {
  if (!Object.hasOwn(owner, field)) return { next: owner, removed: 0 };
  const result = strip(owner[field]);

  return result.removed === 0
    ? { next: owner, removed: 0 }
    : { next: withField(owner, field, result.next), removed: result.removed };
}

/** Applies each step to the object in turn, adding up what each removed. */
function stripInTurn(
  owner: UnknownRecord,
  steps: readonly ((value: UnknownRecord) => Stripped)[],
): Stripped {
  let next = owner;
  let removed = 0;
  for (const step of steps) {
    const result = step(next);
    removed += result.removed;
    if (!isRecord(result.next)) return { next: result.next, removed };
    next = result.next;
  }

  return { next, removed };
}

const asList = (strip: (list: readonly unknown[]) => Stripped) => (value: unknown) =>
  Array.isArray(value) ? strip(value) : { next: value, removed: 0 };

const asMessage = (value: unknown): Stripped =>
  isRecord(value) ? stripEntry(value) : { next: value, removed: 0 };

/** A Responses answer's item list, or a Bedrock answer's `{ message }`. */
function stripOutput(output: unknown): Stripped {
  if (Array.isArray(output)) return stripConversation(output);

  return isRecord(output) ? stripField(output, "message", asMessage) : { next: output, removed: 0 };
}

/**
 * A model's request or answer object, at the places its convention keeps the conversation. The
 * object itself always stays: a message at the root loses only its tool fields and parts.
 */
function stripModelObject(payload: UnknownRecord): Stripped {
  if (roleOf(payload) !== "") return stripMessageFields(payload);
  const answers = L.answerMessages.map(
    ({ list, field }) =>
      (owner: UnknownRecord) =>
        stripField(
          owner,
          list,
          asList((items) =>
            stripEach(items, (item) =>
              isRecord(item) ? stripField(item, field, asMessage) : { next: item, removed: 0 },
            ),
          ),
        ),
  );

  return stripInTurn(payload, [
    ...L.requestLists.map(
      (list) => (owner: UnknownRecord) => stripField(owner, list, asList(stripConversation)),
    ),
    ...answers,
    (owner) => stripField(owner, "output", stripOutput),
  ]);
}

/** A model's payload: a conversation, a request or answer object, or a `{ value }` wrapper. */
function stripPayload(value: unknown, depth = 0): Stripped {
  if (Array.isArray(value)) return stripConversation(value);
  if (!isRecord(value)) return { next: value, removed: 0 };
  const wraps = typeof value.type === "string" ? "value" in value : Array.isArray(value.value);
  const isWrapper = wraps && depth === 0;

  return isWrapper
    ? stripField(value, "value", (inner) => stripPayload(inner, depth + 1))
    : stripModelObject(value);
}

/** An entry with a chat role and a message's field. */
function isChatTurn(entry: unknown): boolean {
  return isRecord(entry) && L.chatRoles.has(roleOf(entry)) && hasMessageFields(entry);
}

/** An entry that carries a message's fields, its role given or left out. */
function isChatEntry(entry: unknown): boolean {
  return isRecord(entry) && (roleOf(entry) === "" ? hasMessageFields(entry) : isChatTurn(entry));
}

/**
 * A list that is a chat conversation: declared so, or made of chat entries of which at least one
 * names its role, so a project's own list without roles stays.
 */
function isChatList(list: unknown, declared: boolean): list is unknown[] {
  if (!Array.isArray(list) || list.length === 0) return false;

  return declared || (list.some(isChatTurn) && list.every(isChatEntry));
}

/**
 * A tool or function turn, removed from any list as on main: it carries a message's field, or a
 * chat turn stands beside it. A tool row in a list with no chat turn is a project's own row.
 */
function isToolTurn(entry: unknown, besideChatTurn: boolean): boolean {
  if (!isRecord(entry)) return false;
  const isToolRole = L.toolRoles.has(roleOf(entry));

  return isToolRole && (besideChatTurn || hasMessageFields(entry));
}

/** Whether an entry names what it is, by a `role` or a `type`; one that names neither is a row. */
function namesItself(entry: UnknownRecord): boolean {
  return typeof entry.role === "string" || typeof entry.type === "string";
}

/**
 * A list that is no chat list, read as main read it: its tool turns go, and so do the tool calls
 * of entries that name a role or a type. An entry that names neither is a project's own row.
 */
function stripToolTurns(list: readonly unknown[]): Stripped {
  const besideChatTurn = list.some(isChatTurn);

  return stripEach(list, (entry) => {
    if (isToolTurn(entry, besideChatTurn)) return { next: undefined, removed: 1 };

    return isRecord(entry) && namesItself(entry)
      ? stripCallFields(entry)
      : { next: entry, removed: 0 };
  });
}

/**
 * A list under an input or output no convention names, bare or in a `{ value }` wrapper: a chat
 * list loses every tool part, any other list only its tool turns.
 */
function stripList(list: unknown, declared: boolean): Stripped {
  if (!Array.isArray(list)) return { next: list, removed: 0 };

  return isChatList(list, declared) ? stripConversation(list) : stripToolTurns(list);
}

function stripDeclared(value: unknown): Stripped {
  if (!isRecord(value)) return stripList(value, false);
  const declared = value.type === L.declaredConversation;

  return stripField(value, "value", (inner) => stripList(inner, declared));
}

/** A message event's text: only a list of parts loses its tool parts; any other JSON is text. */
function stripEventParts(value: unknown): Stripped {
  return Array.isArray(value) ? stripEach(value, stripPart) : { next: value, removed: 0 };
}

/** Whether an object fits a message: a chat role, or tool calls that are objects. */
function fitsMessage(value: UnknownRecord): boolean {
  const calls = value.tool_calls;
  const hasToolCalls = Array.isArray(calls) && calls.length > 0 && calls.every(isRecord);

  return L.chatRoles.has(roleOf(value)) || hasToolCalls;
}

/** One message of a message event, which stays: its tool fields and parts go when it fits one. */
function stripEventMessage(value: unknown): Stripped {
  if (Array.isArray(value)) return stripEventParts(value);

  return isRecord(value) && fitsMessage(value)
    ? stripMessageFields(value)
    : { next: value, removed: 0 };
}

const READINGS: Readonly<Record<ToolCallReading, (value: unknown) => Stripped>> = {
  declared: stripDeclared,
  payload: (value) => stripPayload(value),
  message: stripEventMessage,
  parts: stripEventParts,
};

/**
 * Removes the tool calls and results of a parsed value at its convention's places (see
 * `ToolCallReading`). The root value always stays and text stays; `removed` is 0 when nothing went.
 */
export function stripToolCallsFromConversation({
  value,
  reading,
}: {
  value: unknown;
  reading: ToolCallReading;
}): { next: unknown; removed: number } {
  return READINGS[reading](value);
}

/** The same removal over JSON text; a value that is not JSON, or loses nothing, is `unchanged`. */
export function stripToolCallsFromConversationJson({
  json,
  reading,
}: {
  json: string;
  reading: ToolCallReading;
}): { kind: "stripped"; json: string; removed: number } | { kind: "unchanged" } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return { kind: "unchanged" };
  }
  const { next, removed } = stripToolCallsFromConversation({ value: parsed, reading });

  return removed === 0
    ? { kind: "unchanged" }
    : { kind: "stripped", json: JSON.stringify(next ?? null), removed };
}
