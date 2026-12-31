/**
 * Spec: modules/data-privacy/specs/message-event-text-drop.feature. One case per place strands-py's
 * tracer adds a message event (python/v1.71.0 unless named), with every attribute it writes there.
 */
import {
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type ContentCategory,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { describe, expect, it } from "vitest";

import type { DataPrivacyResolutionService } from "../data-privacy-resolution.service.ts";
import { OtlpSpanContentDropService } from "../otlp-span-content-drop.service.ts";

const EVERY_CATEGORY = ["input", "output", "system", "tools"] as const;

type Place = Readonly<{
  /** The tracer method and the span's `gen_ai.operation.name`, which older releases leave out. */
  method: string;
  operation: string | null;
  /** The span's other attributes, where a release sets them. */
  span?: Readonly<Record<string, string>>;
  event: string;
  /** Attributes holding text or a tool value, with the categories that must remove each. */
  text: Readonly<Record<string, readonly ContentCategory[]>>;
  /** Attributes holding neither, which stay under every rule. */
  kept: Readonly<Record<string, string>>;
}>;

const PLACES: readonly Place[] = [
  {
    method: "_add_event_messages (user turn)",
    operation: "chat",
    event: "gen_ai.user.message",
    text: { content: ["input"] },
    kept: {},
  },
  {
    method: "_add_event_messages (assistant turn)",
    operation: "chat",
    event: "gen_ai.assistant.message",
    text: { content: ["input", "output"] },
    kept: {},
  },
  {
    method: "_add_event_messages (tool result turn)",
    operation: "execute_event_loop_cycle",
    event: "gen_ai.tool.message",
    text: { content: ["output", "tools"] },
    kept: {},
  },
  {
    method: "_add_system_prompt_event",
    operation: "invoke_agent",
    event: "gen_ai.system.message",
    text: { content: ["system"] },
    kept: {},
  },
  {
    method: "end_model_invoke_span",
    operation: "chat",
    event: "gen_ai.choice",
    text: { message: ["output"] },
    kept: { finish_reason: "end_turn" },
  },
  {
    method: "start_tool_call_span",
    operation: "execute_tool",
    event: "gen_ai.tool.message",
    text: { content: ["output", "tools"] },
    kept: { role: "tool", id: "tooluse_1" },
  },
  {
    method: "end_tool_call_span",
    operation: "execute_tool",
    event: "gen_ai.choice",
    text: { message: ["output", "tools"] },
    kept: { id: "tooluse_1" },
  },
  {
    method: "end_event_loop_cycle_span",
    operation: "execute_event_loop_cycle",
    event: "gen_ai.choice",
    text: { message: ["output"], "tool.result": ["output", "tools"] },
    kept: {},
  },
  {
    method: "end_event_loop_cycle_span (v1.0.0 to v1.20.0, no operation name)",
    operation: null,
    event: "gen_ai.choice",
    text: { message: ["output"], "tool.result": ["output", "tools"] },
    kept: {},
  },
  {
    method: "end_tool_call_span (v1.0.0)",
    operation: "execute_tool",
    span: {
      "gen_ai.system": "strands-agents",
      "gen_ai.tool.name": "lookup",
      "gen_ai.tool.call.id": "tooluse_1",
    },
    event: "gen_ai.choice",
    text: { message: ["output", "tools"] },
    kept: { id: "tooluse_1" },
  },
  {
    method: "end_agent_span",
    operation: "invoke_agent",
    event: "gen_ai.choice",
    text: { message: ["output"] },
    kept: { finish_reason: "end_turn" },
  },
  {
    method: "start_multiagent_span",
    operation: "invoke_swarm",
    event: "gen_ai.user.message",
    text: { content: ["input"] },
    kept: {},
  },
  {
    method: "end_swarm_span",
    operation: "invoke_swarm",
    event: "gen_ai.choice",
    text: { message: ["output"] },
    kept: {},
  },
];

function policyDropping(categories: readonly ContentCategory[]): ResolvedDataPrivacy {
  const resolved: ResolvedDataPrivacy = {
    ...PLATFORM_DEFAULT_DATA_PRIVACY,
    categories: { ...PLATFORM_DEFAULT_DATA_PRIVACY.categories },
    customAttributes: [],
  };
  for (const category of EVERY_CATEGORY) {
    resolved.categories[category] = {
      ...resolved.categories[category],
      disposition: categories.includes(category) ? "drop" : "capture",
    };
  }
  return resolved;
}

/** `stripSpanContent` is handed its policy, so the resolver is never asked. */
class UnusedResolver implements Pick<DataPrivacyResolutionService, "getResolvedForProject"> {
  async getResolvedForProject(): Promise<ResolvedDataPrivacy> {
    throw new Error("not asked");
  }
}

const textOf = (place: Place, key: string) =>
  JSON.stringify([{ text: `made-up ${place.method} ${key}` }]);

function spanAt(place: Place): OtlpSpan {
  const attributes = {
    ...Object.fromEntries(Object.keys(place.text).map((key) => [key, textOf(place, key)])),
    ...place.kept,
  };
  return {
    traceId: "trace-1",
    spanId: "span-1",
    name: place.operation ?? "Cycle 1",
    kind: 1,
    startTimeUnixNano: { low: 0, high: 0 },
    endTimeUnixNano: { low: 1_000_000, high: 0 },
    attributes: Object.entries({
      ...(place.operation ? { "gen_ai.operation.name": place.operation } : {}),
      ...place.span,
    }).map(([key, stringValue]) => ({ key, value: { stringValue } })),
    events: [
      {
        name: place.event,
        timeUnixNano: { low: 0, high: 0 },
        attributes: Object.entries(attributes).map(([key, stringValue]) => ({
          key,
          value: { stringValue },
        })),
        droppedAttributesCount: 0,
      },
    ],
    links: [],
    status: {},
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

/** The event's attributes left after a rule, by name. */
function keptAfter(place: Place, dropped: readonly ContentCategory[]): string[] {
  const span = spanAt(place);
  OtlpSpanContentDropService.create({
    dataPrivacy: new UnusedResolver(),
    nativePolicyEnforced: true,
  }).stripSpanContent({ span, policy: policyDropping(dropped) });

  return (span.events[0]?.attributes ?? []).map(({ key }) => key);
}

describe("each place the Strands SDK adds a message event", () => {
  /** @scenario "Every place the Strands SDK adds a message event loses its text by category" */
  it.each(PLACES.map((place) => [place.method, place] as const))(
    "%s loses each text attribute under its own categories and keeps the rest",
    (_, place) => {
      const kept = Object.fromEntries(
        EVERY_CATEGORY.map((category) => [category, keptAfter(place, [category])]),
      );
      const expected = Object.fromEntries(
        EVERY_CATEGORY.map((category) => [
          category,
          [
            ...Object.entries(place.text)
              .filter(([, categories]) => !categories.includes(category))
              .map(([key]) => key),
            ...Object.keys(place.kept),
          ],
        ]),
      );

      expect(kept).toEqual(expected);
      expect(keptAfter(place, EVERY_CATEGORY)).toEqual(Object.keys(place.kept));
    },
  );
});
