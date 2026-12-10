/**
 * The V2 read mappers hide tool-call arguments and results for a viewer the tools category is
 * hidden from. @see modules/trace/specs/trace-viewer-protection.feature
 */
import {
  CONTENT_KEY_CATALOG,
  PRIVACY_DROPPED_MARKER_ATTR,
  PRIVACY_PII_INCOMPLETE_MARKER_ATTR,
  stripRolesFromChatArrayJson,
} from "@langwatch/data-privacy-contract";
import type { CategoryVisibility } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import {
  redactV2Content,
  type TraceContentPrivacy,
  type V2Protections,
} from "../trace-read-mappers.rules.ts";

const contentPrivacy: TraceContentPrivacy = {
  contentKeyCatalog: CONTENT_KEY_CATALOG,
  droppedMarkerAttribute: PRIVACY_DROPPED_MARKER_ATTR,
  piiIncompleteMarkerAttribute: PRIVACY_PII_INCOMPLETE_MARKER_ATTR,
  stripRolesFromChatArrayJson,
  getResolvedPolicyForProject: () => {
    throw new Error("the resolved data-privacy policy is not read by these cases");
  },
};

const PLACEHOLDER = "[REDACTED] (visible to Admins)";
const visible: CategoryVisibility = { canSee: true, restrictVisibleTo: null };
const hidden: CategoryVisibility = { canSee: false, restrictVisibleTo: "Admins" };

/** Input, output and system visible; only tool calls restricted. */
const toolsOnlyRestricted: V2Protections = {
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
  contentCategories: { input: visible, output: visible, system: visible, tools: hidden },
};
const allVisible: V2Protections = {
  canSeeCapturedInput: true,
  canSeeCapturedOutput: true,
  contentCategories: { input: visible, output: visible, system: visible, tools: visible },
};

const CONVERSATION = [
  { role: "user", content: "What is the weather?" },
  {
    role: "assistant",
    content: [
      { type: "text", text: "Checking." },
      { type: "tool_use", id: "tu_1", name: "weather", input: { city: "Amsterdam" } },
      { type: "tool-call", toolCallId: "c_2", toolName: "weather", input: { city: "Utrecht" } },
    ],
  },
  { role: "user", content: [{ type: "tool_result", tool_use_id: "tu_1", content: "12 C" }] },
  { role: "Tool", content: "14 C" },
];
const OUTPUT_PARTS = [
  {
    role: "assistant",
    parts: [
      { type: "text", content: "Sure." },
      { type: "tool_call", id: "c_3", name: "weather", arguments: { city: "Leiden" } },
    ],
  },
];

describe("given a viewer who can see input and output but not tool calls", () => {
  describe("when the drawer reads a span whose conversation carries tool turns", () => {
    /** @scenario "Hidden tool calls are redacted on every V2 read" */
    it("hides provider tool parts and tool results in input and output, keeping the text", () => {
      const out = redactV2Content(
        { input: JSON.stringify(CONVERSATION), output: JSON.stringify(OUTPUT_PARTS) },
        toolsOnlyRestricted,
        contentPrivacy,
      );

      expect(JSON.parse(out.input!)).toEqual([
        { role: "user", content: "What is the weather?" },
        {
          role: "assistant",
          content: [
            { type: "text", text: "Checking." },
            { type: "tool_use", id: "tu_1", name: "weather", input: PLACEHOLDER },
            { type: "tool-call", toolCallId: "c_2", toolName: "weather", input: PLACEHOLDER },
          ],
        },
        {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: "tu_1", content: PLACEHOLDER }],
        },
        { role: "Tool", content: PLACEHOLDER },
      ]);
      expect(JSON.parse(out.output!)).toEqual([
        {
          role: "assistant",
          parts: [
            { type: "text", content: "Sure." },
            { type: "tool_call", id: "c_3", name: "weather", arguments: PLACEHOLDER },
          ],
        },
      ]);
    });

    /** @scenario "Hidden tool calls are redacted on every V2 read" */
    it("hides tool turns in flattened and tool-call attributes, keeping names and text", () => {
      const out = redactV2Content(
        {
          input: null,
          output: null,
          attributes: {
            "llm.output_messages.0.message.content": "Sure.",
            "llm.output_messages.0.message.tool_calls.0.tool_call.function.name": "weather",
            "llm.output_messages.0.message.tool_calls.0.tool_call.function.arguments":
              '{"city":"Leiden"}',
            "ai.toolCall.name": "weather",
            "ai.toolCall.result": "12 C in Leiden",
            "ai.response.toolCalls": '[{"toolName":"weather","args":{"city":"Leiden"}}]',
            "gen_ai.output.messages": JSON.stringify(OUTPUT_PARTS),
          },
        },
        toolsOnlyRestricted,
        contentPrivacy,
      );

      expect(out.attributes).toMatchObject({
        "llm.output_messages.0.message.content": "Sure.",
        "llm.output_messages.0.message.tool_calls.0.tool_call.function.name": "weather",
        "llm.output_messages.0.message.tool_calls.0.tool_call.function.arguments": PLACEHOLDER,
        "ai.toolCall.name": "weather",
        "ai.toolCall.result": PLACEHOLDER,
        "ai.response.toolCalls": PLACEHOLDER,
      });
      expect(out.attributes?.["gen_ai.output.messages"]).not.toContain("Leiden");
    });
  });

  describe("when the span detail carries model events", () => {
    /** @scenario "Hidden tool calls in span events are redacted" */
    it("hides tool messages, tool calls on choices and assistant messages", () => {
      const out = redactV2Content(
        {
          input: null,
          output: null,
          events: [
            { name: "gen_ai.tool.message", attributes: { id: "c_1", content: "12 C" } },
            {
              name: "gen_ai.choice",
              attributes: { index: 0, "message.tool_calls": '[{"function":{"arguments":"x1"}}]' },
            },
            {
              name: "gen_ai.assistant.message",
              attributes: {
                content: "Checking.",
                tool_calls: [{ id: "c_1", function: { name: "weather", arguments: "{}" } }],
              },
            },
          ],
        },
        toolsOnlyRestricted,
        contentPrivacy,
      );

      expect(out.events).toEqual([
        { name: "gen_ai.tool.message", attributes: { id: "c_1", content: PLACEHOLDER } },
        { name: "gen_ai.choice", attributes: { index: 0, "message.tool_calls": PLACEHOLDER } },
        {
          name: "gen_ai.assistant.message",
          attributes: {
            content: "Checking.",
            tool_calls: [{ id: "c_1", function: { name: "weather", arguments: PLACEHOLDER } }],
          },
        },
      ]);
    });
  });

  describe("when a trace's root span is a tool call", () => {
    /** @scenario "A trace whose root is a tool call hides its input and output" */
    it("hides the trace input and output, naming who can read them", () => {
      const out = redactV2Content(
        { rootSpanType: "tool", input: '{"city":"Leiden"}', output: "12 C" },
        toolsOnlyRestricted,
        contentPrivacy,
      );

      expect(out).toMatchObject({
        input: null,
        output: null,
        inputRedacted: true,
        outputRedacted: true,
        inputVisibleTo: "Admins",
        outputVisibleTo: "Admins",
      });
    });
  });

  describe("when a conversation is stored as a Python list repr", () => {
    /** @scenario "A tool turn of an unrecognised shape is hidden except its name and id" */
    it("hides the whole value rather than pass the tool turn through", () => {
      const out = redactV2Content(
        {
          input: null,
          output: null,
          params: { messages: "[{'role': 'tool', 'content': '12 C in Leiden'}]" },
        },
        toolsOnlyRestricted,
        contentPrivacy,
      );

      expect(out.params).toEqual({ messages: PLACEHOLDER });
    });
  });
});

