/**
 * Which spans are tool steps, and which attributes hold a tool's content on them.
 * Read by the ingestion drop when a project drops the tools category.
 * Spec: modules/data-privacy/specs/span-content-drop.feature
 */
import { CONTENT_KEY_CATALOG } from "@langwatch/data-privacy-contract";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";

/** A set of attribute keys: exact names, and namespaces matched by prefix. */
type KeyRule = Readonly<{ keys: ReadonlySet<string>; prefixes: readonly string[] }>;

/** Keys that hold a tool's arguments or result whatever kind of span carries them. */
const TOOL_CONTENT: KeyRule = {
  keys: new Set([
    "ai.toolCall.result",
    "ai.response.toolCalls",
    "full_command",
    "gcp.vertex.agent.tool_call_args",
    "gcp.vertex.agent.tool_response",
    "gen_ai.tool.arguments",
    "gen_ai.tool.result",
    "mastra.tool_call.input",
    "mastra.tool_call.output",
    "mastra.mcp_tool_call.input",
    "mastra.mcp_tool_call.output",
    "tool.parameters",
    "tool.result",
    "tool_arguments",
    "tool_response",
  ]),
  prefixes: ["tool.parameters.", "github.copilot.tool.parameters."],
};

/** Keys that hold a step's input or output, which on a tool step is the tool's content. */
const TOOL_SPAN_CONTENT: KeyRule = {
  keys: new Set([
    ...CONTENT_KEY_CATALOG.input,
    ...CONTENT_KEY_CATALOG.output,
    "file_path",
    "langwatch.params",
    "mastra.output",
  ]),
  prefixes: ["llm.input_messages.", "llm.output_messages.", "gen_ai.prompt.", "gen_ai.completion."],
};

/** Names a prompt template, so it is an identifier although its namespace holds content. */
const PROMPT_NAME_KEY = "gen_ai.prompt.name";

/** Outside the drop catalog, yet its conversation still carries tool parts. */
const PYDANTIC_AI_HISTORY_KEY = "pydantic_ai.all_messages";

const TOOL_MESSAGE_EVENT = "gen_ai.tool.message";

/** Message events that on a tool step carry its arguments or its result. */
const MESSAGE_EVENTS: ReadonlySet<string> = new Set([
  TOOL_MESSAGE_EVENT,
  "gen_ai.system.message",
  "gen_ai.user.message",
  "gen_ai.assistant.message",
  "gen_ai.choice",
]);

/** The content keys of a message event; its name, id and role are not among them. */
const MESSAGE_CONTENT_KEYS: ReadonlySet<string> = new Set([
  "content",
  "gen_ai.content",
  "gen_ai.event.content",
  "gen_ai.prompt.content",
  "message",
  "text",
]);

/** One message flattened into attributes: OpenInference's keys, then Traceloop's. */
const FLAT_MESSAGE_KEY =
  /^(llm\.(?:input|output)_messages\.\d+\.message|gen_ai\.(?:prompt|completion)\.\d+)\.(.+)$/;

/** The fields of a flattened message, or keys of a message event, that hold its tool calls. */
const FLAT_TOOL_CALL_FIELD =
  /^(?:tool_calls|function_call|function_call_name|function_call_arguments_json)(?:\.|$)/;

const FLAT_CONTENT_FIELD = /^contents?(?:\.|$)/;

/** The roles of a message that holds a tool's result. */
export const TOOL_ROLES: ReadonlySet<string> = new Set(["tool", "function"]);

/** Claude Code's record of a tool run, sent on the tool span or on its untyped execution child. */
const TOOL_OUTPUT_EVENT = "tool.output";

const TOOL_OUTPUT_CONTENT_KEYS: ReadonlySet<string> = new Set([
  "bash_command",
  "content",
  "diff",
  "file_path",
  "output",
]);

/** The span types trace canonicalisation accepts from any attribute that declares one. */
const SPAN_TYPES: ReadonlySet<string> = new Set([
  "span",
  "llm",
  "tool",
  "agent",
  "rag",
  "workflow",
  "component",
  "evaluation",
  "server",
  "client",
  "producer",
  "consumer",
]);

const EXPLICIT_TYPE_KEY = "langwatch.span.type";
const OPENINFERENCE_KIND_KEY = "openinference.span.kind";

/** Attributes that declare a type when the explicit one is absent, strongest first. */
const SPAN_TYPE_KEYS = [
  "type",
  "langwatch.type",
  "traceloop.span.kind",
  OPENINFERENCE_KIND_KEY,
] as const;

/** An explicit type outside SPAN_TYPES, such as `chain`: declared, and not a tool. */
const OTHER_TYPE = "other";

