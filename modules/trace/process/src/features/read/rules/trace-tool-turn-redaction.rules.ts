import { parsePythonInsideJson } from "@langwatch/trace-contract";

import { isAttributeNamespace } from "../../../rules/trace-attribute-redaction.rules.ts";

/** Keys naming a tool turn rather than carrying its arguments or result; kept when primitive. */
const TOOL_IDENTITY_KEYS: ReadonlySet<string> = new Set([
  "type",
  "role",
  "id",
  "index",
  "name",
  "tool_name",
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

/** What tells a tool's `call_id` from a phone call's, which can carry a `result` as well. */
const CALL_SIGNAL_KEYS: readonly string[] = [
  "output",
  "arguments",
  "args",
  "is_error",
  "tool",
  "tool_name",
  "toolName",
  "function_name",
];

/** Message keys holding tool calls in any provider's shape (`tool_calls`, `toolUse`, ...). */
const TOOL_TURN_KEY =
  /^((invalid_)?(tool|function)_?(calls?|results?|responses?|invocations?|uses?)(_\w+|block)?|executable_?code|code_?execution_?result)$/i;

/** Keys holding a request's tool definitions, Pydantic AI's `function_tools` among them. */
const TOOL_DEFINITION_KEY =
  /^((function_|output_|builtin_)?tools|functions|function_?declarations)$/i;

/** Keys whose whole value is a tool's arguments: an argument named `name` is not an identity. */
const TOOL_ARGUMENT_KEY =
  /^(next_)?(tool|function)_?((call|use|invocation)_?)?(inputs?|outputs?|args|kwargs|arguments|parameters)(_json|_\d+)?$/i;

/** Keys holding a tool's result: `tool_result`, `toolUseResult`, `function_response`. */
const TOOL_RESULT_KEY =
  /^(tool|function)_?((call|use|invocation)_?)?(results?|responses?)(_\w+)?$/i;

/** A content part `type` naming a tool call or result: `tool_use`, `mcp_call`, `input_json`. */
const TOOL_PART_TYPE =
  /(^|[_-])(tools?|function|mcp)([_-]|$)|_call(_output)?$|input_json|^executable_?code$|^code_?execution_?result$/i;
/** Written as one word: `toolCall`, AutoGen's `ToolCallRequestEvent`, `FunctionResultContent`. */
const JOINED_TOOL_PART_TYPE = /^(tool|function)(call|execution|result|use|response|invocation)/i;

/** A role with `tool` as a whole word (`tool-call`, `toolResult`), so not "Tooling engineer". */
const TOOL_ROLE = /(?:(?<![a-zA-Z])tool|Tool)s?(?![a-z])|(?<![A-Z])TOOLS?(?![A-Z])/;

/**
 * Text that can only be a printed tool turn (a role, id or call list in key form, quotes maybe
 * escaped, Gemini's protobuf `function_call {`, Node's `role: 'tool'` or `tool_calls: [`): hidden
 * in any string, prose included.
 */
const STRONG_TOOL_TURN_MARKER = new RegExp(
  [
    String.raw`\\{0,3}['"]role\\{0,3}['"]\s*:\s*\\{0,3}['"]([\w-]{0,32}tool[\w-]{0,32}|function|ipython|observation)\\{0,3}['"]`,
    String.raw`\\{0,3}['"]tool_call_id\\{0,3}['"]\s*:|\btool_call_id\s*=`,
    String.raw`\\{0,3}['"]tool_calls\\{0,3}['"]\s*:|\btool_calls\s*=\s*\[`,
    String.raw`\\{0,3}['"](function(Call|Response)|executableCode|codeExecutionResult)\\{0,3}['"]\s*:`,
    String.raw`\b(function_(call|response)|executable_code|code_execution_result)\s*\{`,
    String.raw`\brole:\s*"(tool|function)"`,
    String.raw`\b(ToolCall(Request|Execution)Event|FunctionExecutionResult(Message)?)\(\w+=`,
    String.raw`\b(AgentAction(MessageLog)?|ToolAgentAction)\(\w+=|\bFunctionCall\(id=`,
    String.raw`\btype='(ToolCall(Request|Execution)Event|ToolCallSummaryMessage)'`,
    String.raw`\\{0,3}['"]action\\{0,3}['"]\s*:\s*\\{0,3}['"](?!\s*final answer\s*\\{0,3}['"])[^'"\\]{0,200}\\{0,3}['"]\s*,\s*\\{0,3}['"]action_input\\{0,3}['"]\s*:`,
    String.raw`\bTool(Use|Result)Block\(\w+=`,
    String.raw`\btool_calls:\s*\[|\brole:\s*'(tool|function)'|\btool_call_id:\s*'`,
  ].join("|"),
  "i",
);

/**
 * Spellings prose may quote ("tool_use", "call_id"): they mark a tool turn only in a text that
 * prints a structure ({@link EMBEDDED_STRUCTURE}).
 */
const TOOL_TURN_MARKER = new RegExp(
  [
    STRONG_TOOL_TURN_MARKER.source,
    String.raw`\\{0,3}['"](tool_?calls?|tool_?results?|tool_?uses?|tool-call|tool-result|tool_?invocations?)\\{0,3}['"]\s*:`,
    String.raw`\\{0,3}['"](function_?calls?|function_?responses?|tool_use_id|toolCallId)\\{0,3}['"]\s*:`,
    String.raw`\\{0,3}['"](next_)?(tool|function)_(args|kwargs|input)(_\d+)?\\{0,3}['"]\s*:`,
    String.raw`\\{0,3}['"](function_tools|output_tools|builtin_tools)\\{0,3}['"]\s*:`,
    String.raw`\\{0,3}['"](executable_code|code_execution_result|intermediate_?steps)\\{0,3}['"]\s*:`,
    String.raw`\\{0,3}['"](ToolCall(Request|Execution)Event|ToolCallSummaryMessage)\\{0,3}['"]`,
    String.raw`\\{0,3}['"](FunctionExecutionResultMessage|function_result)\\{0,3}['"]`,
    String.raw`\\{0,3}['"](tool_use|server_tool_use|tool_result|tool-call|tool-result|function_call|function_call_output|mcp_call|input_json_delta)\\{0,3}['"]`,
    String.raw`\b(ToolMessage|ToolMessageChunk|FunctionMessage)\(`,
  ].join("|"),
  "i",
);

/** A printed `call_id`, and what must be printed with it to be a tool's and not a phone call's. */
const CALL_ID_MARKER = /\\{0,3}['"]call_id\\{0,3}['"]\s*:/i;
const CALL_SIGNAL_MARKER = new RegExp(
  [
    String.raw`['"](${CALL_SIGNAL_KEYS.join("|")})\\{0,3}['"]\s*:`,
    String.raw`['"]call_id\\{0,3}['"]\s*:\s*\\{0,3}['"](call|fc|toolu|tooluse)[_-]`,
  ].join("|"),
  "i",
);

/** A list of the Claude Agent SDK's printed blocks, which the repr reader can parse. */
const PRINTED_BLOCK_LIST = /^\s*\[[\s\S]*\bTool(Use|Result)Block\(/;

/** What smolagents prints before the list of calls its model asked for. */
const PRINTED_CALL_LIST = /\bCalling tools:\s*(?=\[\s*\{)/g;

/** A DSPy section header; one in backticks is the prompt naming the field, not a section. */
const DSPY_HEADER = /(?<!`)\[\[ ## (\w{1,100}) ## \]\]/g;

/** A structure printed inside text (`Request: [{"type": ...}]`): the weak markers apply to it. */
const EMBEDDED_STRUCTURE = /\{\\{0,3}["']|\[\{/;

/** An opening tag of a tool call written as XML: `<function_calls>`, `<tool_response>`. */
const XML_TOOL_OPENER =
  /<((?:antml:)?(?:function|tool)_(?:calls?|results?|responses?))\b[^<>]{0,200}>/gi;

/** What follows an unclosed tag that really opens a result, rather than prose naming the tag. */
const XML_RESULT_BODY = /^(\s{0,20}[<{[]|[^\S\n]{0,20}\n)/;

/** A call's body: JSON or XML, fenced or not, or the tool's name leading into its arguments. */
const XML_CALL_BODY =
  /^\s{0,20}(?:```\w{0,10}\s{0,5})?(?:[<{[]|[\w.-]{1,64}(?:\(|\s{0,20}\n\s{0,20}<))/;

/** The line labels of an agent that writes its tool calls as plain text (ReAct). */
const REACT_LABEL =
  /^(\s{0,8}(?:\*\*)?(thought|action input|action|observation|final answer)(?:\*\*)?\s?:)/i;
const REACT_STEP_END: ReadonlySet<string> = new Set(["thought", "action", "final answer"]);

/** Beyond this nesting a value is hidden whole: fail-closed, and no stack overflow. */
const MAX_DEPTH = 64;

/** The roles whose words are a conversation's own; any other role is hidden. */
const SPOKEN_ROLES: ReadonlySet<unknown> = new Set(["system", "user", "assistant"]);

const TEXT_TYPES: ReadonlySet<unknown> = new Set(["text", "input_text", "output_text"]);

/** The shapes a message, a part or a typed value may name; any other `type` is hidden. */
const SHAPE_TYPES: ReadonlySet<unknown> = new Set([
  ...TEXT_TYPES,
  "message",
  "chat_messages",
  "json",
  "list",
]);

/** What plain text does not hold: a brace, a tag, a quoted list, or a line opening with `[`. */
const NOT_PLAIN_TEXT = /\{|<[^\s\d=<-]|\[\s*["'[]|^[^\S\n]*\[/m;

type JsonRecord = Record<string, unknown>;

/** A plain object; class instances (Date, Map, ...) stay leaves. */
function isRecord(value: unknown): value is JsonRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
}

/** A key whose value lists tool calls or definitions, each with a name and an id to keep. */
function isToolCallKey(key: string): boolean {
  return (
    (TOOL_TURN_KEY.test(key) || TOOL_DEFINITION_KEY.test(key)) &&
    !TOOL_ARGUMENT_KEY.test(key) &&
    !TOOL_RESULT_KEY.test(key)
  );
}

function isPrimitive(value: unknown): boolean {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

function isToolPartType(type: unknown): boolean {
  return (
    typeof type === "string" && (TOOL_PART_TYPE.test(type) || JOINED_TOOL_PART_TYPE.test(type))
  );
}

function isToolResultRole(role: unknown): boolean {
  if (typeof role !== "string") return false;
  if (TOOL_ROLE.test(role) || JOINED_TOOL_PART_TYPE.test(role)) return true;

  return ["function", "ipython", "observation"].includes(role.toLowerCase());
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
 * A tool turn with everything but its identity keys replaced, whatever its other fields are
 * called. Only a key that wraps calls (`function`, `tool_calls`) is opened to find more of them.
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
      if (TOOL_IDENTITY_KEYS.has(key) && isPrimitive(item)) return [key, item];
      const wrapsCalls = key === "function" || isToolCallKey(key);

      return [
        key,
        wrapsCalls || item == null ? keepIdentityOnly(item, placeholder, depth + 1) : placeholder,
      ];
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
  if (trimmed.startsWith("[[ ## ")) return false;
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
  if (PRINTED_BLOCK_LIST.test(value)) return parsePythonLiteral(value);
  try {
    const parsed: unknown = parsePythonInsideJson({ value }).value;

    return parsed === value ? undefined : parsed;
  } catch {
    return undefined;
  }
}

/** A printed Python list, which the contract reads only as an argument; undefined if it cannot. */
function parsePythonLiteral(literal: string): unknown {
  const call = parseNonJson(`Literal(value=${literal})`);
  const args = isRecord(call) ? call.Literal : undefined;

  return isRecord(args) ? args.value : undefined;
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
 * Where the outermost bracket still open at `markerAt` starts. Prose and reprs quote
 * inconsistently, so only a pair on one line with no quote inside (a markdown link) counts as
 * closed; anything else, or nothing open, fails closed to the first opener.
 */
function outermostOpenerBefore(value: string, markerAt: number): number {
  const open: number[] = [];
  let lastQuoteOrBreak = -1;
  for (let index = 0; index < markerAt; index++) {
    const char = value[index] ?? "";
    if (char === '"' || char === "'" || char === "\n") lastQuoteOrBreak = index;
    else if (char === "[" || char === "{" || char === "(") open.push(index);
    else if (char in OPENER_OF) {
      const opener = open.pop();
      const plainPair =
        opener !== undefined && value[opener] === OPENER_OF[char] && opener > lastQuoteOrBreak;
      if (!plainPair) return firstOpenerBefore(value, markerAt);
    }
  }

  return open[0] ?? firstOpenerBefore(value, markerAt);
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
 * Whether what follows a tool tag is a call or a result, not prose naming the tag. A result can
 * be any text, so a closed result tag always is; a call's body has a structure.
 */
function isXmlToolBody({
  tag,
  body,
  isClosed,
}: {
  tag: string;
  body: string;
  isClosed: boolean;
}): boolean {
  if (!/calls?$/.test(tag)) return isClosed || XML_RESULT_BODY.test(body);

  return isClosed ? /[{[<]|\w\(/.test(body) : XML_CALL_BODY.test(body);
}

/** The text with the body of every tool call or result written as XML replaced, its tags kept. */
function hideXmlToolBlocks(value: string, placeholder: string): string {
  const unclosedTags = new Set<string>();
  let hidden = "";
  let at = 0;
  for (const opener of value.matchAll(XML_TOOL_OPENER)) {
    if (opener.index < at) continue;
    const bodyAt = opener.index + opener[0].length;
    const tag = (opener[1] ?? "").toLowerCase();
    const closer = new RegExp(`</${tag}\\s{0,20}>`, "gi");
    closer.lastIndex = bodyAt;
    // A tag already found unclosed is not searched for again, so many openers stay linear.
    const closed = unclosedTags.has(tag) ? null : closer.exec(value);
    if (closed) {
      const body = value.slice(bodyAt, closed.index);
      const shown = isXmlToolBody({ tag, body, isClosed: true }) ? placeholder : body;
      hidden += value.slice(at, bodyAt) + shown;
      at = closed.index;
      continue;
    }
    unclosedTags.add(tag);
    const body = value.slice(bodyAt, bodyAt + 160);
    if (isXmlToolBody({ tag, body, isClosed: false })) {
      return hidden + value.slice(at, bodyAt) + placeholder;
    }
  }

  return hidden + value.slice(at);
}

/**
 * The text with each ReAct step's input and observation replaced. Only an `Action:` line followed
 * at once by an `Action Input:` line counts, so prose using one of the words alone is kept. A
 * step ends only at the next step label: a blank line can sit inside a tool's input or result.
 */
function hideReactSteps(value: string, placeholder: string): string {
  if (!/\baction input\b/i.test(value)) return value;
  const lines = value.split("\n").map((line) => {
    const [, prefix = "", name = ""] = REACT_LABEL.exec(line) ?? [];

    return { line, prefix, label: name.toLowerCase() };
  });
  const kept: string[] = [];
  let previous = "";
  let isPaired = false;
  let isHiding = false;
  for (const { line, prefix, label } of lines) {
    const opensInput = label === "action input" && previous === "action";
    if (opensInput || (label === "observation" && isPaired)) {
      isPaired = true;
      isHiding = true;
      kept.push(`${prefix} ${placeholder}`);
    } else if (!isHiding || REACT_STEP_END.has(label)) {
      isHiding = false;
      kept.push(line);
    }
    if (line.trim() !== "") previous = label;
  }

  return kept.join("\n");
}

/** The text with each DSPy section holding a tool's arguments or result replaced, headers kept. */
function hideDspySections(value: string, placeholder: string): string {
  const headers = [...value.matchAll(DSPY_HEADER)];
  const fields = new Set(headers.map(([, field = ""]) => field));
  let hidden = "";
  let at = 0;
  for (const [index, { 0: header, 1: field = "", index: headerAt }] of headers.entries()) {
    const step = /^observation_(\d+)$/.exec(field)?.[1];
    const isObservation = step !== undefined && fields.has(`tool_name_${step}`);
    if (!isObservation && !TOOL_ARGUMENT_KEY.test(field)) continue;
    const next = headers[index + 1]?.index;
    hidden += `${value.slice(at, headerAt + header.length)}\n${placeholder}`;
    if (next !== undefined) hidden += "\n\n";
    at = next ?? value.length;
  }

  return hidden + value.slice(at);
}

/**
 * The text with the calls smolagents prints reduced to their names and ids. The list is one
 * line, so what follows it stays; one that cannot be read is hidden to the end of the text.
 */
function hidePrintedCallLists(value: string, placeholder: string): string {
  let hidden = "";
  let at = 0;
  for (const opener of value.matchAll(PRINTED_CALL_LIST)) {
    if (opener.index < at) continue;
    const listAt = opener.index + opener[0].length;
    const lineEnd = value.indexOf("\n", listAt);
    const endAt = lineEnd < 0 ? value.length : lineEnd;
    const calls = parseCallList(value.slice(listAt, endAt));
    if (!Array.isArray(calls)) return hidden + value.slice(at, listAt) + placeholder;
    hidden += value.slice(at, listAt) + JSON.stringify(keepIdentityOnly(calls, placeholder));
    at = endAt;
  }

  return hidden + value.slice(at);
}

/** A printed list of calls: JSON once this reader has rewritten it, else Python's own spelling. */
function parseCallList(list: string): unknown {
  try {
    return JSON.parse(list) as unknown;
  } catch {
    return parsePythonLiteral(list);
  }
}

/** Where the first printed tool turn is named in a text, or -1. */
function printedTurnAt(value: string, isSerialised: boolean): number {
  const turnAt = value.search(isSerialised ? TOOL_TURN_MARKER : STRONG_TOOL_TURN_MARKER);
  const callAt = isSerialised && CALL_SIGNAL_MARKER.test(value) ? value.search(CALL_ID_MARKER) : -1;
  if (turnAt < 0 || callAt < 0) return Math.max(turnAt, callAt);

  return Math.min(turnAt, callAt);
}

/** Prose with the tool calls written into it as text hidden, in every spelling known here. */
function hideToolTurnsInText(value: string, placeholder: string): string {
  const readers = [hidePrintedCallLists, hideDspySections, hideXmlToolBlocks, hideReactSteps];
  const text = readers.reduce((current, hide) => hide(current, placeholder), value);
  const turnAt = printedTurnAt(text, EMBEDDED_STRUCTURE.test(text));

  return turnAt < 0 ? text : hideFromPrintedTurn(text, turnAt, placeholder);
}

/**
 * What a plain string is known to be at one point of a walk. `data`: a field's value, never shown.
 * `value`: a span's own input or output, which can name its type (`{ type, value }`). `content`:
 * what a spoken message holds, text or parts. `words`: a text already named as one.
 */
export type TextPlace = "data" | "value" | "content" | "words";

/** What every step of one walk over a captured value carries. */
interface Walk {
  placeholder: string;
  depth: number;
  place: TextPlace;
}

/** The plain text a string opens with; from the first line that is anything else, hidden. */
function showPlainText(value: string, placeholder: string): string {
  const text = hideToolTurnsInText(value, placeholder);
  const endAt = text.search(NOT_PLAIN_TEXT);

  return endAt < 0 ? text : `${text.slice(0, text.lastIndexOf("\n", endAt) + 1)}${placeholder}`;
}

/** A string's plain text where text is expected, and what its JSON or repr holds that is safe. */
function showKnownInString(value: string, { placeholder, depth, place }: Walk): string {
  // Every hidden field is walked again, and a placeholder opening with `[` is costly to parse.
  if (value === placeholder) return value;
  const isSerialised = mayBeSerialised(value);
  const parsed = isSerialised ? parseSerialised(value) : undefined;
  if (typeof parsed === "string" || (typeof parsed === "object" && parsed !== null)) {
    // JSON printed inside a text is data, whatever the text around it is known to be.
    const inner = typeof parsed === "string" || place === "value" ? place : "data";
    const shown = showKnown(parsed, { placeholder, depth: depth + 1, place: inner });
    if (shown === placeholder) return placeholder;
    const text = JSON.stringify(shown);

    return text === JSON.stringify(parsed) ? value : text;
  }
  const isCutShort = isSerialised && !value.trimStart().startsWith('"');

  return place === "data" || isCutShort ? placeholder : showPlainText(value, placeholder);
}

/** Where one field of a record stands: only the text of a message or a typed value is text. */
function placeOfField({
  key,
  record,
  place,
}: {
  key: string;
  record: JsonRecord;
  place: TextPlace;
}): TextPlace {
  if (SPOKEN_ROLES.has(record.role)) {
    return key === "content" || key === "parts" ? "content" : "data";
  }
  const isText = TEXT_TYPES.has(record.type);
  if (place === "content") {
    const isWords = key === "text" ? isText || record.type == null : key === "content" && isText;
    return isWords ? "words" : "data";
  }
  if (place !== "value" || key !== "value") return "data";
  if (record.type === "text") return "words";

  return record.type === "list" ? "value" : "data";
}

/** What stands in for a record with nothing safe in it, in the shape its place asks for. */
function hiddenRecord(record: JsonRecord, { placeholder, place }: Walk): unknown {
  if (place === "content") return { type: "text", text: placeholder };
  if (place === "value" && "value" in record) return { type: "text", value: placeholder };

  return placeholder;
}

/** Whether a field only says what shape its record has: whose turn it is, or a known type. */
function isShapeField({
  key,
  value,
  isSpoken,
  namesShape,
}: {
  key: string;
  value: unknown;
  isSpoken: boolean;
  namesShape: boolean;
}): boolean {
  if (key === "role") return isSpoken;

  return key === "type" && namesShape && SHAPE_TYPES.has(value);
}

/** A record with its known safe fields left; one with none is hidden whole, as keys can be data. */
function showKnownInRecord(record: JsonRecord, walk: Walk): unknown {
  const { placeholder, depth, place } = walk;
  if (isToolTurnRecord(record)) return keepIdentityOnly(record, placeholder, depth);
  const isSpoken = SPOKEN_ROLES.has(record.role);
  const namesShape = isSpoken || place !== "data";
  const shown: JsonRecord = {};
  let holdsKnown = isSpoken;
  for (const [key, item] of Object.entries(record)) {
    if (isShapeField({ key, value: item, isSpoken, namesShape })) {
      shown[key] = item;
      continue;
    }
    shown[key] = isToolCallKey(key)
      ? keepIdentityOnly(item, placeholder, depth + 1)
      : showKnown(item, {
          placeholder,
          depth: depth + 1,
          place: placeOfField({ key, record, place }),
        });
    holdsKnown ||= shown[key] != null && shown[key] !== placeholder;
  }

  return holdsKnown ? shown : hiddenRecord(record, walk);
}

function showKnownInArray(items: readonly unknown[], { placeholder, depth, place }: Walk): unknown {
  const placeOfItem = (item: unknown): TextPlace =>
    place === "content" || (place === "value" && isRecord(item)) ? place : "data";
  const shown = items.map((item) =>
    showKnown(item, { placeholder, depth: depth + 1, place: placeOfItem(item) }),
  );
  if (shown.every((item) => item === placeholder)) return placeholder;
  if (place === "content") return shown;

  // Beside messages a hidden one is still a message, so the conversation keeps its shape.
  return shown.map((item) =>
    item === placeholder ? { role: "unknown", content: placeholder } : item,
  );
}

function showKnown(value: unknown, walk: Walk): unknown {
  if (value == null) return value;
  if (walk.depth > MAX_DEPTH) return walk.placeholder;
  if (typeof value === "string") return showKnownInString(value, walk);
  if (Array.isArray(value)) return value.length === 0 ? value : showKnownInArray(value, walk);
  if (!isRecord(value)) return walk.placeholder;

  return Object.keys(value).length === 0 ? value : showKnownInRecord(value, walk);
}

/**
 * A captured value with only what is known safe left: the plain text of system, user and
 * assistant messages and of `place`, and a tool turn's name and id. Any other field, role, JSON,
 * tag or `[label]` line reads `placeholder`, at any depth and inside JSON strings.
 */
export function hideToolTurns({
  value,
  placeholder,
  place = "data",
}: {
  value: unknown;
  placeholder: string;
  place?: TextPlace;
}): unknown {
  return showKnown(value, { placeholder, depth: 0, place });
}

/** Which attributes a read may show: known ones, and text where `placeOf` says what a key holds. */
interface AttributeDoor {
  placeholder: string;
  isVisible: (attribute: { path: string; value: unknown }) => boolean;
  /** Left out where no text can be placed (a tool's span, an event, a trace): keys alone decide. */
  placeOf?: (path: string) => TextPlace;
}

/** Attributes, flat or nested under dotted keys, with every value the door does not show hidden. */
export function hideAttributeToolTurns<T extends JsonRecord | null | undefined>({
  attributes,
  ...door
}: AttributeDoor & { attributes: T }): T {
  if (!attributes) return attributes;

  return showKnownAttributes({ node: attributes, prefix: "", depth: 0, door }) as T;
}

function showKnownAttributes({
  node,
  prefix,
  depth,
  door,
}: {
  node: JsonRecord;
  prefix: string;
  depth: number;
  door: AttributeDoor;
}): JsonRecord {
  return Object.fromEntries(
    Object.entries(node).map(([key, item]) => {
      const path = `${prefix}${key}`;
      const place = door.placeOf?.(path);
      if (isRecord(item) && depth <= MAX_DEPTH && holdsAttributes({ path, item, place })) {
        const nested = { node: item, prefix: `${path}.`, depth: depth + 1, door };
        return [key, showKnownAttributes(nested)];
      }
      const isVisible = !isRecord(item) && door.isVisible({ path, value: item });
      if (item == null || isVisible) return [key, item];

      return [
        key,
        place === undefined
          ? door.placeholder
          : hideToolTurns({ value: item, placeholder: door.placeholder, place }),
      ];
    }),
  );
}

/** Whether a record is attributes nested under `path`, not one value: `input` can be either. */
function holdsAttributes({
  path,
  item,
  place = "data",
}: {
  path: string;
  item: JsonRecord;
  place: TextPlace | undefined;
}): boolean {
  return isAttributeNamespace(path) && (place === "data" || !("type" in item || "role" in item));
}
