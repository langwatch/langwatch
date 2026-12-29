import {
  AGENT_EVENT_FREE_TEXT_KEYS,
  hasKnownContentKeys,
  isCodingAgentLog,
  LOG_CONTENT_GATES,
  logContentKeys,
  normalizeEventName,
  stripAgentPrefix,
} from "@langwatch/coding-agent-contract";
import type { ContentCategory } from "@langwatch/data-privacy-contract";
import { SPRING_AI_CONTENT_LOGGERS } from "@langwatch/span-normalisation";

import { GEN_AI_EVENT_FIELD_GATES, GEN_AI_EVENT_GATES } from "./gen-ai-message-events.rules.ts";

type DroppedCategories = ReadonlySet<ContentCategory>;

type RawBodyKind = "request" | "response";

/** The part of one log record that a policy removes, beside the keys it removes everywhere. */
type LogContentDrop = Readonly<{
  /** False for an application's own log, whose plain `input` or `output` is not a prompt. */
  holdsAiContent: boolean;
  /** Whether it is a coding agent's own event. */
  isAgent: boolean;
  /** Raw model payloads the record may carry, read part by part rather than judged by a key. */
  rawBodies: readonly RawBodyKind[];
  keys: ReadonlySet<string>;
  dropsBody: boolean;
  /** Whether the tool calls go from a GenAI message body that is otherwise kept. */
  dropsBodyToolCalls: boolean;
}>;

const NOTHING: LogContentDrop = {
  holdsAiContent: false,
  isAgent: false,
  rawBodies: [],
  keys: new Set(),
  dropsBody: false,
  dropsBodyToolCalls: false,
};

/** Where a GenAI message event holds the tool calls an assistant turn asked for. */
export const GEN_AI_TOOL_CALL_PATHS: readonly string[] = ["tool_calls", "message.tool_calls"];

/** Text an agent event carries that the read gates do not know, with what it is made from. */
const AGENT_EVENT_EXTRA_KEYS: Readonly<
  Record<string, Readonly<Record<string, readonly ContentCategory[]>>>
> = {
  // Named after the first prompt.
  session_context: { "langwatch.session.title": ["input"] },
  // Gemini: questions put to the person and their answers.
  tool_result: { metadata: ["output", "tools"] },
};

const RAW_BODY_EVENTS: ReadonlyMap<string, RawBodyKind> = new Map([
  ["api_request_body", "request"],
  ["api_response_body", "response"],
]);

/** The event that carries a session's whole system prompt. */
const SYSTEM_PROMPT_EVENT = /(?:^|\.)system_prompt$/;

function isAnyDropped(gates: readonly ContentCategory[], dropped: DroppedCategories): boolean {
  return gates.some((gate) => dropped.has(gate));
}

/** A GenAI message event's text fields that the dropped categories remove. */
function droppedFieldsOf(eventName: string, dropped: DroppedCategories): string[] {
  return Object.entries(GEN_AI_EVENT_FIELD_GATES.get(eventName) ?? {})
    .filter(([, gates]) => isAnyDropped(gates, dropped))
    .map(([field]) => field);
}

function agentLogDrop(eventName: string, dropped: DroppedCategories): LogContentDrop {
  const holdsSystemPrompt = SYSTEM_PROMPT_EVENT.test(eventName) && dropped.has("system");
  const contentKeys = logContentKeys(eventName).filter(
    ({ category }) => holdsSystemPrompt || isAnyDropped(LOG_CONTENT_GATES[category], dropped),
  );
  const extras = Object.entries(AGENT_EVENT_EXTRA_KEYS[normalizeEventName(eventName) ?? ""] ?? {});
  const dropsFreeText = isAnyDropped(LOG_CONTENT_GATES.all, dropped);
  const keys = new Set([
    ...contentKeys.map(({ key }) => key),
    ...extras.filter(([, gates]) => isAnyDropped(gates, dropped)).map(([key]) => key),
    ...(dropsFreeText ? AGENT_EVENT_FREE_TEXT_KEYS : []),
  ]);
  const rawBody = RAW_BODY_EVENTS.get(stripAgentPrefix(eventName));
  if (rawBody) keys.delete("body");

  return {
    ...NOTHING,
    holdsAiContent: true,
    isAgent: true,
    rawBodies: rawBody ? [rawBody] : [],
    keys,
    dropsBody: keys.has("body"),
  };
}