describe("given a viewer who can see tool calls", () => {
  describe("when the drawer reads the same span", () => {
    /** @scenario "Visible tool calls are left as captured" */
    it("leaves the conversation, attributes and root tool trace as captured", () => {
      const out = redactV2Content(
        {
          rootSpanType: "tool",
          input: JSON.stringify(CONVERSATION),
          output: "12 C",
          attributes: { "ai.toolCall.result": "12 C in Leiden" },
        },
        allVisible,
        contentPrivacy,
      );

      expect(JSON.parse(out.input!)).toEqual(CONVERSATION);
      expect(out.output).toBe("12 C");
      expect(out.attributes).toEqual({ "ai.toolCall.result": "12 C in Leiden" });
    });
  });
});

describe("given a viewer who cannot see tool calls opening a tool span's detail", () => {
  describe("when the span's events carry its result in a shape that is not tool-shaped", () => {
    /** @scenario "Hidden tool calls in span events are redacted" */
    it("hides every event attribute but the identity keys", () => {
      const out = redactV2Content(
        {
          type: "tool",
          input: null,
          output: null,
          events: [{ name: "gen_ai.choice", attributes: { id: "c1", message: "22C Paris" } }],
        },
        toolsOnlyRestricted,
        contentPrivacy,
      );

      expect(out.events).toEqual([
        { name: "gen_ai.choice", attributes: { id: "c1", message: PLACEHOLDER } },
      ]);
    });
  });
});

describe("given a viewer who cannot see tool calls reads a failed trace's header or list row", () => {
  /** @scenario "A failed tool call's error text is hidden on the span and on the trace" */
  it("hides the error text, which can repeat a tool's result", () => {
    const out = redactV2Content(
      { input: null, output: null, error: "acct 4471 missing", rootSpanType: "llm" },
      toolsOnlyRestricted,
      contentPrivacy,
    );

    expect(out.error).toBe(PLACEHOLDER);
  });

  /** @scenario "A failed tool call's error text is hidden on the span and on the trace" */
  it("keeps the error text for a viewer who can see tool calls", () => {
    const out = redactV2Content(
      { input: null, output: null, error: "acct 4471 missing", rootSpanType: "llm" },
      allVisible,
      contentPrivacy,
    );

    expect(out.error).toBe("acct 4471 missing");
  });
});

describe("given a trace whose root span carries tool-call attributes but no tool type", () => {
  /** @scenario "Hidden tool calls are redacted on every V2 read" */
  it("hides the trace input and output as a tool call's", () => {
    const out = redactV2Content(
      {
        input: '{"account":"4471"}',
        output: '"balance 9120"',
        rootSpanType: "span",
        attributes: { "ai.toolCall.name": "lookup" },
      },
      toolsOnlyRestricted,
      contentPrivacy,
    );

    expect(out.input).toBeNull();
    expect(out.output).toBeNull();
    expect(out.inputRedacted).toBe(true);
  });
});
