import { parsePythonInsideJson } from "@langwatch/trace-contract";

/** Keys naming a tool turn rather than carrying its arguments or result; kept when primitive. */
const TOOL_IDENTITY_KEYS: ReadonlySet<string> = new Set([
  "type",
  "role",
  "id",
  "index",
  "name",
  "call_id",
  "tool_call_id",
  "tool_use_id",
  "toolCallId",
  "toolUseId",
  "toolName",
]);

/** Keys whose presence makes a record a tool turn: it answers or names one call. */
const TOOL_TURN_LINK_KEYS: readonly string[] = [
  "tool_call_id",
  "tool_use_id",
  "toolCallId",
  "toolUseId",
];

/**
 * Message keys holding tool calls or results in any provider's shape (`tool_calls`, `toolUse`,
 * `function_call_arguments_json`, `functionResponse`, ...).
 */
const TOOL_TURN_KEY =
  /^(invalid_)?(tool|function)_?(calls?|results?|responses?|invocations?|uses?)(_\w+)?$/i;

/** A content part `type` naming a tool call or result: `tool_use`, `mcp_call`, `input_json`. */
const TOOL_PART_TYPE = /(^|[_-])(tools?|function|mcp)([_-]|$)|_call(_output)?$|input_json/i;
const CAMEL_TOOL_PART_TYPE = /^(tool|function)(Call|Result|Use|Response)/;

/**
 * Text that can only be a printed tool turn (a role, an id or a call list in key form): hidden
 * wherever it appears, prose included, so a prefixed dump or a LangChain repr cannot slip by.
 */
const STRONG_TOOL_TURN_MARKER = new RegExp(
  [
    String.raw`['"]role['"]\s*:\s*['"]([\w-]*tool[\w-]*|function|ipython|observation)['"]`,
    String.raw`['"]tool_call_id['"]\s*:|\btool_call_id\s*=`,
    String.raw`['"]tool_calls['"]\s*:|\btool_calls\s*=\s*\[`,
    String.raw`['"]function(Call|Response)['"]\s*:`,
  ].join("|"),
  "i",
);

/**
 * Spellings prose may quote ("tool_use", "call_id"): they mark a tool turn only in a string that
 * looks serialised ({@link mayBeSerialised}) but cannot be parsed.
 */
const TOOL_TURN_MARKER = new RegExp(
  [
    STRONG_TOOL_TURN_MARKER.source,
    String.raw`['"](tool_?calls?|tool_?results?|tool_?uses?|tool-call|tool-result|tool_?invocations?)['"]\s*:`,
    String.raw`['"](function_?calls?|function_?responses?|tool_use_id|toolCallId|call_id)['"]\s*:`,
    String.raw`['"](tool_use|server_tool_use|tool_result|tool-call|tool-result|function_call|function_call_output|mcp_call|input_json_delta)['"]`,
    String.raw`\b(ToolMessage|ToolMessageChunk|FunctionMessage)\(`,
  ].join("|"),
  "i",
);

/** A structure printed inside text (`Request: [{"type": ...}]`): the weak markers apply to it. */
const EMBEDDED_STRUCTURE = /\{["']|\[\{/;

/** Beyond this nesting a value is hidden whole: fail-closed, and no stack overflow. */
const MAX_DEPTH = 64;

type JsonRecord = Record<string, unknown>;

/** A plain object; class instances (Date, Map, ...) stay leaves. */
function isRecord(value: unknown): value is JsonRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
}

/** A key whose record wraps a tool call (`function: { name, arguments }`), not its arguments. */
function isToolWrapperKey(key: string): boolean {
  return key === "function" || TOOL_TURN_KEY.test(key);
}

function isPrimitive(value: unknown): boolean {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

function isToolPartType(type: unknown): boolean {
  return typeof type === "string" && (TOOL_PART_TYPE.test(type) || CAMEL_TOOL_PART_TYPE.test(type));
}

function isToolResultRole(role: unknown): boolean {
  if (typeof role !== "string") return false;
  const lower = role.toLowerCase();

  return lower.includes("tool") || ["function", "ipython", "observation"].includes(lower);
}

/** A record that is itself a tool turn: a tool-role message, a tool part, or a call's answer. */
function isToolTurnRecord(record: JsonRecord): boolean {
  return (
    isToolResultRole(record.role) ||
    isToolPartType(record.type) ||
    TOOL_TURN_LINK_KEYS.some((key) => key in record)
  );
}

/**
 * A tool turn with everything but its identity keys replaced: fail-closed, so a field of a shape
 * not listed here (arguments, input, result, content, args, response, ...) is hidden too.
 */
function keepIdentityOnly(value: unknown, placeholder: string, depth = 0): unknown {
  if (value == null) return value;
  if (depth > MAX_DEPTH) return placeholder;
  if (Array.isArray(value)) {
    return value.map((item) => keepIdentityOnly(item, placeholder, depth + 1));
  }
  if (!isRecord(value)) return placeholder;

  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      if (item == null) return [key, item];
      if (TOOL_IDENTITY_KEYS.has(key) && isPrimitive(item)) return [key, item];
      if (isRecord(item) && isToolWrapperKey(key)) {
        return [key, keepIdentityOnly(item, placeholder, depth + 1)];
      }

      return [key, placeholder];
    }),
  );
}

