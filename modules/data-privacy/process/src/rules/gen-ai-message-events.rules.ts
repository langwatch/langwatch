import type { ContentCategory } from "@langwatch/data-privacy-contract";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { GEN_AI_MESSAGE_TEXT_FIELDS } from "@langwatch/span-normalisation";

/**
 * The OpenTelemetry GenAI message events and the categories their text belongs to. A log record
 * and a span event of the same name follow this one table.
 */
export const GEN_AI_EVENT_GATES: ReadonlyMap<string, readonly ContentCategory[]> = new Map([
  ["gen_ai.system.message", ["system"]],
  ["gen_ai.user.message", ["input"]],
  ["gen_ai.assistant.message", ["input", "output"]],
  ["gen_ai.tool.message", ["output", "tools"]],
  ["gen_ai.choice", ["output"]],
]);

/** One place in the Strands Agents tracer that adds a message event, and the text it puts there. */
type StrandsEventPlace = Readonly<{
  event: string;
  /** The span's `gen_ai.operation.name`; null where the method serves several kinds of span. */
  operation: string | null;
  /** Each attribute that holds text or a tool value, with the categories that remove it. */
  text: Readonly<Record<string, readonly ContentCategory[]>>;
}>;

/**
 * Every place strands-py's tracer (`strands/telemetry/tracer.py`, python/v1.71.0; the same names
 * since v1.0.0) adds one of these events without the latest GenAI conventions turned on.
 */
export const STRANDS_EVENT_PLACES: readonly StrandsEventPlace[] = [
  // _add_event_messages, on chat, event loop cycle and agent spans: one event per message;
  // start_multiagent_span: the task, as a user message.
  { event: "gen_ai.user.message", operation: null, text: { content: ["input"] } },
  { event: "gen_ai.assistant.message", operation: null, text: { content: ["input", "output"] } },
  { event: "gen_ai.tool.message", operation: null, text: { content: ["output", "tools"] } },
  // _add_system_prompt_event, on chat and agent spans.
  { event: "gen_ai.system.message", operation: null, text: { content: ["system"] } },
  // end_model_invoke_span, end_agent_span, end_swarm_span: the answer.
  { event: "gen_ai.choice", operation: null, text: { message: ["output"] } },
  // start_tool_call_span: the tool's input. end_tool_call_span: the tool's result.
  {
    event: "gen_ai.tool.message",
    operation: "execute_tool",
    text: { content: ["output", "tools"] },
  },
  { event: "gen_ai.choice", operation: "execute_tool", text: { message: ["output", "tools"] } },
  // end_event_loop_cycle_span: the cycle's answer and the tool results fed back to the model.
  {
    event: "gen_ai.choice",
    operation: "execute_event_loop_cycle",
    text: { message: ["output"], "tool.result": ["output", "tools"] },
  },
];

/** The fields such an event holds text in: what the readers read and the SDK writes. */
export function genAiEventTextFields(eventName: string): string[] {
  if (!GEN_AI_EVENT_GATES.has(eventName)) return [];
  const written = STRANDS_EVENT_PLACES.filter((place) => place.event === eventName).flatMap(
    (place) => Object.keys(place.text),
  );

  return [...new Set([...GEN_AI_MESSAGE_TEXT_FIELDS, ...written])];
}

/** A span event's text fields with the categories that remove them; none for any other event. */
export function genAiEventTextKeys({
  eventName,
  operationName,
}: {
  eventName: string;
  operationName: string;
}): Readonly<Record<string, readonly ContentCategory[]>> {
  const gates = GEN_AI_EVENT_GATES.get(eventName);
  if (!gates) return {};
  const keys = new Map(genAiEventTextFields(eventName).map((key) => [key, new Set(gates)]));
  const places = STRANDS_EVENT_PLACES.filter(
    (place) => place.event === eventName && (place.operation ?? operationName) === operationName,
  );
  for (const [key, categories] of places.flatMap((place) => Object.entries(place.text))) {
    for (const category of categories) keys.get(key)?.add(category);
  }

  return Object.fromEntries([...keys].map(([key, categories]) => [key, [...categories]]));
}

/** The span's `gen_ai.operation.name`, where in the SDK its events were added; "" if none. */
export function operationNameOf(span: OtlpSpan): string {
  const value = span.attributes.find(({ key }) => key === "gen_ai.operation.name")?.value;

  return value?.stringValue ?? "";
}