const MASTRA_TOOL_TYPES: ReadonlySet<string> = new Set(["tool_call", "mcp_tool_call"]);
const TOOL_OPERATIONS: ReadonlySet<string> = new Set(["execute_tool", "tool"]);
const TOOL_SPAN_NAMES: ReadonlySet<string> = new Set(["pi.harness.tool", "claude_code.tool"]);
const VERCEL_TOOL_CALL = "ai.toolCall";
const VERCEL_SCOPE = "ai";

/** The AI SDK's span names and the type each one is given, whatever type the span declares. */
const VERCEL_SPAN_NAME_TYPES: ReadonlyMap<string, string> = new Map([
  ["ai.generateText", "llm"],
  ["ai.streamText", "llm"],
  ["ai.generateObject", "llm"],
  ["ai.streamObject", "llm"],
  ["ai.generateText.doGenerate", "llm"],
  ["ai.streamText.doStream", "llm"],
  ["ai.generateObject.doGenerate", "llm"],
  ["ai.streamObject.doStream", "llm"],
  [VERCEL_TOOL_CALL, "tool"],
  ["ai.embed", "component"],
  ["ai.embedMany", "component"],
  ["ai.embed.doEmbed", "component"],
  ["ai.embedMany.doEmbed", "component"],
]);

/** Attributes that show a span came from the AI SDK when its scope does not. */
const VERCEL_KEYS = [
  "ai.model",
  "ai.prompt.messages",
  "ai.prompt",
  "ai.response",
  "ai.response.text",
  "ai.response.object",
  "ai.usage",
  "ai.usage.inputTokens",
  "ai.usage.cachedInputTokens",
  "ai.toolCall.name",
] as const;

const MASTRA_SCOPE_PREFIX = "@mastra/";
const MASTRA_TYPE_KEY = "mastra.span.type";

const STRANDS_SCOPES: ReadonlySet<string> = new Set([
  "strands.telemetry.tracer",
  "opentelemetry.instrumentation.strands",
]);

/** Attributes that show a span came from Strands when its scope does not. */
const STRANDS_NAMES = [
  ["system.name", "strands-agents"],
  ["service.name", "strands-agents"],
] as const;

const STRANDS_OPERATION_TYPES: ReadonlyMap<string, string> = new Map([
  ["chat", "llm"],
  ["execute_tool", "tool"],
  ["invoke_agent", "agent"],
]);

type SpanSignals = ReadonlyMap<string, string>;

/** What types a span: its name, its instrumentation scope's name and its attributes. */
type SpanIdentity = Readonly<{ name: string; scopeName: string; signals: SpanSignals }>;

/**
 * Whether a span is a tool step, in the order trace canonicalisation types spans:
 * a declared type wins, and only an undeclared span is typed by its other signals.
 */
export function isToolSpan({
  span,
  scopeName,
}: {
  span: Pick<OtlpSpan, "name" | "attributes">;
  scopeName: string;
}): boolean {
  const signals: SpanSignals = new Map(
    span.attributes.map((attr) => [attr.key, attr.value?.stringValue ?? ""]),
  );
  const declared = declaredSpanType({ name: span.name, scopeName, signals });

  return declared === "" ? hasToolSignal({ name: span.name, signals }) : declared === "tool";
}

/** Whether an attribute holds a tool's content on this span, or on the named event of it. */
export function isToolContentKey({
  key,
  onToolSpan,
  eventName = "",
}: {
  key: string;
  onToolSpan: boolean;
  eventName?: string;
}): boolean {
  if (key === PROMPT_NAME_KEY) return false;
  if (matchesRule(key, TOOL_CONTENT)) return true;
  if (MESSAGE_EVENTS.has(eventName) && FLAT_TOOL_CALL_FIELD.test(key)) return true;
  if (eventName === TOOL_OUTPUT_EVENT && TOOL_OUTPUT_CONTENT_KEYS.has(key)) return true;
  if (onToolSpan && matchesRule(key, TOOL_SPAN_CONTENT)) return true;
  if (!MESSAGE_CONTENT_KEYS.has(key)) return false;

  return eventName === TOOL_MESSAGE_EVENT || (onToolSpan && MESSAGE_EVENTS.has(eventName));
}

/** Whether a key outside the chat-array keys holds messages that may carry tool content. */
export function isToolConversationKey({
  key,
  eventName,
}: {
  key: string;
  eventName: string;
}): boolean {
  if (key === PYDANTIC_AI_HISTORY_KEY) return true;

  return MESSAGE_EVENTS.has(eventName) && MESSAGE_CONTENT_KEYS.has(key);
}