/** A record that is itself a tool turn (a `gen_ai.tool.*` event), all but its identity hidden. */
export function hideToolTurnWhole(record: JsonRecord, placeholder: string): JsonRecord {
  return keepIdentityOnly(record, placeholder) as JsonRecord;
}

/** Prefixes of flattened tool turns (`a.0.type = "tool_call"`, `a.1.role = "tool"`) in a record. */
function flatToolTurnPrefixes(record: JsonRecord): string[] {
  return Object.entries(record).flatMap(([key, item]) => {
    const dot = key.lastIndexOf(".");
    if (dot < 0) return [];
    const last = key.slice(dot + 1);
    const isToolTurn =
      (last === "type" && isToolPartType(item)) ||
      (last === "role" && isToolResultRole(item)) ||
      TOOL_TURN_LINK_KEYS.includes(last);

    return isToolTurn ? [key.slice(0, dot)] : [];
  });
}

/**
 * Whether a flattened key (`llm.output_messages.0.message.tool_calls.0.function.arguments`)
 * carries a tool turn's arguments or result: under a flattened tool turn or a tool-call segment.
 */
function isFlatToolTurnKey(key: string, prefixes: readonly string[]): boolean {
  if (!key.includes(".")) return false;

  return (
    key.split(".").some((segment) => TOOL_TURN_KEY.test(segment)) ||
    prefixes.some((prefix) => key.startsWith(`${prefix}.`))
  );
}

/** One message or content part with its tool arguments and results replaced. */
function hideToolFields(record: JsonRecord, placeholder: string): JsonRecord {
  if (isToolTurnRecord(record)) return hideToolTurnWhole(record, placeholder);
  const prefixes = flatToolTurnPrefixes(record);

  return Object.fromEntries(
    Object.entries(record).map(([key, item]) => {
      if (item == null) return [key, item];
      const last = key.slice(key.lastIndexOf(".") + 1);
      if (TOOL_IDENTITY_KEYS.has(last) && isPrimitive(item)) return [key, item];
      if (TOOL_TURN_KEY.test(key)) return [key, keepIdentityOnly(item, placeholder)];

      return [key, isFlatToolTurnKey(key, prefixes) ? placeholder : item];
    }),
  );
}

/** An SSE body: any field line (`data:`, `event:`, `id:`, `retry:`) or a `:` comment first. */
const SSE_BODY = /^(data|event|id|retry):|^:/;

/**
 * Whether a string may hold a serialised structure (JSON, a Python repr, an SSE body). Anything
 * else is prose, which keeps tool keywords it merely quotes.
 */
function mayBeSerialised(value: string): boolean {
  const trimmed = value.trimStart();
  const first = trimmed[0];

  return (
    first === "{" ||
    first === "[" ||
    first === '"' ||
    /^[A-Z]\w*\(/.test(trimmed) ||
    SSE_BODY.test(trimmed)
  );
}

/** A non-JSON string's structured form when it is a Python repr the contract can read. */
function parseNonJson(value: string): unknown {
  try {
    return parsePythonInsideJson({ value }).value;
  } catch {
    return undefined;
  }
}

function parseSerialised(value: string): unknown {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return parseNonJson(value);
  }
}

/**
 * A serialised value with its tool turns hidden, re-encoded only when something changed. A
 * string we cannot parse that still names a tool turn is hidden whole: fail-closed.
 */
function hideToolTurnsInString(value: string, placeholder: string, depth: number): string {
  if (!mayBeSerialised(value)) {
    const marker = EMBEDDED_STRUCTURE.test(value) ? TOOL_TURN_MARKER : STRONG_TOOL_TURN_MARKER;
    return marker.test(value) ? placeholder : value;
  }
  const parsed = parseSerialised(value);
  if (typeof parsed === "string" && parsed !== value) {
    const inner = hideToolTurnsInString(parsed, placeholder, depth + 1);
    return inner === parsed ? value : JSON.stringify(inner);
  }
  if (typeof parsed !== "object" || parsed === null) {
    return TOOL_TURN_MARKER.test(value) ? placeholder : value;
  }
  const hidden = JSON.stringify(hideToolTurnsAt(parsed, placeholder, depth + 1));

  return hidden === JSON.stringify(parsed) ? value : hidden;
}

function hideToolTurnsAt(value: unknown, placeholder: string, depth: number): unknown {
  if (depth > MAX_DEPTH) return placeholder;
  if (typeof value === "string") return hideToolTurnsInString(value, placeholder, depth);
  if (Array.isArray(value)) {
    return value.map((item) => hideToolTurnsAt(item, placeholder, depth + 1));
  }
  if (!isRecord(value)) return value;

  return Object.fromEntries(
    Object.entries(hideToolFields(value, placeholder)).map(([key, item]) => [
      key,
      hideToolTurnsAt(item, placeholder, depth + 1),
    ]),
  );
}

/**
 * A captured value with every tool-call argument and tool result inside its conversations
 * replaced by `placeholder`: tool-role messages, tool content parts and tool-call keys, at any
 * depth and inside JSON strings. Only a tool turn's identity keys and other content stay.
 */
export function hideToolTurns(value: unknown, placeholder: string): unknown {
  return hideToolTurnsAt(value, placeholder, 0);
}
