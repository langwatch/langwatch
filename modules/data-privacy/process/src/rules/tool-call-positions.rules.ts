/**
 * Where a span holds a tool's arguments and results, decided by where a value sits and never by
 * what it looks like. Spec: modules/data-privacy/specs/span-content-drop.feature
 */
import { CODEX_EXEC_SCOPE, isCodexScope } from "@langwatch/coding-agent-contract";
import { CONTENT_KEY_CATALOG, type ToolCallReading } from "@langwatch/data-privacy-contract";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import {
  canonicaliseSpanAttributes,
  orderedSpanCanonicalisers,
} from "@langwatch/span-normalisation";

/** The kind of step a span is, as trace canonicalisation types it when it is stored. */
export type StepKind = "tool" | "model" | "other";

const CANONICALISERS = orderedSpanCanonicalisers({
  codexScopes: { isCodexScope, execScope: CODEX_EXEC_SCOPE },
});

const SPAN_TYPE_KEY = "langwatch.span.type";

/** Attributes a convention defines as a model's messages, wherever the step sits. */
const MESSAGE_ATTRIBUTES: ReadonlySet<string> = new Set([
  "gen_ai.input.messages",
  "gen_ai.output.messages",
  "gen_ai.prompt",
  "gen_ai.completion",
  "llm.input_messages",
  "llm.output_messages",
  "ai.prompt",
  "ai.prompt.messages",
  "pydantic_ai.all_messages",
]);

/** A step's own input and output; on a model step they are its request and answer. */
const STEP_CONTENT_KEYS: ReadonlySet<string> = new Set([
  ...CONTENT_KEY_CATALOG.input,
  ...CONTENT_KEY_CATALOG.output,
]);

/** Attributes that name a tool's arguments or result outright, beyond the tools category's own. */
const TOOL_VALUE_KEYS: readonly string[] = [
  "ai.toolCall.result",
  "ai.response.toolCalls",
  "gcp.vertex.agent.tool_call_args",
  "gcp.vertex.agent.tool_response",
];

const TOOL_MESSAGE_EVENT = "gen_ai.tool.message";

/** OpenTelemetry's message events, and the keys that hold a message's content in them. */
const MESSAGE_EVENTS: ReadonlySet<string> = new Set([
  "gen_ai.system.message",
  "gen_ai.user.message",
  "gen_ai.assistant.message",
  TOOL_MESSAGE_EVENT,
  "gen_ai.choice",
]);
/** A message event's text, whose JSON is a person's text unless it is a list of parts. */
const MESSAGE_EVENT_TEXT_KEY = "content";
const MESSAGE_EVENT_CONTENT_KEYS: ReadonlySet<string> = new Set([
  MESSAGE_EVENT_TEXT_KEY,
  "message",
  "gen_ai.event.content",
]);
const MESSAGE_EVENT_TOOL_CALLS_KEY = "tool_calls";

const STEP_KINDS: ReadonlyMap<string, StepKind> = new Map([
  ["tool", "tool"],
  ["llm", "model"],
]);

/** An OTLP value as canonicalisation reads it; lists and objects never type a span. */
function plainValueOf(value: OtlpSpan["attributes"][number]["value"]): unknown {
  return value?.stringValue ?? value?.boolValue ?? value?.doubleValue ?? value?.intValue;
}

function plainAttributesOf(attributes: OtlpSpan["attributes"]): Record<string, unknown> {
  return Object.fromEntries(attributes.map(({ key, value }) => [key, plainValueOf(value)]));
}

/**
 * The kind of step a span is, read before anything is removed. Typed by the same canonicalisers
 * that later store `langwatch.span.type`, so the drop and the stored trace agree.
 */
export function stepKindOf(span: OtlpSpan): StepKind {
  const { attributes } = canonicaliseSpanAttributes({
    canonicalisers: CANONICALISERS,
    spanAttributes: plainAttributesOf(span.attributes),
    events: span.events.map((event) => ({
      name: event.name,
      timeUnixMs: 0,
      attributes: plainAttributesOf(event.attributes),
    })),
    span: {
      name: span.name,
      kind: span.kind ?? null,
      instrumentationScope: { name: "" },
      statusMessage: null,
      statusCode: null,
      parentSpanId: span.parentSpanId ?? null,
    },
  });
  const type = attributes[SPAN_TYPE_KEY];

  return (typeof type === "string" && STEP_KINDS.get(type)) || "other";
}

/** The attribute keys removed whole when tool calls are dropped, on a step of this kind. */
export function toolKeysOf(step: StepKind): ReadonlySet<string> {
  const keys = new Set([...CONTENT_KEY_CATALOG.tools, ...TOOL_VALUE_KEYS]);
  if (step === "tool") for (const key of STEP_CONTENT_KEYS) keys.add(key);

  return keys;
}

/**
 * Whether a list spelled out one attribute at a time is a conversation: a message attribute by
 * convention, or any step's input or output, where a turn names its role in its own attribute.
 */
export function isNumberedMessageRoot(key: string): boolean {
  return MESSAGE_ATTRIBUTES.has(key) || STEP_CONTENT_KEYS.has(key);
}

/**
 * How an attribute is read for tool parts: a model's payload under a message attribute or a
 * model step's input and output; under any other input or output, only a list that is declared a
 * conversation or made wholly of chat messages; under a key no convention names, not at all.
 */
export function toolCallReadingOf({
  key,
  step,
}: {
  key: string;
  step: StepKind;
}): ToolCallReading | "unread" {
  if (MESSAGE_ATTRIBUTES.has(key)) return "payload";
  if (!STEP_CONTENT_KEYS.has(key)) return "unread";

  return step === "model" ? "payload" : "declared";
}

/** Whether an event key holds a tool's content: a tool message's, or any on a tool step. */
export function isToolEventKey({
  eventName,
  key,
  step,
}: {
  eventName: string;
  key: string;
  step: StepKind;
}): boolean {
  if (!MESSAGE_EVENTS.has(eventName)) return false;
  if (key === MESSAGE_EVENT_TOOL_CALLS_KEY) return true;
  if (!MESSAGE_EVENT_CONTENT_KEYS.has(key)) return false;

  return eventName === TOOL_MESSAGE_EVENT || step === "tool";
}

/** How an event attribute is read: a message event's text by its parts, its message as one. */
export function eventReadingOf({
  eventName,
  key,
  step,
}: {
  eventName: string;
  key: string;
  step: StepKind;
}): ToolCallReading | "unread" {
  if (!MESSAGE_EVENTS.has(eventName) || !MESSAGE_EVENT_CONTENT_KEYS.has(key)) {
    return toolCallReadingOf({ key, step });
  }

  return key === MESSAGE_EVENT_TEXT_KEY ? "parts" : "message";
}
