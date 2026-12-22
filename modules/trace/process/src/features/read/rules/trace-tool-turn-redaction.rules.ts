import { parsePythonInsideJson } from "@langwatch/trace-contract";

/** Keys naming a tool turn rather than carrying its arguments or result; kept when primitive. */
const TOOL_IDENTITY_KEYS: ReadonlySet<string> = new Set([
  "type",
  "content_type",
  "$type",
  "role",
  "id",
  "index",
  "name",
  "tool",
  "tool_name",
  "function_name",
  "plugin_name",
  "call_id",
  "tool_call_id",
  "tool_use_id",
  "tool_id",
  "toolCallId",
  "toolUseId",
  "toolName",
  "exception.type",
]);

/** The fields naming a record's shape: Semantic Kernel spells it `content_type` or `$type`. */
const TOOL_SHAPE_KEYS: readonly string[] = ["type", "content_type", "$type"];

/** Keys whose presence makes a record a tool turn: it answers or names one call. */
const TOOL_TURN_LINK_KEYS: readonly string[] = [
  "tool_call_id",
  "tool_use_id",
  "toolCallId",
  "toolUseId",
];

/** A call's arguments or answer, as a record naming its call spells them. */
const CALL_PAYLOAD_KEYS: readonly string[] = [
  "content",
  "output",
  "result",
  "arguments",
  "args",
  "is_error",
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

/** A call id as the model providers mint them. */
const PROVIDER_CALL_ID = /^(call|fc|toolu|tooluse)[_-]/i;

/**
 * Message keys holding tool calls or results in any provider's shape (`tool_calls`, `toolUse`,
 * `function_call_arguments_json`, `functionResponse`, Gemini's `executableCode`, the Claude Agent
 * SDK's `ToolUseBlock`, ...).
 */
const TOOL_TURN_KEY =
  /^((invalid_)?(tool|function)_?(calls?|results?|responses?|invocations?|uses?)(_\w+|block)?|executable_?code|code_?execution_?result)$/i;

/** Keys holding a request's tool definitions, Pydantic AI's `function_tools` among them. */
const TOOL_DEFINITION_KEY =
  /^((function_|output_|builtin_)?tools|functions|function_?declarations)$/i;

/**
 * OpenTelemetry's `gen_ai.tool.definitions`, flat or with `tool` as its parent once unflattened:
 * matched by its path, since a bare `definitions` key is also JSON Schema's.
 */
const TOOL_DEFINITIONS_ATTRIBUTE = /(^|\.)tool\.definitions$/;
const TOOL_PARENT_KEY = /(^|\.)(tool|function)$/i;

/** A dotted path to a tool's arguments, output or schema: `tool.parameters`. */
const TOOL_PAYLOAD_PATH =
  /(^|\.)(tool|function)(\.call)?\.(inputs?|outputs?|args|arguments|parameters|results?|responses?|json_schema)(\.|$)/i;

/** LangChain's agent steps: a list of `[action, observation]` pairs. */
const INTERMEDIATE_STEPS_KEY = /^intermediate_?steps$/i;

/**
 * Keys whose whole value is a tool's arguments or output (CrewAI's `tool_input`, LlamaIndex's
 * `tool_kwargs`, DSPy's `tool_args_0` and `next_tool_args`): hidden whole, so an argument named
 * `name` or `id` is not kept as identity.
 */
const TOOL_ARGUMENT_KEY =
  /^(next_)?(tool|function)_?((call|use|invocation)_?)?(inputs?|outputs?|args|kwargs|arguments|parameters)(_json|_\d+)?$/i;

/** DSPy's ReAct result, flat or flattened: a tool's only beside the `tool_name` of its step. */
const STEP_OBSERVATION_KEY = /^((?:.*?\.)?)observation_(\d+)(?:\.|$)/;

/** Keys holding a tool's result: `tool_result`, `toolUseResult`, `function_response`. */
const TOOL_RESULT_KEY =
  /^(tool|function)_?((call|use|invocation)_?)?(results?|responses?)(_\w+)?$/i;

/** Gemini's answer, whose envelope is `{ name, response }` with no call id. */
const FUNCTION_RESPONSE_KEY = /^function_?responses?$/i;

/** Keys naming the call a result answers; a payload field must sit beside them to count. */
const RESULT_NAMING_KEYS: readonly string[] = ["call_id", "tool_name", "toolName", "function_name"];

/** LangChain's structured-chat input: the prefix finds the `action` beside a flattened one. */
const ACTION_INPUT_KEY = /^((?:.*?\.)?)action_input(?:\.|$)/;

/** The structured-chat action that answers the user instead of calling a tool. */
const FINAL_ANSWER_ACTION = /^\s*final answer\s*$/i;

/** A key, flat or flattened (`crewai.task.tool_input`), naming a tool's arguments or output. */
function isToolArgumentKey(key: string): boolean {
  return (
    TOOL_PAYLOAD_PATH.test(key) || key.split(".").some((segment) => TOOL_ARGUMENT_KEY.test(segment))
  );
}

/** A key whose value carries tool calls, results or definitions. */
function isToolContentKey(key: string): boolean {
  return TOOL_TURN_KEY.test(key) || TOOL_RESULT_KEY.test(key) || TOOL_DEFINITION_KEY.test(key);
}

/** A content part `type` naming a tool call or result: `tool_use`, `mcp_call`, `input_json`. */
const TOOL_PART_TYPE =
  /(^|[_-])(tools?|function|mcp)([_-]|$)|_call(_output)?$|input_json|^executable_?code$|^code_?execution_?result$/i;
/** Written as one word: `toolCall`, AutoGen's `ToolCallRequestEvent`, `FunctionResultContent`. */
const JOINED_TOOL_PART_TYPE = /^(tool|function)(call|execution|result|use|response|invocation)/i;

/** A role with `tool` as a whole word (`tool-call`, `toolResult`), so not "Tooling engineer". */
const TOOL_ROLE = /(?:(?<![a-zA-Z])tool|Tool)s?(?![a-z])|(?<![A-Z])TOOLS?(?![A-Z])/;

/** AutoGen messages whose `content` lists calls or results, each with a name and an id to keep. */
const CALL_LIST_TYPE = /^(ToolCall(Request|Execution)Event|FunctionExecutionResultMessage)$/i;

/** An event that records a tool call: `tool.output`, `gen_ai.tool.message`, `ai.toolCall`. */
const TOOL_EVENT_NAME =
  /(^|[._-])(tools?([._-]|$)|(tool|function)[._-]?(calls?|results?|use|output|response))/i;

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
 * Spellings prose may quote ("tool_use", "call_id"): they mark a tool turn only in a string that
 * looks serialised ({@link mayBeSerialised}) but cannot be parsed.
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
    TOOL_SHAPE_KEYS.some((key) => isToolPartType(record[key])) ||
    TOOL_TURN_LINK_KEYS.some((key) => key in record)
  );
}

