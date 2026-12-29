/**
 * Spec: modules/data-privacy/specs/message-event-text-drop.feature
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

/** One made-up text per message event, in the field Strands puts it in. */
const STRANDS_EVENTS = [
  { name: "gen_ai.system.message", key: "content", text: "made-up system prompt" },
  { name: "gen_ai.user.message", key: "content", text: "made-up prompt" },
  { name: "gen_ai.assistant.message", key: "content", text: "made-up earlier answer" },
  { name: "gen_ai.tool.message", key: "content", text: "made-up tool result" },
  { name: "gen_ai.choice", key: "message", text: "made-up answer" },
] as const;

/** Every field the Strands and Logfire readings take a message's text from. */
const TEXT_FIELDS = ["content", "message", "text", "gen_ai.content", "gen_ai.prompt.content"];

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

function strandsSpan(
  events: readonly { name: string; attributes: Record<string, string> }[],
): OtlpSpan {
  return {
    traceId: "trace-1",
    spanId: "span-1",
    name: "chat",
    kind: 3,
    startTimeUnixNano: { low: 0, high: 0 },
    endTimeUnixNano: { low: 1_000_000, high: 0 },
    attributes: [{ key: "gen_ai.operation.name", value: { stringValue: "chat" } }],
    events: events.map((event) => ({
      name: event.name,
      timeUnixNano: { low: 0, high: 0 },
      attributes: Object.entries(event.attributes).map(([key, stringValue]) => ({
        key,
        value: { stringValue },
      })),
      droppedAttributesCount: 0,
    })),
    links: [],
    status: {},
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

const strandsEvents = () =>
  STRANDS_EVENTS.map(({ name, key, text }) => ({
    name,
    attributes: { [key]: JSON.stringify([{ text }]), finish_reason: "end_turn" },
  }));

/** `stripSpanContent` is handed its policy, so the resolver is never asked. */
class UnusedResolver implements Pick<DataPrivacyResolutionService, "getResolvedForProject"> {
  async getResolvedForProject(): Promise<ResolvedDataPrivacy> {
    throw new Error("not asked");
  }
}

function stripped(span: OtlpSpan, categories: readonly ContentCategory[]): OtlpSpan {
  const service = OtlpSpanContentDropService.create({
    dataPrivacy: new UnusedResolver(),
    nativePolicyEnforced: true,
  });
  service.stripSpanContent({ span, policy: policyDropping(categories) });

  return span;
}

describe("given a project that drops every content category", () => {
  /** @scenario "A GenAI message span event loses the text in its plain fields" */
  it("leaves no message event with its text", () => {
    const span = stripped(
      strandsSpan(
        STRANDS_EVENTS.map(({ name }) => ({
          name,
          attributes: Object.fromEntries(TEXT_FIELDS.map((field) => [field, `${name} text`])),
        })),
      ),
      EVERY_CATEGORY,
    );

    for (const event of span.events) {
      expect(event.attributes.filter(({ key }) => TEXT_FIELDS.includes(key))).toEqual([]);
    }
  });

  it("keeps the fields of a message event that hold no text", () => {
    const span = stripped(strandsSpan(strandsEvents()), EVERY_CATEGORY);

    for (const text of STRANDS_EVENTS.map((event) => event.text)) {
      expect(JSON.stringify(span)).not.toContain(text);
    }
    expect(span.events.map((event) => event.attributes.map(({ key }) => key))).toEqual(
      STRANDS_EVENTS.map(() => ["finish_reason"]),
    );
  });

  /** @scenario "A project's own span event keeps a field called content" */
  it("keeps the content and message of the project's own event", () => {
    const own = { name: "acme.note", attributes: { content: "kept note", message: "kept line" } };
    const span = stripped(strandsSpan([own]), EVERY_CATEGORY);

    expect(span.events[0]?.attributes).toEqual([
      { key: "content", value: { stringValue: "kept note" } },
      { key: "message", value: { stringValue: "kept line" } },
    ]);
  });
});

describe("given a project that drops one content category", () => {
  /** @scenario "A message span event follows the category of its log version" */
  it.each<[ContentCategory, string[]]>([
    ["input", ["gen_ai.user.message", "gen_ai.assistant.message"]],
    ["output", ["gen_ai.assistant.message", "gen_ai.tool.message", "gen_ai.choice"]],
    ["system", ["gen_ai.system.message"]],
    ["tools", ["gen_ai.tool.message"]],
  ])("with %s dropped, removes the text of %j only", (category, gone) => {
    const span = stripped(strandsSpan(strandsEvents()), [category]);

    const kept = STRANDS_EVENTS.filter(({ name, text }) =>
      JSON.stringify(span.events.find((event) => event.name === name)).includes(text),
    ).map(({ name }) => name);

    expect(kept).toEqual(
      STRANDS_EVENTS.map(({ name }) => name).filter((name) => !gone.includes(name)),
    );
  });
});

describe("given a project that drops no content category", () => {
  /** @scenario "Message span events are stored as sent where nothing is dropped" */
  it("leaves the span exactly as it was sent", () => {
    const span = stripped(strandsSpan(strandsEvents()), []);

    expect(span).toEqual(strandsSpan(strandsEvents()));
  });
});
