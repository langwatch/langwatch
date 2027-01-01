import type { ContentCategory } from "@langwatch/data-privacy-contract";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { GEN_AI_MESSAGE_TEXT_FIELDS } from "@langwatch/span-normalisation";

type FieldGates = Readonly<Record<string, readonly ContentCategory[]>>;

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

/** Fields whose name says they hold something other than their event: Strands' tool results. */
const OWN_FIELD_GATES: Readonly<Record<string, FieldGates>> = {
  "gen_ai.choice": { "tool.result": ["output", "tools"] },
};

/**
 * Each event's text fields and their categories: the fields the readers read take the event's,
 * the others their own. From strands-py's tracer, python/v1.0.0 to v1.71.0.
 */
export const GEN_AI_EVENT_FIELD_GATES: ReadonlyMap<string, FieldGates> = new Map(
  [...GEN_AI_EVENT_GATES].map(([event, gates]) => [
    event,
    {
      ...Object.fromEntries(GEN_AI_MESSAGE_TEXT_FIELDS.map((field) => [field, gates])),
      ...OWN_FIELD_GATES[event],
    },
  ]),
);

/** The one place the span decides: a tool span's `gen_ai.choice` message is the tool's result. */
const TOOL_RESULT: FieldGates = { message: ["output", "tools"] };

/** A span event's text fields with the categories that remove them; none for any other event. */
export function genAiEventTextKeys({
  eventName,
  operationName,
}: {
  eventName: string;
  operationName: string;
}): FieldGates {
  const fields = GEN_AI_EVENT_FIELD_GATES.get(eventName) ?? {};
  const isToolResult = eventName === "gen_ai.choice" && operationName === "execute_tool";

  return isToolResult ? { ...fields, ...TOOL_RESULT } : fields;
}

/** The span's `gen_ai.operation.name`, where in the SDK its events were added; "" if none. */
export function operationNameOf(span: OtlpSpan): string {
  const value = span.attributes.find(({ key }) => key === "gen_ai.operation.name")?.value;

  return value?.stringValue ?? "";
}