/**
 * What one event of a log record loses under a policy. Only a coding agent's record, a GenAI
 * message event or Spring AI's prompt log has a known place for content; an application's own
 * log line keeps its text, as removing it cannot be undone.
 */
function eventContentDrop({
  scopeName,
  eventName,
  dropped,
}: {
  scopeName: string;
  eventName: string;
  dropped: DroppedCategories;
}): LogContentDrop {
  const genAiGates = GEN_AI_EVENT_GATES.get(eventName);
  if (genAiGates) {
    const dropsBody = isAnyDropped(genAiGates, dropped);
    return {
      ...NOTHING,
      holdsAiContent: true,
      keys: new Set(droppedFieldsOf(eventName, dropped)),
      dropsBody,
      dropsBodyToolCalls: dropped.has("tools"),
    };
  }
  const springAiGates = SPRING_AI_CONTENT_LOGGERS.get(scopeName);
  if (springAiGates) {
    return { ...NOTHING, holdsAiContent: true, dropsBody: isAnyDropped(springAiGates, dropped) };
  }

  return isCodingAgentLog({ scopeName, eventName }) ? agentLogDrop(eventName, dropped) : NOTHING;
}

/** Whether an event's name says where its content is, rather than only that it may hold some. */
function isKnownEvent(eventName: string): boolean {
  return (
    GEN_AI_EVENT_GATES.has(eventName) ||
    RAW_BODY_EVENTS.has(stripAgentPrefix(eventName)) ||
    SYSTEM_PROMPT_EVENT.test(eventName) ||
    hasKnownContentKeys(eventName)
  );
}

/** Every place a log can hold dropped content, to look stored records up by. */
export function logContentPlaces(dropped: DroppedCategories): {
  fields: string[];
  bodyEvents: string[];
  bodyScopes: string[];
} {
  const extras = Object.values(AGENT_EVENT_EXTRA_KEYS).flatMap((keys) => Object.keys(keys));
  const bodyEvents = [...GEN_AI_EVENT_GATES]
    .filter(([, gates]) => isAnyDropped(gates, dropped))
    .map(([event]) => event);
  return {
    fields:
      dropped.size > 0
        ? [
            ...new Set([
              ...logContentKeys("").map(({ key }) => key),
              ...extras,
              ...[...GEN_AI_EVENT_FIELD_GATES.keys()].flatMap((event) =>
                droppedFieldsOf(event, dropped),
              ),
            ]),
          ]
        : [],
    bodyEvents,
    bodyScopes: [...SPRING_AI_CONTENT_LOGGERS]
      .filter(([, gates]) => isAnyDropped(gates, dropped))
      .map(([scope]) => scope),
  };
}

/**
 * What a log record loses under a policy. A record can name its event twice, in its own field and
 * in `event.name`; readers differ in which they trust, so what either name implies goes. A name no
 * table knows, such as a place in the source code, adds nothing beside one that is known.
 */
export function logContentDrop({
  scopeName,
  eventNames,
  dropped,
}: {
  scopeName: string;
  eventNames: readonly string[];
  dropped: DroppedCategories;
}): LogContentDrop {
  const all = (eventNames.length > 0 ? eventNames : [""]).map((eventName) => ({
    isKnown: isKnownEvent(eventName),
    drop: eventContentDrop({ scopeName, eventName, dropped }),
  }));
  const known = all.filter(({ isKnown, drop }) => isKnown && drop.holdsAiContent);
  const drops = (known.length > 0 ? known : all).map(({ drop }) => drop);

  const isAgent = all.some(({ drop }) => drop.isAgent);
  const dropsFreeText = isAgent && isAnyDropped(LOG_CONTENT_GATES.all, dropped);

  return {
    holdsAiContent: drops.some((drop) => drop.holdsAiContent),
    isAgent,
    rawBodies: drops.flatMap((drop) => drop.rawBodies),
    keys: new Set([
      ...drops.flatMap((drop) => [...drop.keys]),
      ...(dropsFreeText ? AGENT_EVENT_FREE_TEXT_KEYS : []),
    ]),
    dropsBody: drops.some((drop) => drop.dropsBody),
    dropsBodyToolCalls: drops.some((drop) => drop.dropsBodyToolCalls),
  };
}

/** The error text an agent puts on a metric's data points; it can quote what was sent. */
export const AGENT_METRIC_TEXT_KEYS: readonly string[] = [
  "error.message",
  "error_message",
  "routing.error_message",
  "routing.reasoning",
];