/** Whether a `call_id` names a tool's call. `has` looks up a field beside it. */
function isToolCallAnswer({
  callId,
  has,
}: {
  callId: unknown;
  has: (field: string) => boolean;
}): boolean {
  const isToolSignalled =
    CALL_SIGNAL_KEYS.some(has) || (typeof callId === "string" && PROVIDER_CALL_ID.test(callId));

  return isToolSignalled && CALL_PAYLOAD_KEYS.some(has);
}

/** A record of no declared shape that still reads as one call, its answer or LangChain's action. */
function isUntypedToolTurn(record: JsonRecord): boolean {
  const has = (field: string): boolean => field in record;

  return (
    (has("call_id") && isToolCallAnswer({ callId: record.call_id, has })) ||
    (has("tool") && has("tool_input")) ||
    (has("id") && has("name") && has("arguments"))
  );
}

/** The Claude Agent SDK's tool call, which names no type; elsewhere those keys mean anything. */
function isUntypedToolBlock(value: unknown): value is JsonRecord {
  return isRecord(value) && "id" in value && "name" in value && "input" in value;
}

/** Whether an event's name says it records a tool call. */
function isToolEventName(name: string): boolean {
  return TOOL_EVENT_NAME.test(name);
}

/**
 * Whether what a result key holds wraps the result (`{ tool_use_id, content }`) rather than being
 * it: a customer record's own `name` and `id` are result data. `has` looks up a field beside it.
 */
