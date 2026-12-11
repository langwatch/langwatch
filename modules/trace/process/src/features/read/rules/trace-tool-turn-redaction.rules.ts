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

/** Keys holding a request's tool definitions: `tools`, legacy `functions`, Gemini declarations. */
const TOOL_DEFINITION_KEY = /^(tools|functions|function_?declarations|functionDeclarations)$/i;

/** A key whose value carries tool calls, results or definitions. */
function isToolContentKey(key: string): boolean {
  return TOOL_TURN_KEY.test(key) || TOOL_DEFINITION_KEY.test(key);
}

/** A content part `type` naming a tool call or result: `tool_use`, `mcp_call`, `input_json`. */
const TOOL_PART_TYPE = /(^|[_-])(tools?|function|mcp)([_-]|$)|_call(_output)?$|input_json/i;
const CAMEL_TOOL_PART_TYPE = /^(tool|function)(Call|Result|Use|Response)/;

/**
 * Text that can only be a printed tool turn (a role, id or call list in key form, quotes maybe
 * escaped, or Gemini's protobuf `function_call {`): hidden wherever it appears, prose included.
 */
const STRONG_TOOL_TURN_MARKER = new RegExp(
  [
    String.raw`\\{0,3}['"]role\\{0,3}['"]\s*:\s*\\{0,3}['"]([\w-]{0,32}tool[\w-]{0,32}|function|ipython|observation)\\{0,3}['"]`,
    String.raw`\\{0,3}['"]tool_call_id\\{0,3}['"]\s*:|\btool_call_id\s*=`,
    String.raw`\\{0,3}['"]tool_calls\\{0,3}['"]\s*:|\btool_calls\s*=\s*\[`,
    String.raw`\\{0,3}['"]function(Call|Response)\\{0,3}['"]\s*:`,
    String.raw`\bfunction_(call|response)\s*\{|\brole:\s*"(tool|function)"`,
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
    String.raw`\\{0,3}['"](tool_?calls?|tool_?results?|tool_?uses?|tool-call|tool-result|tool_?invocations?)\\{0,3}['"]\s*:`,
    String.raw`\\{0,3}['"](function_?calls?|function_?responses?|tool_use_id|toolCallId|call_id)\\{0,3}['"]\s*:`,
    String.raw`\\{0,3}['"](tool_use|server_tool_use|tool_result|tool-call|tool-result|function_call|function_call_output|mcp_call|input_json_delta)\\{0,3}['"]`,
    String.raw`\b(ToolMessage|ToolMessageChunk|FunctionMessage)\(`,
  ].join("|"),
  "i",
);

