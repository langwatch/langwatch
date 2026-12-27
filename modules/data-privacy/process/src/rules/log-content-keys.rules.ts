import {
  isCodingAgentLog,
  LOG_CONTENT_GATES,
  logContentKeys,
  normalizeEventName,
} from "@langwatch/coding-agent-contract";
import type { ContentCategory } from "@langwatch/data-privacy-contract";
import { SPRING_AI_SCOPE_NAMES } from "@langwatch/span-normalisation";

type DroppedCategories = ReadonlySet<ContentCategory>;

/** The part of one log record that a policy removes, beside the keys it removes everywhere. */
type LogContentDrop = Readonly<{
  keys: ReadonlySet<string>;
  dropsBody: boolean;
  /** Entries to remove from a structured body that is otherwise kept. */
  bodyPaths: readonly string[];
}>;

const NOTHING: LogContentDrop = { keys: new Set(), dropsBody: false, bodyPaths: [] };

/** The OpenTelemetry GenAI message events, whose body is one message of the conversation. */
const GEN_AI_EVENT_GATES: Readonly<Record<string, readonly ContentCategory[]>> = {
  "gen_ai.system.message": ["system"],
  "gen_ai.user.message": ["input"],
  "gen_ai.assistant.message": ["input", "output"],
  "gen_ai.tool.message": ["output", "tools"],
  "gen_ai.choice": ["output"],
};

/** Where a GenAI message event holds the tool calls an assistant turn asked for. */
const GEN_AI_TOOL_CALL_PATHS: readonly string[] = ["tool_calls", "message.tool_calls"];

/** Text an agent event carries that the read gates do not know, with what it is made from. */
const AGENT_EVENT_EXTRA_KEYS: Readonly<
  Record<string, Readonly<Record<string, readonly ContentCategory[]>>>
> = {
  // Named after the first prompt.
  session_context: { "langwatch.session.title": ["input"] },
  // Gemini: questions put to the person and their answers.
  tool_result: { metadata: ["output", "tools"] },
};

/** The event that carries a session's whole system prompt. */
const SYSTEM_PROMPT_EVENT = /(?:^|\.)system_prompt$/;

function isAnyDropped(gates: readonly ContentCategory[], dropped: DroppedCategories): boolean {
  return gates.some((gate) => dropped.has(gate));
}

function springAiGate(scopeName: string): ContentCategory {
  return scopeName.endsWith("ChatModelCompletionObservationHandler") ? "output" : "input";
}

function agentLogDrop(eventName: string, dropped: DroppedCategories): LogContentDrop {
  const holdsSystemPrompt = SYSTEM_PROMPT_EVENT.test(eventName) && dropped.has("system");
  const contentKeys = logContentKeys(eventName).filter(
    ({ category }) => holdsSystemPrompt || isAnyDropped(LOG_CONTENT_GATES[category], dropped),
  );
  const extras = Object.entries(AGENT_EVENT_EXTRA_KEYS[normalizeEventName(eventName) ?? ""] ?? {});
  const keys = new Set([
    ...contentKeys.map(({ key }) => key),
    ...extras.filter(([, gates]) => isAnyDropped(gates, dropped)).map(([key]) => key),
  ]);

  return { ...NOTHING, keys, dropsBody: keys.has("body") };
}

/**
 * What one log record loses under a policy. Only a coding agent's record, a GenAI message event
 * or Spring AI's prompt log has a known place for content; an application's own log line keeps
 * its text, as removing it cannot be undone.
 */
export function logContentDrop({
  scopeName,
  eventName,
  dropped,
}: {
  scopeName: string;
  eventName: string;
  dropped: DroppedCategories;
}): LogContentDrop {
  const genAiGates = GEN_AI_EVENT_GATES[eventName];
  if (genAiGates) {
    return {
      ...NOTHING,
      dropsBody: isAnyDropped(genAiGates, dropped),
      bodyPaths: dropped.has("tools") ? GEN_AI_TOOL_CALL_PATHS : [],
    };
  }
  if (SPRING_AI_SCOPE_NAMES.has(scopeName)) {
    return { ...NOTHING, dropsBody: dropped.has(springAiGate(scopeName)) };
  }

  return isCodingAgentLog({ scopeName, eventName }) ? agentLogDrop(eventName, dropped) : NOTHING;
}

/** Which raw model payload an event carries. */
export function rawBodyKindOf(eventName: string): "request" | "response" | "none" {
  if (/(?:^|\.)api_request_body$/.test(eventName)) return "request";

  return /(?:^|\.)api_response_body$/.test(eventName) ? "response" : "none";
}

/** The error text an agent puts on a metric's data points; it can quote what was sent. */
export const AGENT_METRIC_TEXT_KEYS: readonly string[] = [
  "error.message",
  "error_message",
  "routing.error_message",
  "routing.reasoning",
];