function isToolResultEnvelope({
  key,
  has,
}: {
  key: string;
  has: (field: string) => boolean;
}): boolean {
  return (
    TOOL_TURN_LINK_KEYS.some(has) ||
    (RESULT_NAMING_KEYS.some(has) && CALL_PAYLOAD_KEYS.some(has)) ||
    (FUNCTION_RESPONSE_KEY.test(key) && has("name") && has("response"))
  );
}

/** What a tool-call, result or definition key holds: a bare result is hidden whole. */
function hideToolContent({
  key,
  value,
  placeholder,
  depth,
}: {
  key: string;
  value: unknown;
  placeholder: string;
  depth: number;
}): unknown {
  if (!TOOL_RESULT_KEY.test(key)) return keepIdentityOnly(value, placeholder, depth);
  const isEnvelope = (item: unknown): boolean =>
    isRecord(item) && isToolResultEnvelope({ key, has: (field) => field in item });
  if (Array.isArray(value) && value.some(isEnvelope)) {
    return value.map((item: unknown) =>
      isEnvelope(item) ? keepIdentityOnly(item, placeholder, depth + 1) : placeholder,
    );
  }

  return isEnvelope(value) ? keepIdentityOnly(value, placeholder, depth) : placeholder;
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
  const listsCalls = typeof value.type === "string" && CALL_LIST_TYPE.test(value.type);

  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => {
      const wrapsCalls = isToolWrapperKey(key) || (listsCalls && key === "content");

      return [key, keepFieldIdentity({ key, item, wrapsCalls, placeholder, depth })];
    }),
  );
}

/** One field of a tool turn: its identity stays, a wrapped call is opened, the rest is hidden. */
function keepFieldIdentity({
  key,
  item,
  wrapsCalls,
  placeholder,
  depth,
}: {
  key: string;
  item: unknown;
  wrapsCalls: boolean;
  placeholder: string;
  depth: number;
}): unknown {
  if (item == null || (TOOL_IDENTITY_KEYS.has(key) && isPrimitive(item))) return item;
  const isNested = isRecord(item) || Array.isArray(item);
  if (!isNested || !wrapsCalls || isToolArgumentKey(key)) return placeholder;

  return hideToolContent({ key, value: item, placeholder, depth: depth + 1 });
}

/** A record that is itself a tool turn (a `gen_ai.tool.*` event), all but its identity hidden. */
export function hideToolTurnWhole(record: JsonRecord, placeholder: string): JsonRecord {
  return keepIdentityOnly(record, placeholder) as JsonRecord;
}

/** Prefixes of flattened tool turns (`a.0.type = "tool_call"`, `a.1.role = "tool"`) in a record. */
function flatToolTurnPrefixes(record: JsonRecord): ReadonlySet<string> {
  const prefixes = new Set<string>();
  for (const [key, item] of Object.entries(record)) {
    const dot = key.lastIndexOf(".");
    if (dot < 0) continue;
    const prefix = key.slice(0, dot);
    const has = (field: string): boolean => `${prefix}.${field}` in record;
    if (marksFlatToolTurn({ field: key.slice(dot + 1), item, has })) prefixes.add(prefix);
  }

  return prefixes;
}

/** Whether one flattened field makes the record it belongs to a tool turn. */
function marksFlatToolTurn({
  field,
  item,
  has,
}: {
  field: string;
  item: unknown;
  has: (field: string) => boolean;
}): boolean {
  if (TOOL_TURN_LINK_KEYS.includes(field)) return true;
  if (TOOL_SHAPE_KEYS.includes(field)) return isToolPartType(item);
  if (field === "role") return isToolResultRole(item);
  if (field === "call_id") return isToolCallAnswer({ callId: item, has });

  return field === "tool_input" && has("tool");
}

