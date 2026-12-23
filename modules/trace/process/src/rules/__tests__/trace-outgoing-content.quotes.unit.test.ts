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
    type: "llm",
    ...fields,
    span_id: "span-1",
    trace_id: "trace-1",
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

    /** @scenario "Trace text for an unknown reader hides visible text that quotes a tool step" */
    it("redacts the output that quotes a tool step, and the step's own input and output", () => {
      const io = (value: unknown) => ({ type: "json", value });
      const steps = [
        step({ type: "tool", input: io({ note: SECRET }), output: io("done") }),
        step({ type: "tool", input: io("look up"), output: io({ rows: [SECRET] }) }),
      ];
      const shown = steps.map((held) => read({ output: QUOTE, spans: [held] }, TOOLS));
      const hidden = { type: "text", value: REDACTED };

      expect(shown.map(({ output }) => output)).toEqual([REDACTED, REDACTED]);
      expect(shown.flatMap(({ spans }) => spans)).toEqual(
        steps.map((held) => ({ ...held, input: hidden, output: hidden })),
      );
    });

    it("redacts the output that quotes a tool block of a message", () => {
      const blocks = [
        { type: "tool_use", id: "toolu_1", name: "refund", input: { note: SECRET } },
        { type: "tool_result", tool_use_id: "toolu_1", content: SECRET },
        { type: "tool_result", tool_use_id: "toolu_1", content: [{ type: "text", text: SECRET }] },
        { type: "tool-result", toolCallId: "call-1", toolName: "refund", output: SECRET },
        { type: "function_call_output", call_id: "call-1", output: SECRET },
      ];
      const shown = blocks.map((block) =>
        read({ input: JSON.stringify([{ role: "user", content: [block] }]), output: QUOTE }, TOOLS),
      );

      expect(shown.map(({ output }) => output)).toEqual(blocks.map(() => REDACTED));
      expect(JSON.stringify(shown)).not.toContain(SECRET);
    });

    it("keeps text that uses the word a tool block reports its status with", () => {
      const block = { type: "tool_use", name: "refund", status: "completed", input: {} };
      const input = JSON.stringify([{ role: "assistant", content: [block] }]);

      expect(read({ input, output: "Your order is completed." }, TOOLS)).toEqual({
        input,
        output: "Your order is completed.",
      });
    });

    it("finds the quote of one tool step among many, and keeps text that quotes none", () => {
      const spans = Array.from({ length: 200 }, (_, index) =>
        step({ type: "tool", output: { type: "text", value: `result number ${index}.` } }),
      );
      const kept = "No result number was found.";

      expect(read({ output: "It says result number 142. Good.", spans }, TOOLS).output).toBe(
        REDACTED,
      );
      expect(read({ output: kept, spans }, TOOLS).output).toBe(kept);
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

    /** @scenario "Trace text for an unknown reader hides developer instructions as system instructions" */
    it("hides a developer turn and the output that quotes it", () => {
      const question = { role: "user", content: "Where is my order?" };
      const input = JSON.stringify([{ role: "developer", content: SECRET }, question]);

      expect(read({ input, output: QUOTE }, hiding({ categories: ["system"] }))).toEqual({
        input: JSON.stringify([question]),
        output: REDACTED,
      });
    });
  });

  describe("given captured text that nests thousands of levels deep", () => {
    const deep = (inner: string, depth = 3000) => "[".repeat(depth) + inner + "]".repeat(depth);
    const TOOL_TURN = { role: "tool", content: SECRET };

    /** @scenario "Trace text for an unknown reader is prepared however deep it nests" */
    it("redacts the deep text that quotes hidden text and keeps the rest", () => {
      const protections = hiding({ categories: ["tools", "system"], attributes: ["customer.*"] });
      const input = JSON.stringify([TOOL_TURN]);
      const keyed = deep(JSON.stringify({ [QUOTE]: 1 }));

      expect(read({ input, output: deep(JSON.stringify(QUOTE)) }, protections).output).toBe(
        REDACTED,
      );
      expect(read({ input, output: keyed }, protections).output).toBe(REDACTED);
      expect(read({ input, output: deep("") }, protections).output).toBe(deep(""));
      expect(read({ input, output: deep("", 50_000) }, protections).output).toBe(deep("", 50_000));
    });

    it("finds the hidden text that sits deep in a turn, a step, an attribute or an output", () => {
      const turn = deep(JSON.stringify(TOOL_TURN));
      const nested: unknown = JSON.parse(deep(JSON.stringify(SECRET)));
      const tools = hiding({ categories: ["tools"] });
      const outputs = [
        read({ input: turn, output: QUOTE }, tools).output,
        read({ output: QUOTE, spans: [step({ type: "tool", output: nested })] }, tools).output,
        read(
          { output: QUOTE, spans: [step({ params: { customer: { note: nested } } })] },
          hiding({ attributes: ["customer.*"] }),
        ).output,
        read(
          { input: QUOTE, output: deep(JSON.stringify(SECRET)) },
          hiding({ categories: ["output"] }),
        ).input,
      ];

      expect(outputs).toEqual([REDACTED, REDACTED, REDACTED, REDACTED]);
    });

    it("hides a metadata field that nests past what the rules can walk", () => {
      const metadata = { page: "checkout", tree: JSON.parse(deep("")) as unknown };

      expect(read({ metadata }, hiding({ categories: ["output"] })).metadata).toEqual({
        page: "checkout",
        tree: REDACTED,
      });
    });
  });

  describe("given hidden values that are numbers, padded text or quoted by a field's name", () => {
    /** @scenario "Trace text for an unknown reader hides quotes of numbers, trimmed text and field names" */
    it("redacts the output that quotes a long number of a list or of JSON text", () => {
      const protections = hiding({ attributes: ["card"] });
      const digits = "4111111111111111";
      const cards = [[digits], [Number(digits)], JSON.stringify({ last: Number(digits) })];
      const outputsFor = (output: string) =>
        cards.map((card) => read({ output, metadata: { card } }, protections).output);

      expect(outputsFor(`Paid with ${digits}`)).toEqual([REDACTED, REDACTED, REDACTED]);
      expect(outputsFor(`{"paid":${digits}}`)).toEqual(cards.map(() => `{"paid":"${REDACTED}"}`));
      expect(outputsFor("Paid with 4222222222222222")).toEqual(
        cards.map(() => "Paid with 4222222222222222"),
      );
    });

    it("redacts the output that quotes a hidden value without its last new line", () => {
      const spans = [step({ params: { customer: { note: `${SECRET}\n` } } })];

      expect(read({ output: QUOTE, spans }, hiding({ attributes: ["customer.*"] })).output).toBe(
        REDACTED,
      );
      expect(
        read({ input: ` ${SECRET}\n`, output: QUOTE }, hiding({ categories: ["input"] })).output,
      ).toBe(REDACTED);
    });

    it("redacts the names of the output's fields that quote the hidden input", () => {
      const output = JSON.stringify({ [QUOTE]: "yes", page: "checkout" });
      const shown = (text: string) =>
        read({ input: SECRET, output: text }, hiding({ categories: ["input"] })).output;
      const expected = JSON.stringify({ [REDACTED]: "yes", page: "checkout" });

      expect(shown(output)).toBe(expected);
      expect(shown(JSON.stringify(output))).toBe(JSON.stringify(expected));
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

      expect(read(content, hiding({}))).toBe(content);
    });
  });
});
