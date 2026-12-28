import type { ContentCategory } from "@langwatch/data-privacy-contract";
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

/** An event's text fields (what the readers read) with the categories that remove them. */
export function genAiEventTextKeys(
  eventName: string,
): Readonly<Record<string, readonly ContentCategory[]>> {
  const gates = GEN_AI_EVENT_GATES.get(eventName);

  return gates ? Object.fromEntries(GEN_AI_MESSAGE_TEXT_FIELDS.map((key) => [key, gates])) : {};
}