/**
 * Whether a flattened key (`llm.output_messages.0.message.tool_calls.0.function.arguments`)
 * carries a tool turn's arguments or result: under a flattened tool turn or a tool-call segment.
 */
function isFlatToolTurnKey(key: string, prefixes: ReadonlySet<string>): boolean {
  return flatToolTail(key, prefixes).kind === "tool";
}

type FlatToolTail = { kind: "none" } | { kind: "tool"; segments: string[] };

/** Where a flattened key sits: below a tool turn (with the segments under it) or elsewhere. */
function flatToolTail(key: string, prefixes: ReadonlySet<string>): FlatToolTail {
  if (!key.includes(".")) return { kind: "none" };
  const segments = key.split(".");
  const toolSegment = segments.findLastIndex((segment) => isToolContentKey(segment));
  if (toolSegment >= 0) return { kind: "tool", segments: segments.slice(toolSegment + 1) };
  if (prefixes.size === 0) return { kind: "none" };
  // Outermost first, so a turn nested in a result cannot make part of that result an identity.
  for (let dot = key.indexOf("."); dot >= 0; dot = key.indexOf(".", dot + 1)) {
    if (prefixes.has(key.slice(0, dot))) {
      return { kind: "tool", segments: key.slice(dot + 1).split(".") };
    }
  }

  return { kind: "none" };
}

/** Whether a flattened key is a field of a result itself (`tool_result.name`), not its envelope. */
function isInsideFlatResult({ key, record }: { key: string; record: JsonRecord }): boolean {
  const segments = key.split(".");
  const resultAt = segments.findIndex((segment) => TOOL_RESULT_KEY.test(segment));
  if (resultAt < 0) return false;
  const isDirectField = segments.slice(resultAt + 1, -1).every((segment) => /^\d+$/.test(segment));
  const parent = segments.slice(0, -1).join(".");

  return !(
    isDirectField &&
    isToolResultEnvelope({
      key: segments[resultAt] ?? "",
      has: (field) => `${parent}.${field}` in record,
    })
  );
}

/**
 * Whether a flattened key names a tool turn (`...tool_calls.0.function.name`) rather than a field
 * inside its arguments or result (`...function.arguments.name`), which is hidden.
 */
function isFlatToolIdentity({
  key,
  prefixes,
  record,
}: {
  key: string;
  prefixes: ReadonlySet<string>;
  record: JsonRecord;
}): boolean {
  if (isInsideFlatResult({ key, record })) return false;
  const tail = flatToolTail(key, prefixes);
  if (tail.kind === "none") return TOOL_IDENTITY_KEYS.has(key.slice(key.lastIndexOf(".") + 1));
  const last = tail.segments.at(-1);
  if (last === undefined || !TOOL_IDENTITY_KEYS.has(last)) return false;

  return tail.segments
    .slice(0, -1)
    .every((segment) => /^\d+$/.test(segment) || segment === "function");
}

/** Tool definitions, serialised or not, with all but each definition's identity hidden. */
function keepDefinitionNames(value: unknown, placeholder: string): unknown {
  if (typeof value !== "string") return keepIdentityOnly(value, placeholder);
  const parsed = parseSerialised(value);

  return typeof parsed === "object" && parsed !== null
    ? JSON.stringify(keepIdentityOnly(parsed, placeholder))
    : placeholder;
}

/** Agent steps with each action's tool name kept; the observation is a result, hidden whole. */
function hideIntermediateSteps(steps: unknown, placeholder: string): unknown {
  if (typeof steps === "string") {
    const parsed = parseSerialised(steps);

    return Array.isArray(parsed)
      ? JSON.stringify(hideIntermediateSteps(parsed, placeholder))
      : placeholder;
  }
  if (!Array.isArray(steps)) return placeholder;

  return steps.map((step: unknown) =>
    Array.isArray(step)
      ? step.map((part: unknown, index) =>
          index === 0 ? keepIdentityOnly(part, placeholder) : placeholder,
        )
      : placeholder,
  );
}

