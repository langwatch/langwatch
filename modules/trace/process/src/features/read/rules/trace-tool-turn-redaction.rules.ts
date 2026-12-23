import { parsePythonInsideJson } from "@langwatch/trace-contract";

import { isAttributeNamespace } from "../../../rules/trace-attribute-redaction.rules.ts";

/** Keys whose presence ties a record to one call; elsewhere than on a tool turn it can be data. */
const TOOL_TURN_LINK_KEYS: readonly string[] = [
  "tool_call_id",
  "tool_use_id",
  "toolCallId",
  "toolUseId",
];

/** Keys naming the tool a message or one of its parts came from; elsewhere they can be data. */
const TOOL_NAME_KEYS: readonly string[] = ["tool_name", "toolName", "tool", "function_name"];

/** All that a tool's result keeps by key alone: which call it answers and which tool ran. */
const RESULT_IDENTITY_KEYS: ReadonlySet<string> = new Set([
  "call_id",
  ...TOOL_TURN_LINK_KEYS,
  ...TOOL_NAME_KEYS,
]);

/** What a call keeps: its `id` and `name` are the call's and the tool's own. */
const CALL_IDENTITY_KEYS: ReadonlySet<string> = new Set([
  ...RESULT_IDENTITY_KEYS,
  "type",
  "id",
  "index",
  "name",
]);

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

/** The fields that hold calls, or a request's tool definitions, each with a name or id to keep. */
const TOOL_CALL_KEYS: ReadonlySet<string> = new Set([
  "tool_calls",
  "invalid_tool_calls",
  "tool_call",
  "toolCalls",
  "toolCall",
  "function_call",
  "functionCall",
  "tool_use",
  "toolUse",
  "toolInvocation",
  "toolInvocations",
  "tools",
  "functions",
  "function_declarations",
  "functionDeclarations",
]);

/** Section names of a printed prompt that hold a tool's arguments: `tool_args_0`. */
const TOOL_ARGUMENT_KEY =
  /^(next_)?(tool|function)_?((call|use|invocation)_?)?(inputs?|outputs?|args|kwargs|arguments|parameters)(_json|_\d+)?$/i;

/** The `type` of the calls supported formats record, in lower case. */
const TOOL_CALL_TYPES: ReadonlySet<string> = new Set([
  "tool_use",
  "server_tool_use",
  "mcp_tool_use",
  "tool-call",
  "tool-invocation",
  "dynamic-tool",
  "tool_call",
  "toolcall",
  "function",
  "function_call",
  "custom_tool_call",
  "mcp_call",
  "toolcallrequestevent",
]);

/** The `type` of the results they record, in lower case. */
const TOOL_RESULT_TYPES: ReadonlySet<string> = new Set([
  "tool_result",
  "mcp_tool_result",
  "tool-result",
  "tool_call_response",
  "toolresult",
  "function_call_output",
  "custom_tool_call_output",
  "toolcallexecutionevent",
  "toolcallsummarymessage",
  "functionexecutionresultmessage",
]);

/** OpenTelemetry's result, whose `id` is the id of the call it answers. */
const TYPES_WITH_CALL_ID: ReadonlySet<string> = new Set(["tool_call_response"]);

/** The roles a call is sent under, in lower case. */
const TOOL_CALL_ROLES: ReadonlySet<string> = new Set(["tool-call", "tool_call", "toolcall"]);

/** The roles whose `name` is the tool's, as OpenAI and LangChain send a result. */
const ROLES_NAMING_TOOL: ReadonlySet<string> = new Set(["tool", "function"]);

/** The roles a tool's result is sent under, in lower case. */
const TOOL_RESULT_ROLES: ReadonlySet<string> = new Set([
  ...ROLES_NAMING_TOOL,
  "tool-result",
  "tool_result",
  "toolresult",
  "tool-response",
  "tool_response",
  "toolmessage",
  "ipython",
  "observation",
]);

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

const LABEL_GAP = String.raw`[^\S\n]{0,20}`;
const LABEL_JOINT = String.raw`(?:[^\S\n]|[_-]){0,3}`;

/**
 * A label of an agent that writes its tool calls as plain text (ReAct): in any case, numbered or
 * not, in markdown or not, opening a line (which may be an escaped one) or inside it. A label in
 * quotes of its own is prose naming it. Every repeat is bounded, so the search stays linear.
 */
