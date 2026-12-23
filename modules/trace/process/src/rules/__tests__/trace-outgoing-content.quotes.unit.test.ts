/**
 * @vitest-environment node
 * Visible trace text that quotes hidden text, in a message whose reader is unknown.
 * Spec: modules/trace/specs/trace-viewer-protection.feature
 */
import type { Protections, TraceOutgoingContent } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { redactOutgoingContent } from "../trace-outgoing-content.rules.ts";

const REDACTED = "[REDACTED]";
const SECRET = "refund Ann in full";
const QUOTE = `Tool returned: ${SECRET}`;

type Category = "input" | "output" | "system" | "tools";

function hiding({
  categories = [],
  attributes = [],
}: {
  categories?: Category[];
  attributes?: string[];
}): Protections {
  const visibility = (category: Category) => ({
    canSee: !categories.includes(category),
    restrictVisibleTo: null,
  });
  return {
    canSeeCapturedInput: !categories.includes("input"),
    canSeeCapturedOutput: !categories.includes("output"),
    contentCategories: {
      input: visibility("input"),
      output: visibility("output"),
      system: visibility("system"),
      tools: visibility("tools"),
    },
    hiddenAttributes: attributes.map((pattern) => ({ pattern, visibleTo: "no one" })),
  };
}

function step(fields: Record<string, unknown>) {
  return {
    ...fields,
    span_id: "span-1",
    trace_id: "trace-1",
    type: "llm",
    timestamps: { started_at: 1, finished_at: 2 },
  };
}

function trackedEvent(fields: {
  event_type: string;
  metrics?: Record<string, number>;
  event_details?: Record<string, string>;
}) {
  return {
    event_id: "event-1",
    project_id: "project-1",
    metrics: {},
    event_details: {},
    trace_id: "trace-1",
    timestamps: { started_at: 1, inserted_at: 1, updated_at: 1 },
    ...fields,
  };
}

const read = (content: TraceOutgoingContent, protections: Protections) =>
  redactOutgoingContent({ content, protections });