/** A `tool` or `function` record's arguments, output and definitions hidden, its names kept. */
function hideNestedToolPayload({
  path,
  record,
  placeholder,
}: {
  path: string;
  record: JsonRecord;
  placeholder: string;
}): JsonRecord {
  return Object.fromEntries(
    Object.entries(record).map(([key, item]) => {
      const childPath = `${path}.${key}`;
      if (item == null) return [key, item];
      if (TOOL_DEFINITIONS_ATTRIBUTE.test(childPath)) {
        return [key, keepDefinitionNames(item, placeholder)];
      }
      if (TOOL_PAYLOAD_PATH.test(childPath)) return [key, placeholder];
      if (key === "call" && isRecord(item)) {
        return [key, hideNestedToolPayload({ path: childPath, record: item, placeholder })];
      }

      return [key, item];
    }),
  );
}

/** A field's value with its tool arguments, outputs or definitions hidden; undefined if none. */
function hideToolPayloadField(key: string, item: unknown, placeholder: string): unknown {
  if (isToolArgumentKey(key)) return placeholder;
  if (TOOL_DEFINITIONS_ATTRIBUTE.test(key)) return keepDefinitionNames(item, placeholder);
  const segments = key.split(".");
  if (INTERMEDIATE_STEPS_KEY.test(segments.at(-1) ?? "")) {
    return hideIntermediateSteps(item, placeholder);
  }
  if (segments.some((segment) => INTERMEDIATE_STEPS_KEY.test(segment))) return placeholder;
  if (TOOL_PARENT_KEY.test(key) && isRecord(item)) {
    return hideNestedToolPayload({ path: key, record: item, placeholder });
  }

  return undefined;
}

/** Whether a key is the input of the tool named by the `action` beside it, not a final answer. */
function isToolActionInput({ key, record }: { key: string; record: JsonRecord }): boolean {
  const match = ACTION_INPUT_KEY.exec(key);
  if (!match) return false;
  const action = record[`${match[1] ?? ""}action`];
  if (action == null) return false;

  return typeof action !== "string" || !FINAL_ANSWER_ACTION.test(action);
}

/** Whether a key is the observation of a DSPy step whose tool is named beside it. */
function isStepObservation({ key, record }: { key: string; record: JsonRecord }): boolean {
  const match = STEP_OBSERVATION_KEY.exec(key);

  return match !== null && `${match[1] ?? ""}tool_name_${match[2] ?? ""}` in record;
}

/**
 * One message, content part or attribute map with its tool arguments and results replaced. An
 * attribute map is never judged by its loose keys: a voice agent's span has a `call_id` too.
 */
function hideToolFields({
  record,
  placeholder,
  isAttributeMap,
}: {
  record: JsonRecord;
  placeholder: string;
  isAttributeMap: boolean;
}): JsonRecord {
  if (isToolTurnRecord(record) || (!isAttributeMap && isUntypedToolTurn(record))) {
    return hideToolTurnWhole(record, placeholder);
  }
  const prefixes = flatToolTurnPrefixes(record);

  return Object.fromEntries(
    Object.entries(record).map(([key, item]) => [
      key,
      item == null ? item : hideToolField({ key, item, record, prefixes, placeholder }),
    ]),
  );
}