/** The flattened messages of an attribute list whose role says they hold a tool's result. */
export function flatToolMessages(attributes: OtlpSpan["attributes"]): ReadonlySet<string> {
  return new Set(
    attributes
      .filter((attr) => TOOL_ROLES.has(attr.value?.stringValue ?? ""))
      .map((attr) => readFlatMessageKey(attr.key))
      .filter(({ field }) => field === "role")
      .map(({ message }) => message),
  );
}

/** Whether a flattened message attribute holds a tool call, or the content of a tool message. */
export function isFlatToolContentKey({
  key,
  toolMessages,
}: {
  key: string;
  toolMessages: ReadonlySet<string>;
}): boolean {
  const { message, field } = readFlatMessageKey(key);
  if (FLAT_TOOL_CALL_FIELD.test(field)) return true;

  return toolMessages.has(message) && FLAT_CONTENT_FIELD.test(field);
}

/** Splits a flattened key into its message and field, both "" for any other key. */
function readFlatMessageKey(key: string): { message: string; field: string } {
  const [, message = "", field = ""] = FLAT_MESSAGE_KEY.exec(key) ?? [];

  return { message, field };
}

function matchesRule(key: string, rule: KeyRule): boolean {
  return rule.keys.has(key) || rule.prefixes.some((prefix) => key.startsWith(prefix));
}

/**
 * The type the span declares, or "" for none. Canonicalisation lets Strands' operation and
 * the AI SDK's span name override an explicit type, but not a bare `type`.
 */
function declaredSpanType(identity: SpanIdentity): string {
  const { signals } = identity;
  const explicit = signals.get(EXPLICIT_TYPE_KEY);
  const bare = signals.get("type") ?? signals.get("langwatch.type") ?? "";
  if (explicit === undefined && SPAN_TYPES.has(bare)) return bare;

  const overriding = strandsSpanType(identity) || vercelSpanType(identity);
  if (overriding !== "") return overriding;
  if (explicit !== undefined) return explicitSpanType({ explicit, signals });

  const declarations = [
    ...SPAN_TYPE_KEYS.map((key) => acceptedSpanType(signals.get(key) ?? "")),
    mastraSpanType(identity),
  ];

  return declarations.find((type) => type !== "") ?? "";
}

/**
 * The type of a span carrying `langwatch.span.type`. Canonicalisation keeps even a value it
 * does not know, and lets only an OpenInference kind replace that one.
 */
function explicitSpanType({
  explicit,
  signals,
}: {
  explicit: string;
  signals: SpanSignals;
}): string {
  return (
    acceptedSpanType(explicit) ||
    acceptedSpanType(signals.get(OPENINFERENCE_KIND_KEY) ?? "") ||
    OTHER_TYPE
  );
}

function acceptedSpanType(value: string): string {
  const type = value.toLowerCase();

  return SPAN_TYPES.has(type) ? type : "";
}

function mastraSpanType({ scopeName, signals }: SpanIdentity): string {
  const isMastra = scopeName.startsWith(MASTRA_SCOPE_PREFIX) || signals.has(MASTRA_TYPE_KEY);
  if (!isMastra) return "";
  // Canonicalisation says `span` here; dropping the content is the safer reading.
  const isUntypedToolRun =
    !signals.has(MASTRA_TYPE_KEY) && signals.get("gen_ai.operation.name") === "execute_tool";
  if (isUntypedToolRun) return "";

  return MASTRA_TOOL_TYPES.has(signals.get(MASTRA_TYPE_KEY) ?? "") ? "tool" : "span";
}

function vercelSpanType({ name, scopeName, signals }: SpanIdentity): string {
  const isVercel = scopeName === VERCEL_SCOPE || VERCEL_KEYS.some((key) => signals.has(key));
  if (!isVercel) return "";

  return VERCEL_SPAN_NAME_TYPES.get(name) ?? "";
}

function strandsSpanType({ scopeName, signals }: SpanIdentity): string {
  const isStrands =
    STRANDS_SCOPES.has(scopeName) ||
    STRANDS_NAMES.some(([key, value]) => signals.get(key) === value);
  if (!isStrands) return "";

  return STRANDS_OPERATION_TYPES.get(signals.get("gen_ai.operation.name") ?? "") ?? "";
}

function hasToolSignal({ name, signals }: { name: string; signals: SpanSignals }): boolean {
  if (TOOL_SPAN_NAMES.has(name) || signals.has("ai.toolCall.name")) return true;
  if (signals.get("operation.name") === VERCEL_TOOL_CALL) return true;

  return TOOL_OPERATIONS.has(signals.get("gen_ai.operation.name") ?? "");
}