describe("visible trace text that quotes hidden text", () => {
  describe("given a project that restricts only tool calls", () => {
    const TOOLS = hiding({ categories: ["tools"] });
    const chat = (result: string) =>
      JSON.stringify([
        { role: "user", content: "What did it say?" },
        { role: "tool", name: "search_orders", content: result },
      ]);

    /** @scenario "Trace text for an unknown reader hides visible text that quotes a restricted turn" */
    it("redacts the output that quotes a tool turn of the trace's input", () => {
      const shown = read({ input: chat(SECRET), output: QUOTE }, TOOLS);

      expect(shown.output).toBe(REDACTED);
      expect(shown.input).toBe(JSON.stringify([{ role: "user", content: "What did it say?" }]));
    });

    it("redacts the output that quotes a tool turn or a tool argument of a step", () => {
      const toolCall = {
        id: "call-1",
        type: "function",
        function: { name: "issue_refund", arguments: JSON.stringify({ note: SECRET }) },
      };
      const spans = [
        [step({ input: { type: "chat_messages", value: [{ role: "tool", content: SECRET }] } })],
        [
          step({
            output: {
              type: "chat_messages",
              value: [{ role: "assistant", tool_calls: [toolCall] }],
            },
          }),
        ],
        [step({ params: { gen_ai: { tool: { call: { result: SECRET } } } } })],
      ];

      expect(spans.map((held) => read({ output: QUOTE, spans: held }, TOOLS).output)).toEqual([
        REDACTED,
        REDACTED,
        REDACTED,
      ]);
    });

    it("keeps text that only names the tool or the shape of its call", () => {
      const toolCall = {
        id: "call-1",
        type: "function",
        function: { name: "issue_refund", arguments: "{}" },
      };
      const output = "The function issue_refund ran, search_orders did not.";
      const spans = [step({ output: { type: "json", value: [{ tool_calls: [toolCall] }] } })];

      expect(read({ input: chat("nothing found"), output, spans }, TOOLS).output).toBe(output);
    });

    /** @scenario "Trace text for an unknown reader keeps text that shares a short word with a hidden value" */
    it("keeps a sentence that shares a short word with a tool result", () => {
      const kept = "All ok, 1 user was found.";
      const outputs = ["ok", "1", "user"].map(
        (result) => read({ input: chat(result), output: kept }, TOOLS).output,
      );

      expect(outputs).toEqual([kept, kept, kept]);
      expect(read({ input: chat("ok"), output: "ok" }, TOOLS).output).toBe(REDACTED);
    });
  });

  describe("given a project that restricts only system instructions", () => {
    it("redacts the output that quotes one, as a turn or as an attribute", () => {
      const protections = hiding({ categories: ["system"] });
      const input = JSON.stringify([{ role: "system", content: SECRET }]);
      const spans = [step({ params: { gen_ai: { system_instructions: SECRET } } })];

      expect(read({ input, output: QUOTE }, protections).output).toBe(REDACTED);
      expect(read({ output: QUOTE, spans }, protections).output).toBe(REDACTED);
    });
  });

  describe("given a project that restricts an attribute", () => {
    /** @scenario "Trace text for an unknown reader hides visible text that quotes a restricted attribute" */
    it("redacts the text that quotes it from a step, the metadata or an event", () => {
      const event = trackedEvent({ event_type: "note", event_details: { feedback: SECRET } });
      const outputs = [
        read(
          { output: QUOTE, spans: [step({ params: { customer: { note: SECRET } } })] },
          hiding({ attributes: ["customer.*"] }),
        ),
        read(
          { output: QUOTE, metadata: { user_id: SECRET } },
          hiding({ attributes: ["langwatch.user.id"] }),
        ),
        read(
          { output: QUOTE, trackedEvents: [event] },
          hiding({ attributes: ["event.details.feedback"] }),
        ),
      ].map((shown) => shown.output);

      expect(outputs).toEqual([REDACTED, REDACTED, REDACTED]);
    });

    it("redacts the text that quotes a long number, and keeps text that quotes nothing", () => {
      const protections = hiding({ attributes: ["metadata.account"] });
      const metadata = { account: "4111222233", environment: "production" };

      expect(read({ output: "Paid by 4111222233", metadata }, protections).output).toBe(REDACTED);
      expect(read({ output: "Paid in production", metadata }, protections)).toMatchObject({
        output: "Paid in production",
        metadata: { environment: "production" },
      });
    });

    it("keeps the roles of a conversation when the hidden value is a role's name", () => {
      const input = '[{"role": "user", "content": "I am a new user"}]';
      const metadata = { access: "user" };

      expect(read({ input, metadata }, hiding({ attributes: ["access"] })).input).toBe(input);
    });

    /** @scenario "Trace text for an unknown reader keeps a visible input under a wide attribute rule" */
    it("keeps the visible input a wide rule matches the stored attribute of", () => {
      const spans = [
        step({ params: { langwatch: { input: "Where is my order?", user: { id: SECRET } } } }),
      ];
      const shown = read(
        { input: "Where is my order?", output: QUOTE, spans },
        hiding({ attributes: ["langwatch.*"] }),
      );

      expect(shown).toMatchObject({ input: "Where is my order?", output: REDACTED });
    });
  });

  describe("given a project that restricts only output", () => {
    const OUTPUT = hiding({ categories: ["output"] });

    /** @scenario "Trace text for an unknown reader hides metadata that quotes hidden text" */
    it("redacts the metadata values and keys that quote the output, nested ones too", () => {
      const shown = read(
        {
          output: SECRET,
          metadata: {
            environment: QUOTE,
            [`note ${SECRET}`]: "a",
            [SECRET]: "b",
            nested: { reply: SECRET, [QUOTE]: 1, page: "checkout" },
            encoded: JSON.stringify({ [QUOTE]: 1 }),
            labels: ["billing", QUOTE],
          },
        },
        OUTPUT,
      );

      expect(shown.metadata).toEqual({
        environment: REDACTED,
        [REDACTED]: "a",
        [`${REDACTED} 2`]: "b",
        nested: { reply: REDACTED, [REDACTED]: 1, page: "checkout" },
        encoded: JSON.stringify({ [REDACTED]: 1 }),
        labels: ["billing", REDACTED],
      });
    });

    it("keeps the metadata that quotes nothing exactly as it was stored", () => {
      const metadata = {
        environment: "production",
        version: "1.10",
        order: "12345678901234567890",
        encoded: '{ "page":  "checkout" }',
      };

      expect(read({ output: SECRET, metadata }, OUTPUT).metadata).toEqual(metadata);
    });

    it("still applies an attribute rule to a metadata field whose key quotes the output", () => {
      const protections = {
        ...OUTPUT,
        hiddenAttributes: [{ pattern: "metadata.refund*", visibleTo: "no one" }],
      };
      const shown = read({ output: SECRET, metadata: { [SECRET]: "acc-42" } }, protections);

      expect(shown.metadata).toEqual({ [REDACTED]: expect.stringContaining(REDACTED) });
    });

    /** @scenario "Trace text for an unknown reader hides an event name that quotes hidden text" */
    it("redacts the names of an event and of its fields that quote the output", () => {
      const quoting = trackedEvent({
        event_type: QUOTE,
        metrics: { [SECRET]: 1 },
        event_details: { [SECRET]: "yes" },
      });
      const plain = trackedEvent({
        event_type: "thumbs_up_down",
        metrics: { vote: -1 },
        event_details: { page: "checkout" },
      });

      const shown = read({ output: SECRET, trackedEvents: [quoting, plain] }, OUTPUT);

      expect(shown.trackedEvents).toEqual([
        {
          ...quoting,
          event_type: REDACTED,
          metrics: { [REDACTED]: 1 },
          event_details: { [REDACTED]: "yes" },
        },
        plain,
      ]);
    });
  });

  describe("given a project that restricts nothing", () => {
    it("answers the same trace, quotes and spacing included", () => {
      const content = {
        input: `[ {"role": "tool", "content": "${SECRET}"} ]`,
        output: QUOTE,
        metadata: { environment: QUOTE, [SECRET]: "1.10" },
        trackedEvents: [trackedEvent({ event_type: QUOTE, metrics: { [SECRET]: 1 } })],
        spans: [step({ params: { gen_ai: { tool: { call: { result: SECRET } } } } })],
      };

      expect(read(content, hiding({}))).toEqual(content);
    });
  });
});