const STEP_LABEL = new RegExp(
  [
    String.raw`(?:(?<opening>(?:^|(?<=\\n))[ \t\u00a0>#*_"'\x60•+-]{0,20}`,
    String.raw`(?:\d{1,3}[.)])?[ \t*_#"'\x60-]{0,10})`,
    String.raw`|(?<=[^\p{L}\p{N}])(?<!\p{L}[_-]))`,
    String.raw`(?:(?<spoken>thought|final${LABEL_JOINT}answer)`,
    String.raw`|(?<input>action${LABEL_JOINT}(?:\d{1,4}${LABEL_JOINT})?input)`,
    String.raw`|(?<action>action)|(?<observation>observation))`,
    String.raw`[*_]{0,3}${LABEL_GAP}[#(\[]?\d{0,4}[)\]]?[*_]{0,3}${LABEL_GAP}[:：][*_]{0,3}`,
    String.raw`(?!["'\x60](?:[\s.,;)]|$))`,
  ].join(""),
  "gimu",
);
const STEP_LABEL_KINDS = ["spoken", "input", "action", "observation"] as const;

/** A word leading into a label on its line: "Corrective action:" is a heading, not a tool step. */
const ENDS_IN_WORD = /\p{L}[\s*_#"'`]*$/u;

/** All that is shown after an `Action:` label: the tool's name, when it is one word. */
const TOOL_NAME_WORD = /^[*_"'`]{0,4}[\p{L}\p{N}_.-]{1,64}[*_"'`]{0,4}(?:\\n)?$/u;

/** Beyond this nesting a value is hidden whole: fail-closed, and no stack overflow. */
const MAX_DEPTH = 64;

/** The roles whose words are a conversation's own (`model` is Gemini's); any other is hidden. */
const SPOKEN_ROLES: ReadonlySet<unknown> = new Set(["system", "user", "assistant", "model"]);

/** The `type` a supported format gives a message, if any; a record with another is not one. */
const MESSAGE_TYPES: ReadonlySet<unknown> = new Set([
  "message",
  "text",
  "human",
  "ai",
  "user",
  "assistant",
  "system",
]);

const TEXT_TYPES: ReadonlySet<unknown> = new Set(["text", "input_text", "output_text"]);

/** The shapes a message, a part or a typed value may name; any other `type` is hidden. */
const SHAPE_TYPES: ReadonlySet<unknown> = new Set([
  ...TEXT_TYPES,
  "message",
  "chat_messages",
  "json",
  "list",
]);

/** The types and roles a tool's result may show, in lower case; any other can be its data. */
const RESULT_TYPES_SHOWN: ReadonlySet<unknown> = new Set([
  ...TOOL_CALL_TYPES,
  ...TOOL_RESULT_TYPES,
  ...MESSAGE_TYPES,
  ...SHAPE_TYPES,
]);
const ROLES_SHOWN: ReadonlySet<unknown> = new Set([
  ...TOOL_CALL_ROLES,
  ...TOOL_RESULT_ROLES,
  ...SPOKEN_ROLES,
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

function isPrimitive(value: unknown): boolean {
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

function isOneOf(names: ReadonlySet<unknown>, value: unknown): boolean {
  return typeof value === "string" && names.has(value.toLowerCase());
}

/** Whether a record's type is one a message, or what wraps one, is known to have: often none. */
function hasMessageType({ type }: JsonRecord): boolean {
  return type == null || MESSAGE_TYPES.has(type);
}

function isToolResult({ role, type }: JsonRecord): boolean {
  return isOneOf(TOOL_RESULT_ROLES, role) || isOneOf(TOOL_RESULT_TYPES, type);
}

function isToolCall({ role, type }: JsonRecord): boolean {
  return isOneOf(TOOL_CALL_ROLES, role) || isOneOf(TOOL_CALL_TYPES, type);
}

/** Whether a record answers a call or names a tool; only its place tells if it is a tool turn. */
function pointsToTool(record: JsonRecord): boolean {
  return (
    TOOL_TURN_LINK_KEYS.some((key) => key in record) ||
    [...TOOL_NAME_KEYS, "call_id"].some((key) => record[key] != null)
  );
}

/**
 * Whether a field of a tool turn only says which call and which tool it is. A result's own `id`
 * and `name` can be what the tool returned, so they stay only where a format uses them for these.
 */
function isIdentityField({
  key,
  record,
  isCall,
}: {
  key: string;
  record: JsonRecord;
  isCall: boolean;
}): boolean {
  if (!isPrimitive(record[key])) return false;
  if (key === "role") return isOneOf(ROLES_SHOWN, record.role);
  if (isCall) return CALL_IDENTITY_KEYS.has(key);
  if (key === "type") return isOneOf(RESULT_TYPES_SHOWN, record.type);
  if (key === "name") return isOneOf(ROLES_NAMING_TOOL, record.role);
  if (key === "id") return isOneOf(TYPES_WITH_CALL_ID, record.type);

  return RESULT_IDENTITY_KEYS.has(key);
}

/**
 * A tool turn with everything but its identity replaced, whatever its other fields are called.
 * Only a call's own key that wraps calls (`function`, `tool_calls`) is opened to find more. What
 * is not known to be a call is treated as a result, where such a key can hold what it returned.
 */
function keepIdentityOnly({
  value,
  placeholder,
  depth,
  isUnderCallKey,
}: {
  value: unknown;
  placeholder: string;
  depth: number;
  isUnderCallKey: boolean;
}): unknown {
  if (value == null) return value;
  if (depth > MAX_DEPTH) return placeholder;
  if (Array.isArray(value)) {
    return value.map((item) =>
      keepIdentityOnly({ value: item, placeholder, depth: depth + 1, isUnderCallKey }),
    );
  }
  if (!isRecord(value)) return placeholder;
  const isCall = !isToolResult(value) && (isUnderCallKey || isToolCall(value));

  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      if (item == null || isIdentityField({ key, record: value, isCall })) return [key, item];
      const wrapsCalls = isCall && (TOOL_CALL_KEYS.has(key) || key === "function");
      if (!wrapsCalls) return [key, placeholder];

      return [
        key,
        keepIdentityOnly({ value: item, placeholder, depth: depth + 1, isUnderCallKey: true }),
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

/** One ReAct label in a text, with the markdown before it when it opens its line. */
interface StepLabel {
  kind: (typeof STEP_LABEL_KINDS)[number];
  opensLine: boolean;
  start: number;
  end: number;
}

/**
 * The ReAct labels of a text. One after a word counts only behind another label on its line. A
 * spoken one counts only at the start of a real line: a tool's input or result can hold the words
 * inside a line or after an escaped line break, and what follows would then be shown.
 */
function readStepLabels(value: string): StepLabel[] {
  const labels: StepLabel[] = [];
  let previousEnd = 0;
  for (const match of value.matchAll(STEP_LABEL)) {
    const start = match.index;
    const end = start + match[0].length;
    const groups = match.groups ?? {};
    const kind = STEP_LABEL_KINDS.find((name) => groups[name] !== undefined);
    const opensLine = groups.opening !== undefined;
    const followsLabel = previousEnd > 0 && !value.slice(previousEnd, start).includes("\n");
    previousEnd = end;
    const isHeading =
      !opensLine && !followsLabel && ENDS_IN_WORD.test(value.slice(Math.max(0, start - 20), start));
    const isQuotedWords = kind === "spoken" && !(opensLine && value[start - 1] === "\n");
    if (kind && !isHeading && !isQuotedWords) labels.push({ kind, opensLine, start, end });
  }

  return labels;
}

/** Whether labels are an agent's steps: an action's input, or an action and what came of it. */
function areToolSteps(labels: readonly StepLabel[]): boolean {
  const kinds = new Set(labels.map(({ kind }) => kind));

  return kinds.has("input") || (kinds.has("action") && kinds.has("observation"));
}

/** Whether what follows a label may be read: spoken words, a tool's bare name, or nothing. */
function isShownAfterLabel({ kind, body }: { kind: StepLabel["kind"]; body: string }): boolean {
  const text = body.trim();
  if (kind === "spoken" || text === "") return true;

  return kind === "action" && text.length <= 80 && TOOL_NAME_WORD.test(text);
}

/**
 * The text with its ReAct steps hidden: from the first tool label on, only labels, one-word tool
 * names and what follows a Thought or Final Answer label that opens a line stay. An `Action:` or
 * `Observation:` with no other tool label in the text is prose, such as a to-do list or a report.
 */
function hideReactSteps(value: string, placeholder: string): string {
  const labels = readStepLabels(value);
  if (!areToolSteps(labels)) return value;
  const steps = labels.slice(labels.findIndex(({ kind }) => kind !== "spoken"));
  let shown = value.slice(0, steps[0]?.start);
  for (const [index, { kind, start, end }] of steps.entries()) {
    const next = steps[index + 1];
    const body = value.slice(end, next?.start);
    shown += value.slice(start, end);
    if (isShownAfterLabel({ kind, body })) {
      shown += body;
      continue;
    }
    // On the label's own line: a placeholder that opens one with `[` would hide all below it.
    shown += ` ${placeholder}`;
    if (next) shown += next.opensLine ? "\n" : " ";
  }

  return shown;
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
    const shown = keepIdentityOnly({ value: calls, placeholder, depth: 0, isUnderCallKey: true });
    hidden += value.slice(at, listAt) + JSON.stringify(shown);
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
 * What a captured value is known to be where a walk starts. `data`: nothing is known, so all of it
 * is hidden. `value`: a span's own input or output. `content`: what a spoken message holds, text or
 * parts. `words`: a text already named as one.
 */
export type TextPlace = "data" | "value" | "content" | "words";

/**
 * Where a walk stands. A message is one only in {@link MESSAGE_PLACES}, and every step not listed
 * here leads to `data`, so nothing below an argument, a result or an unknown key is ever shown.
 */
type Place = TextPlace | "body" | "list" | "messages" | "item" | "candidate";

/** Where a record with a spoken role is a message. */
const MESSAGE_PLACES: ReadonlySet<Place> = new Set(["value", "body", "messages", "item"]);

/** Where a string that is no JSON is known to be text. */
const TEXT_PLACES: ReadonlySet<Place> = new Set(["value", "content", "words"]);

/**
 * Every named container on the way to a message; `body` is the value itself. The steps no name
 * tells are in {@link placeOfItem} (a list's items), {@link TYPED_VALUE_PLACES} (LangWatch's
 * typed values) and {@link placeOfField} (the content of a message).
 */
const MESSAGE_PATHS: ReadonlyMap<string, Place> = new Map<string, Place>([
  // OpenAI's and Anthropic's requests, Vercel AI's prompt, LangGraph's state
  ["body.messages", "messages"],
  // OpenAI's response, and OpenInference's list of wrapped messages
  ["body.choices", "item"],
  ["item.message", "messages"],
  // Gemini's request and response
  ["body.contents", "messages"],
  ["body.candidates", "candidate"],
  ["candidate.content", "messages"],
]);

/** What LangWatch's own `{ type, value }` holds, by its type; under any other it is hidden. */
const TYPED_VALUE_PLACES: ReadonlyMap<unknown, Place> = new Map<unknown, Place>([
  ["text", "value"],
  ["json", "body"],
  ["chat_messages", "body"],
  ["list", "list"],
]);

/** What every step of one walk over a captured value carries. */
interface Walk {
  placeholder: string;
  depth: number;
  place: Place;
}

/** The plain text a string opens with; from the first line that is anything else, hidden. */
function showPlainText(value: string, placeholder: string): string {
  const text = hideToolTurnsInText(value, placeholder);
  const endAt = text.search(NOT_PLAIN_TEXT);

  return endAt < 0 ? text : `${text.slice(0, text.lastIndexOf("\n", endAt) + 1)}${placeholder}`;
}

const JSON_SPACING: ReadonlySet<string> = new Set([" ", "\t", "\n", "\r"]);

/**
 * Whether a text is this JSON but for the spacing between its tokens. Asked of the text and not
 * of what it parses to, which keeps only the last of two equal keys.
 */
function isSameButSpacing({ value, json }: { value: string; json: string }): boolean {
  if (value === json) return true;
  let at = 0;
  let isInString = false;
  let isEscaped = false;
  for (const char of value) {
    if (!isInString && JSON_SPACING.has(char)) continue;
    if (json.slice(at, at + char.length) !== char) return false;
    at += char.length;
    if (char === '"' && !isEscaped) isInString = !isInString;
    isEscaped = char === "\\" && !isEscaped;
  }

  return at === json.length;
}

/** What is safe in a string's parsed JSON or repr; the string as is if that is all it holds. */
function showKnownInParsed({
  value,
  parsed,
  walk: { placeholder, depth, place },
}: {
  value: string;
  parsed: string | object;
  walk: Walk;
}): string {
  // JSON printed inside a text is data, whatever the text around it is known to be.
  const isInText = place === "content" || place === "words";
  const inner = isInText && typeof parsed === "object" ? "data" : place;
  const shown = showKnown(parsed, { placeholder, depth: depth + 1, place: inner });
  if (shown === placeholder) return placeholder;
  const json = JSON.stringify(shown);

  return isSameButSpacing({ value, json }) ? value : json;
}

/** A string's plain text where text is expected, and what its JSON or repr holds that is safe. */
function showKnownInString(value: string, walk: Walk): string {
  const { placeholder, place } = walk;
  // Every hidden field is walked again, and a placeholder opening with `[` is costly to parse.
  if (value === placeholder) return value;
  const isSerialised = mayBeSerialised(value);
  const parsed = isSerialised ? parseSerialised(value) : undefined;
  if (typeof parsed === "string" || (typeof parsed === "object" && parsed !== null)) {
    return showKnownInParsed({ value, parsed, walk });
  }
  const isCutShort = isSerialised && !value.trimStart().startsWith('"');

  return isCutShort || !TEXT_PLACES.has(place) ? placeholder : showPlainText(value, placeholder);
}

/** Whether a record is a message someone spoke, by both where it stands and what it holds. */
function isMessageAt({ record, place }: { record: JsonRecord; place: Place }): boolean {
  return MESSAGE_PLACES.has(place) && SPOKEN_ROLES.has(record.role) && hasMessageType(record);
}

/** Where one field of a record stands: on a known path, or `data`. */
function placeOfField({
  key,
  record,
  isMessage,
  place,
}: {
  key: string;
  record: JsonRecord;
  isMessage: boolean;
  place: Place;
}): Place {
  if (isMessage) return key === "content" || key === "parts" ? "content" : "data";
  if (place === "content") {
    const isText = TEXT_TYPES.has(record.type);
    const isWords = key === "text" ? isText || record.type == null : key === "content" && isText;
    return isWords ? "words" : "data";
  }
  if (place === "value" && key === "value") return TYPED_VALUE_PLACES.get(record.type) ?? "data";
  if (!hasMessageType(record)) return "data";

  return MESSAGE_PATHS.get(`${place === "value" ? "body" : place}.${key}`) ?? "data";
}

/** Where an item of a list stands: at the root, a message or one wrapped as a choice. */
function placeOfItem({ item, place }: { item: unknown; place: Place }): Place {
  if (place === "content") return "content";
  if (!isRecord(item)) return "data";
  if (place === "list") return "value";

  return place === "value" || place === "body" ? "item" : place;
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
  isMessage,
}: {
  key: string;
  value: unknown;
  isMessage: boolean;
}): boolean {
  return key === "role" ? isMessage : key === "type" && (isMessage || SHAPE_TYPES.has(value));
}

/** A record with its known safe fields left; one with none is hidden whole, as keys can be data. */
function showKnownInRecord(record: JsonRecord, walk: Walk): unknown {
  const { placeholder, depth, place } = walk;
  const isMessage = isMessageAt({ record, place });
  const hasToolPointer = pointsToTool(record);
  const isKnownTurn =
    isToolResult(record) ||
    isToolCall(record) ||
    (hasToolPointer && (isMessage || place === "content"));
  if (isKnownTurn) {
    return keepIdentityOnly({ value: record, placeholder, depth, isUnderCallKey: false });
  }
  // In a shape not known here, all that stands beside a call's id or a tool's name can be data.
  if (hasToolPointer) return hiddenRecord(record, walk);
  const shown: JsonRecord = {};
  let holdsKnown = isMessage;
  for (const [key, item] of Object.entries(record)) {
    if (isShapeField({ key, value: item, isMessage })) {
      shown[key] = item;
      continue;
    }
    shown[key] = TOOL_CALL_KEYS.has(key)
      ? keepIdentityOnly({ value: item, placeholder, depth: depth + 1, isUnderCallKey: true })
      : showKnown(item, {
          placeholder,
          depth: depth + 1,
          place: placeOfField({ key, record, isMessage, place }),
        });
    holdsKnown ||= shown[key] != null && shown[key] !== placeholder;
  }

  return holdsKnown ? shown : hiddenRecord(record, walk);
}

function showKnownInArray(items: readonly unknown[], { placeholder, depth, place }: Walk): unknown {
  const shown = items.map((item) =>
    showKnown(item, { placeholder, depth: depth + 1, place: placeOfItem({ item, place }) }),
  );
  if (shown.every((item) => item === placeholder)) return placeholder;
  if (place === "content") return shown;

  // Beside messages a hidden one is still a message, so the conversation keeps its shape.
  return shown.map((item) =>
    item === placeholder ? { role: "unknown", content: placeholder } : item,
  );
}

/** An empty list or record, which has nothing to hide. */
function isEmpty(value: unknown): boolean {
  if (Array.isArray(value)) return value.length === 0;

  return isRecord(value) && Object.keys(value).length === 0;
}

function showKnown(value: unknown, walk: Walk): unknown {
  if (value == null || isEmpty(value)) return value;
  if (walk.place === "data" || walk.depth > MAX_DEPTH) return walk.placeholder;
  if (typeof value === "string") return showKnownInString(value, walk);
  if (walk.place === "words") return walk.placeholder;
  if (Array.isArray(value)) return showKnownInArray(value, walk);

  return isRecord(value) ? showKnownInRecord(value, walk) : walk.placeholder;
}

/**
 * A captured value with only what is known safe left: the plain text of `place` and of the messages
 * on a path of {@link MESSAGE_PATHS}, and a known tool turn's name and id beside them. Any other
 * field, role, JSON, tag or `[label]` line reads `placeholder`, at any depth and inside strings.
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