/** One field of a record that is not itself a tool turn, with what it holds of one hidden. */
function hideToolField({
  key,
  item,
  record,
  prefixes,
  placeholder,
}: {
  key: string;
  item: unknown;
  record: JsonRecord;
  prefixes: ReadonlySet<string>;
  placeholder: string;
}): unknown {
  if (isToolActionInput({ key, record }) || isStepObservation({ key, record })) return placeholder;
  const payload = hideToolPayloadField(key, item, placeholder);
  if (payload !== undefined) return payload;
  if (isFlatToolIdentity({ key, prefixes, record }) && isPrimitive(item)) return item;
  if (isToolContentKey(key)) return hideToolContent({ key, value: item, placeholder, depth: 0 });

  return isFlatToolTurnKey(key, prefixes) ? placeholder : item;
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
    return parsePythonInsideJson({ value }).value;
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

/** What every step of one walk over a captured value carries. */
interface Walk {
  placeholder: string;
  depth: number;
  /** The value is a message's `content`, whose untyped blocks can be calls. */
  isContent: boolean;
}

/**
 * A serialised value with its tool turns hidden, re-encoded only when something changed. A
 * string we cannot parse that still names a tool turn is hidden whole: fail-closed.
 */
function hideToolTurnsInString(value: string, walk: Walk): string {
  const { placeholder } = walk;
  // Every hidden field is walked again, and a placeholder opening with `[` is costly to parse.
  if (value === placeholder) return value;
  if (!mayBeSerialised(value)) return hideToolTurnsInText(value, placeholder);
  const inner = { ...walk, depth: walk.depth + 1 };
  const parsed = parseSerialised(value);
  if (typeof parsed === "string" && parsed !== value) {
    const hidden = hideToolTurnsInString(parsed, inner);
    return hidden === parsed ? value : JSON.stringify(hidden);
  }
  if (typeof parsed !== "object" || parsed === null) {
    return printedTurnAt(value, true) >= 0 ? placeholder : hideToolTurnsInText(value, placeholder);
  }
  const hidden = JSON.stringify(hideToolTurnsAt(parsed, inner));

  return hidden === JSON.stringify(parsed) ? value : hidden;
}

function hideToolTurnsAt(value: unknown, walk: Walk): unknown {
  const { placeholder, depth, isContent } = walk;
  if (depth > MAX_DEPTH) return placeholder;
  if (typeof value === "string") return hideToolTurnsInString(value, walk);
  if (Array.isArray(value)) {
    return value.map((item: unknown) =>
      isContent && isUntypedToolBlock(item)
        ? hideToolTurnWhole(item, placeholder)
        : hideToolTurnsAt(item, { placeholder, depth: depth + 1, isContent: false }),
    );
  }
  if (!isRecord(value)) return value;

  return hideToolTurnsInRecord({ record: value, placeholder, depth, isAttributeMap: false });
}

function hideToolTurnsInRecord({
  record,
  placeholder,
  depth,
  isAttributeMap,
}: {
  record: JsonRecord;
  placeholder: string;
  depth: number;
  isAttributeMap: boolean;
}): JsonRecord {
  return Object.fromEntries(
    Object.entries(hideToolFields({ record, placeholder, isAttributeMap })).map(([key, item]) => [
      key,
      hideToolTurnsAt(item, {
        placeholder,
        depth: depth + 1,
        isContent: key === "content" || key.endsWith(".content"),
      }),
    ]),
  );
}

/**
 * A captured value with every tool-call argument and tool result inside its conversations
 * replaced by `placeholder`: tool-role messages, tool content parts and tool-call keys, at any
 * depth and inside JSON strings. Only a tool turn's identity keys and other content stay.
 */
export function hideToolTurns(value: unknown, placeholder: string): unknown {
  return hideToolTurnsAt(value, { placeholder, depth: 0, isContent: false });
}

/** A span's, log record's or trace's attributes, or none, with the tool turns in them hidden. */
export function hideAttributeToolTurns<T extends JsonRecord | null | undefined>(
  attributes: T,
  placeholder: string,
): T {
  if (!attributes) return attributes;

  return hideToolTurnsInRecord({
    record: attributes,
    placeholder,
    depth: 0,
    isAttributeMap: true,
  }) as T;
}

/**
 * One span event with its tool turns hidden. An event of a tool call (`whole`) or named as one is
 * hidden but for its identity, and so is an exception: a caller repeats its tool's error text.
 */
export function hideEventToolTurns<
  E extends { name?: string; attributes?: Record<string, unknown> },
>({ event, placeholder, whole }: { event: E; placeholder: string; whole: boolean }): E {
  if (!event.attributes) return event;
  const name = event.name ?? "";
  const attributes =
    whole || name.startsWith("exception") || isToolEventName(name)
      ? hideToolTurnWhole(event.attributes, placeholder)
      : (hideToolTurns(event.attributes, placeholder) as Record<string, unknown>);

  return { ...event, attributes };
}
