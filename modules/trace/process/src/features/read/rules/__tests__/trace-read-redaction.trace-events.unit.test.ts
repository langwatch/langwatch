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
    it("hides a tool message event's content", () => {
      expect(out[1]?.attributes).toEqual({ id: PLACEHOLDER, content: PLACEHOLDER });
    });

    /** @scenario "Hidden tool calls in trace-level span events are redacted" */
    it("hides what another event carries, since nothing ties it to who said it", () => {
      expect(out[2]?.attributes).toEqual({ index: PLACEHOLDER, "message.tool_calls": PLACEHOLDER });
      expect(out[3]?.attributes).toEqual({ content: PLACEHOLDER });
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

const LEAK = "Tool lookup_balance returned balance 100 for acct-0000";

const EVALUATION_EVENTS: DerivedTraceEvent[] = [
  {
    spanId: "eval-span",
    timestamp: 5_000,
    name: "langwatch.evaluation.custom",
    attributes: {
      json_encoded_event: JSON.stringify({
        name: "balance-check",
        type: "custom",
        status: "processed",
        passed: false,
        score: 0.2,
        label: "leaky",
        details: LEAK,
        inputs: { output: LEAK },
        error: { message: LEAK, stacktrace: ["at lookup_balance(acct-0000)"] },
      }),
    },
  },
  {
    spanId: "eval-span",
    timestamp: 6_000,
    name: "gen_ai.evaluation.result",
    attributes: {
      "gen_ai.evaluation.name": "balance-check",
      "gen_ai.evaluation.score.value": "0.2",
      "gen_ai.evaluation.score.label": "leaky",
      "gen_ai.evaluation.explanation": LEAK,
      "error.type": "_OTHER",
      "exception.message": LEAK,
      "exception.stacktrace": "at lookup_balance(acct-0000)",
      "langwatch.evaluation.passed": "false",
    },
  },
];

describe("given a viewer who can see input and output but not tool calls", () => {
  const out = applyDerivedTraceEventProtections(
    EVALUATION_EVENTS,
    protectionsWithTools(hiddenFromDave),
  );

  describe("when the drawer timeline or the share page reads the trace's evaluation events", () => {
    /** @scenario "Evaluation span events withhold their content from a viewer who cannot see tool calls" */
    it("withholds a langwatch.evaluation.custom payload's details, inputs and error text, keeping its verdict", () => {
      expect(JSON.parse(out[0]?.attributes.json_encoded_event ?? "")).toEqual({
        name: "balance-check",
        type: "custom",
        status: "processed",
        passed: false,
        score: 0.2,
        label: "leaky",
        details: null,
        inputs: null,
        error: { message: "", stacktrace: [] },
      });
    });

    /** @scenario "Evaluation span events withhold their content from a viewer who cannot see tool calls" */
    it("withholds a gen_ai.evaluation.result event's explanation and error text, keeping its verdict", () => {
      expect(out[1]?.attributes).toEqual({
        "gen_ai.evaluation.name": "balance-check",
        "gen_ai.evaluation.score.value": "0.2",
        "gen_ai.evaluation.score.label": "leaky",
        "gen_ai.evaluation.explanation": "[REDACTED]",
        "error.type": "_OTHER",
        "exception.message": "[REDACTED]",
        "exception.stacktrace": "[REDACTED]",
        "langwatch.evaluation.passed": "false",
      });
    });

    /** @scenario "Evaluation span events withhold their content from a viewer who cannot see tool calls" */
    it("keeps each evaluation event's name, span and timestamp", () => {
      expect(out.map(({ spanId, timestamp, name }) => ({ spanId, timestamp, name }))).toEqual(
        EVALUATION_EVENTS.map(({ spanId, timestamp, name }) => ({ spanId, timestamp, name })),
      );
    });
  });
});

describe("given a viewer who can see input, output and tool calls", () => {
  describe("when the drawer timeline or the share page reads the trace's evaluation events", () => {
    /** @scenario "Evaluation span events withhold their content from a viewer who cannot see tool calls" */
    it("reads every evaluation event in full", () => {
      expect(
        applyDerivedTraceEventProtections(EVALUATION_EVENTS, protectionsWithTools(visible)),
      ).toEqual(EVALUATION_EVENTS);
    });
  });
});

const TOOL_SPAN_EVENTS: DerivedTraceEvent[] = [
  {
    spanId: "tool-span",
    timestamp: 7_000,
    name: "tool.output",
    attributes: {
      output: "acct 4471 holds 9120",
      bash_command: "cat acct-4471",
      tool_name: "Bash",
    },
  },
  {
    spanId: "tool-span",
    timestamp: 8_000,
    name: "log",
    attributes: { message: "read acct 4471" },
  },
  {
    spanId: "llm-span",
    timestamp: 9_000,
    name: "log",
    attributes: { message: "asked the model" },
  },
];

describe("given spans that recorded content in events of their own", () => {
  describe("when a viewer who cannot see tool calls reads the trace's span events", () => {
    /** @scenario "An event keeps only the attributes that carry no content" */
    it("hides every value but the ones that carry no content, whatever the event is called", () => {
      const [output, log, other] = applyDerivedTraceEventProtections(
        TOOL_SPAN_EVENTS,
        protectionsWithTools(hiddenFromDave),
      );

      expect(output?.attributes).toEqual({
        output: PLACEHOLDER,
        bash_command: PLACEHOLDER,
        tool_name: "Bash",
      });
      expect(log?.attributes).toEqual({ message: PLACEHOLDER });
      expect(other?.attributes).toEqual({ message: PLACEHOLDER });
    });
  });

  describe("when a viewer who can see tool calls reads the trace's span events", () => {
    /** @scenario "An event keeps only the attributes that carry no content" */
    it("reads every event as captured", () => {
      expect(
        applyDerivedTraceEventProtections(TOOL_SPAN_EVENTS, protectionsWithTools(visible)),
      ).toEqual(TOOL_SPAN_EVENTS);
    });
  });
});

describe("given a rule on the type of an event", () => {
  /** @scenario "A tracked event's name is hidden by a rule on its type" */
  it("hides the name copied from the type, and keeps the name of any other event", () => {
    const [tracked, other] = applyDerivedTraceEventProtections(
      [
        {
          spanId: "app-span",
          timestamp: 1_000,
          name: "refund_asked",
          attributes: { "event.type": "refund_asked" },
        },
        { spanId: "app-span", timestamp: 2_000, name: "exception", attributes: {} },
      ],
      {
        ...protectionsWithTools(visible),
        hiddenAttributes: [{ pattern: "event.type", visibleTo: "Admins" }],
      },
    );

    expect(tracked).toMatchObject({
      name: PLACEHOLDER,
      attributes: { "event.type": PLACEHOLDER },
    });
    expect(other?.name).toBe("exception");
  });

  /** @scenario "Evaluation span events withhold their content from a viewer who cannot see tool calls" */
  it("withholds an evaluation event's content when a rule hides its name too", () => {
    const [event] = applyDerivedTraceEventProtections(
      [
        {
          spanId: "app-span",
          timestamp: 1_000,
          name: "gen_ai.evaluation.result",
          attributes: {
            "event.type": "gen_ai.evaluation.result",
            "gen_ai.evaluation.explanation": "The balance is 9120 euros.",
          },
        },
      ],
      {
        ...protectionsWithTools(hiddenFromDave),
        hiddenAttributes: [{ pattern: "event.type", visibleTo: "Admins" }],
      },
    );

    expect(event?.name).toBe(PLACEHOLDER);
    expect(JSON.stringify(event)).not.toContain("9120");
  });
});
