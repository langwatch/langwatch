/**
 * The trace-level span events (the drawer's timeline and the share page) hide tool calls the same
 * way the span-detail read does. @see modules/trace/specs/trace-viewer-protection.feature
 */
import type { CategoryVisibility, DerivedTraceEvent, Protections } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { applyDerivedTraceEventProtections } from "../trace-read-redaction.rules.ts";

const PLACEHOLDER = "[REDACTED] (visible to Admins)";
const visible: CategoryVisibility = { canSee: true, restrictVisibleTo: null };
const hiddenFromDave: CategoryVisibility = { canSee: false, restrictVisibleTo: "Admins" };

function protectionsWithTools(tools: CategoryVisibility): Protections {
  return {
    canSeeCosts: true,
    canSeeCapturedInput: true,
    canSeeCapturedOutput: true,
    visibilityCutoffMs: null,
    contentCategories: { input: visible, output: visible, system: visible, tools },
  };
}

const EVENTS: DerivedTraceEvent[] = [
  {
    spanId: "tool-span",
    timestamp: 1_000,
    name: "exception",
    attributes: {
      "exception.type": "KeyError",
      "exception.message": "account 4471 missing",
      "exception.stacktrace": "at lookup_balance(account=4471)",
    },
  },
  {
    spanId: "llm-span",
    timestamp: 2_000,
    name: "gen_ai.tool.message",
    attributes: { id: "call_1", content: "The balance is 9120 euros." },
  },
  {
    spanId: "llm-span",
    timestamp: 3_000,
    name: "gen_ai.choice",
    attributes: {
      index: "0",
      "message.tool_calls": '[{"id":"call_2","function":{"name":"pay","arguments":"4471"}}]',
    },
  },
  {
    spanId: "llm-span",
    timestamp: 4_000,
    name: "gen_ai.user.message",
    attributes: { content: "What is my balance?" },
  },
];

describe("given a viewer who can see input and output but not tool calls", () => {
  const out = applyDerivedTraceEventProtections(EVENTS, protectionsWithTools(hiddenFromDave));

  describe("when the drawer timeline or the share page reads the trace's span events", () => {
    /** @scenario "Hidden tool calls in trace-level span events are redacted" */
    it("hides an exception event's message and stacktrace", () => {
      expect(out[0]?.attributes).toMatchObject({
        "exception.message": PLACEHOLDER,
        "exception.stacktrace": PLACEHOLDER,
      });
    });

    /** @scenario "Hidden tool calls in trace-level span events are redacted" */
    it("hides a tool message event's content, keeping its id", () => {
      expect(out[1]?.attributes).toEqual({ id: "call_1", content: PLACEHOLDER });
    });

    /** @scenario "Hidden tool calls in trace-level span events are redacted" */
    it("hides tool calls inside another event, keeping the rest of it", () => {
      expect(out[2]?.attributes).toEqual({ index: "0", "message.tool_calls": PLACEHOLDER });
      expect(out[3]?.attributes).toEqual({ content: "What is my balance?" });
    });

    /** @scenario "Hidden tool calls in trace-level span events are redacted" */
    it("keeps each event's name, span and timestamp", () => {
      expect(out.map(({ spanId, timestamp, name }) => ({ spanId, timestamp, name }))).toEqual(
        EVENTS.map(({ spanId, timestamp, name }) => ({ spanId, timestamp, name })),
      );
    });
  });
});

describe("given a viewer who can see input, output and tool calls", () => {
  describe("when the drawer timeline or the share page reads the trace's span events", () => {
    /** @scenario "Hidden tool calls in trace-level span events are redacted" */
    it("reads every event as captured", () => {
      expect(applyDerivedTraceEventProtections(EVENTS, protectionsWithTools(visible))).toEqual(
        EVENTS,
      );
    });
  });
});