/** A structure printed inside text (`Request: [{"type": ...}]`): the weak markers apply to it. */
const EMBEDDED_STRUCTURE = /\{\\{0,3}["']|\[\{/;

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
  return key === "function" || isToolContentKey(key);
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
      const isNested = isRecord(item) || Array.isArray(item);
      if (isNested && isToolWrapperKey(key)) {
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
  return flatToolTail(key, prefixes).kind === "tool";
}

type FlatToolTail = { kind: "none" } | { kind: "tool"; segments: string[] };

/** Where a flattened key sits: below a tool turn (with the segments under it) or elsewhere. */
function flatToolTail(key: string, prefixes: readonly string[]): FlatToolTail {
  if (!key.includes(".")) return { kind: "none" };
  const segments = key.split(".");
  const toolSegment = segments.findLastIndex((segment) => isToolContentKey(segment));
  if (toolSegment >= 0) return { kind: "tool", segments: segments.slice(toolSegment + 1) };
  const prefix = prefixes.find((candidate) => key.startsWith(`${candidate}.`));
  if (prefix === undefined) return { kind: "none" };

  return { kind: "tool", segments: key.slice(prefix.length + 1).split(".") };
}

/**
 * Whether a flattened key names a tool turn (`...tool_calls.0.function.name`) rather than a field
 * inside its arguments or result (`...function.arguments.name`), which is hidden.
 */
function isFlatToolIdentity(key: string, prefixes: readonly string[]): boolean {
  const tail = flatToolTail(key, prefixes);
  if (tail.kind === "none") return TOOL_IDENTITY_KEYS.has(key.slice(key.lastIndexOf(".") + 1));
  const last = tail.segments.at(-1);
  if (last === undefined || !TOOL_IDENTITY_KEYS.has(last)) return false;

  return tail.segments
    .slice(0, -1)
    .every((segment) => /^\d+$/.test(segment) || segment === "function");
}

/** One message or content part with its tool arguments and results replaced. */
function hideToolFields(record: JsonRecord, placeholder: string): JsonRecord {
  if (isToolTurnRecord(record)) return hideToolTurnWhole(record, placeholder);
  const prefixes = flatToolTurnPrefixes(record);

  return Object.fromEntries(
    Object.entries(record).map(([key, item]) => {
      if (item == null) return [key, item];
      if (isFlatToolIdentity(key, prefixes) && isPrimitive(item)) return [key, item];
      if (isToolContentKey(key)) return [key, keepIdentityOnly(item, placeholder)];

      return [key, isFlatToolTurnKey(key, prefixes) ? placeholder : item];
    }),
  );
}

/** An SSE body: a field line (`data:`, `id:`, ...) or `:` comment first, and a data line. */
const SSE_BODY = /^((data|event|id|retry):|:)[^\n]*\n(?:[^\n]*\n)*?data:/;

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
    trimmed.startsWith("data:") ||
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

/** Each closing bracket's opener, so a printed structure is matched pair by pair. */
const OPENER_OF: Readonly<Record<string, string>> = { "]": "[", "}": "{", ")": "(" };

/**
 * Where the outermost bracket still open at `markerAt` starts, skipping double-quoted strings, so
 * a closed pair earlier (a markdown link) stays visible. Any mismatch fails closed to the first
 * opener; `markerAt` itself when nothing encloses it.
 */
function outermostOpenerBefore(value: string, markerAt: number): number {
  const open: number[] = [];
  let inString = false;
  for (let index = 0; index < markerAt; index++) {
    const char = value[index] ?? "";
    if (char === "\\") index++;
    else if (char === '"') inString = !inString;
    else if (inString) continue;
    else if (char === "[" || char === "{" || char === "(") open.push(index);
    else if (char in OPENER_OF) {
      const opener = open.pop();
      if (opener === undefined || value[opener] !== OPENER_OF[char]) {
        return firstOpenerBefore(value, markerAt);
      }
    }
  }

  // A single-quoted value or a stray quote can fool the scan: if the text after the marker closes
  // more structures than the scan left open, fail closed to the first opener.
  if (unclosedAfter(value, markerAt) > open.length) return firstOpenerBefore(value, markerAt);
  return open[0] ?? markerAt;
}

/** Closers after `markerAt` with no opener after it: how many structures enclose the marker. */
function unclosedAfter(value: string, markerAt: number): number {
  let depth = 0;
  let unclosed = 0;
  let inString = false;
  for (let index = markerAt; index < value.length; index++) {
    const char = value[index] ?? "";
    if (char === "\\") index++;
    else if (char === '"') inString = !inString;
    else if (inString) continue;
    else if (char === "[" || char === "{" || char === "(") depth++;
    else if (char in OPENER_OF) {
      if (depth > 0) depth--;
      else unclosed++;
    }
  }

  return unclosed;
}

/** The first bracket before `markerAt`, or `markerAt` itself. */
function firstOpenerBefore(value: string, markerAt: number): number {
  const opening = value.search(/[[{(]/);
  return opening >= 0 && opening < markerAt ? opening : markerAt;
}

/**
 * Text with a printed tool turn hidden from the start of the line where its structure opens to
 * the end: lines before it stay. The whole line goes, since a repr (`content='...'
 * tool_call_id='c1'`) can print the secret before the marker on the same line.
 */
function hideFromPrintedTurn(value: string, markerAt: number, placeholder: string): string {
  const structureAt = outermostOpenerBefore(value, markerAt);
  const lineStart = value.lastIndexOf("\n", structureAt) + 1;

  return lineStart === 0 ? placeholder : `${value.slice(0, lineStart)}${placeholder}`;
}

/**
 * A serialised value with its tool turns hidden, re-encoded only when something changed. A
 * string we cannot parse that still names a tool turn is hidden whole: fail-closed.
 */
function hideToolTurnsInString(value: string, placeholder: string, depth: number): string {
  if (!mayBeSerialised(value)) {
    const marker = EMBEDDED_STRUCTURE.test(value) ? TOOL_TURN_MARKER : STRONG_TOOL_TURN_MARKER;
    const match = marker.exec(value);
    return match === null ? value : hideFromPrintedTurn(value, match.index, placeholder);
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
