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

const LEAK = "Tool lookup_balance returned balance 100 for acct-0000";
const EVALUATION_EVENTS: { name: string; attributes: Record<string, string> }[] = [
  {
    name: "langwatch.evaluation.custom",
    attributes: {
      json_encoded_event: JSON.stringify({
        name: "balance-check",
        passed: false,
        score: 0.2,
        label: "leaky",
        details: LEAK,
        error: { message: LEAK, stacktrace: ["at lookup_balance(acct-0000)"] },
      }),
    },
  },
  {
    name: "gen_ai.evaluation.result",
    attributes: {
      "gen_ai.evaluation.name": "balance-check",
      "gen_ai.evaluation.score.label": "leaky",
      "gen_ai.evaluation.explanation": LEAK,
      "exception.message": LEAK,
    },
  },
];

describe("given a viewer who can see input and output but not tool calls", () => {
  describe("when the drawer reads a span whose events record an evaluation result", () => {
    /** @scenario "Evaluation span events withhold their content from a viewer who cannot see tool calls" */
    it("withholds each evaluation event's details, explanation and error text, keeping its verdict", () => {
      const out = redactV2Content(
        { input: null, output: null, events: EVALUATION_EVENTS },
        toolsOnlyRestricted,
        contentPrivacy,
      );
      const [custom, result] = out.events;

      expect(JSON.parse(String(custom?.attributes.json_encoded_event))).toEqual({
        name: "balance-check",
        passed: false,
        score: 0.2,
        label: "leaky",
        details: null,
        error: { message: "", stacktrace: [] },
      });
      expect(result?.attributes).toEqual({
        "gen_ai.evaluation.name": "balance-check",
        "gen_ai.evaluation.score.label": "leaky",
        "gen_ai.evaluation.explanation": "[REDACTED]",
        "exception.message": "[REDACTED]",
      });
    });
  });
});

describe("given a viewer who can see input, output and tool calls", () => {
  describe("when the drawer reads a span whose events record an evaluation result", () => {
    /** @scenario "Evaluation span events withhold their content from a viewer who cannot see tool calls" */
    it("reads every evaluation event in full", () => {
      const out = redactV2Content(
        { input: null, output: null, events: EVALUATION_EVENTS },
        allVisible,
        contentPrivacy,
      );

      expect(out.events).toEqual(EVALUATION_EVENTS);
    });
  });
});

const GEN_AI_TOOL_DEFINITIONS = JSON.stringify([
  {
    type: "function",
    name: "lookup_account",
    description: "Reads ACCT-4471's balance",
    parameters: { type: "object", properties: { account: { type: "string" } } },
  },
]);

describe("given a model call span carrying the OpenTelemetry tool definitions attribute", () => {
  /** @scenario "Tool definitions keep only each definition's name" */
  it("keeps each definition's name and hides its description and schema", () => {
    const out = redactV2Content(
      {
        input: null,
        output: null,
        attributes: { "gen_ai.tool.definitions": GEN_AI_TOOL_DEFINITIONS },
      },
      toolsOnlyRestricted,
      contentPrivacy,
    );

    expect(JSON.parse(out.attributes!["gen_ai.tool.definitions"] as string)).toEqual([
      {
        type: "function",
        name: "lookup_account",
        description: PLACEHOLDER,
        parameters: PLACEHOLDER,
      },
    ]);
  });

  /** @scenario "Tool definitions keep only each definition's name" */
  it("reads every definition as captured for a viewer who can see tool calls", () => {
    const out = redactV2Content(
      {
        input: null,
        output: null,
        attributes: { "gen_ai.tool.definitions": GEN_AI_TOOL_DEFINITIONS },
      },
      allVisible,
      contentPrivacy,
    );

    expect(out.attributes).toEqual({ "gen_ai.tool.definitions": GEN_AI_TOOL_DEFINITIONS });
  });
});

const FLAT_TOOL_CONTENT = {
  tool_input: '{"account":"ACCT-4471"}',
  tool_output: "balance 912.40",
  tool_result: JSON.stringify({ balance: "912.40" }),
  "crewai.task.tool_input": "ACCT-4471",
  "agent.step": "lookup",
};

describe("given a span not typed as a tool call whose content carries flat tool keys", () => {
  /** @scenario "Tool input and result keys are hidden on a span of any type" */
  it("hides each tool input, output and result, keeping the span's other content", () => {
    const out = redactV2Content(
      {
        type: "agent",
        input: JSON.stringify({ tool_input: { account: "ACCT-4471" }, goal: "check balance" }),
        output: null,
        attributes: FLAT_TOOL_CONTENT,
      },
      toolsOnlyRestricted,
      contentPrivacy,
    );

    expect(JSON.parse(out.input!)).toEqual({ tool_input: PLACEHOLDER, goal: "check balance" });
    expect(out.attributes).toEqual({
      tool_input: PLACEHOLDER,
      tool_output: PLACEHOLDER,
      tool_result: PLACEHOLDER,
      "crewai.task.tool_input": PLACEHOLDER,
      "agent.step": "lookup",
    });
  });

  /** @scenario "Tool input and result keys are hidden on a span of any type" */
  it("reads every tool key as captured for a viewer who can see tool calls", () => {
    const out = redactV2Content(
      { type: "agent", input: null, output: null, attributes: FLAT_TOOL_CONTENT },
      allVisible,
      contentPrivacy,
    );

    expect(out.attributes).toEqual(FLAT_TOOL_CONTENT);
  });
});

const TOOL_OUTPUT_EVENT = { name: "tool.output", attributes: { output: "acct 4471: 912.40" } };
const EXCEPTION_EVENT = {
  name: "exception",
  attributes: { "exception.type": "KeyError", "exception.message": "acct 4471 missing" },
};
const LOG_EVENT = { name: "log", attributes: { message: "started" } };
const SPAN_EVENTS = [TOOL_OUTPUT_EVENT, EXCEPTION_EVENT, LOG_EVENT];

describe("given a span detail whose events carry a tool's result or repeat its error", () => {
  const detailAs = (span: { type: string; name: string }, protections: V2Protections) =>
    redactV2Content(
      { ...span, input: null, output: null, events: SPAN_EVENTS },
      protections,
      contentPrivacy,
    ).events;

  describe("when a viewer who cannot see tool calls opens a tool's execution phase", () => {
    /** @scenario "Every event of a tool span hides its content" */
    it("hides the content of every event", () => {
      expect(
        detailAs({ type: "span", name: "claude_code.tool.execution" }, toolsOnlyRestricted),
      ).toEqual([
        { name: "tool.output", attributes: { output: PLACEHOLDER } },
        {
          name: "exception",
          attributes: { "exception.type": "KeyError", "exception.message": PLACEHOLDER },
        },
        { name: "log", attributes: { message: PLACEHOLDER } },
      ]);
    });
  });

  describe("when a viewer who cannot see tool calls opens the span above the tool", () => {
    /** @scenario "A tool's error repeated by the spans above it is hidden" */
    it("hides the exception and tool events and keeps the span's own", () => {
      const events = detailAs({ type: "agent", name: "assistant" }, toolsOnlyRestricted);

      expect(JSON.stringify(events)).not.toContain("4471");
      expect(events[2]).toEqual(LOG_EVENT);
    });
  });

  describe("when a viewer who can see tool calls opens either span", () => {
    /** @scenario "Every event of a tool span hides its content" */
    it("reads every event as captured", () => {
      expect(detailAs({ type: "tool", name: "claude_code.tool" }, allVisible)).toEqual(SPAN_EVENTS);
    });
  });
});

const TOOL_IMAGE = {
  kind: "image" as const,
  url: "/api/files/project-1/statement",
  role: "user" as const,
};
const USER_IMAGE = {
  kind: "image" as const,
  url: "/api/files/project-1/question",
  role: "user" as const,
};
const MEDIA_ROW = {
  input: JSON.stringify([
    { role: "user", content: [{ type: "image_url", image_url: { url: USER_IMAGE.url } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: TOOL_IMAGE.url }] },
  ]),
  output: "Here it is.",
  inputMediaRefs: [USER_IMAGE, TOOL_IMAGE],
  attributes: {
    "langwatch.reserved.media_refs.input": JSON.stringify([USER_IMAGE, TOOL_IMAGE]),
    "service.name": "support",
  },
};

describe("given a list row or header that references an image a tool returned", () => {
  describe("when a viewer who cannot see tool calls reads it", () => {
    /** @scenario "Media returned by a tool is not referenced" */
    it("leaves the tool's image out of the parsed refs and the reserved attribute", () => {
      const out = redactV2Content(MEDIA_ROW, toolsOnlyRestricted, contentPrivacy);

      expect(out.inputMediaRefs).toEqual([USER_IMAGE]);
      expect(out.attributes).toEqual({
        "langwatch.reserved.media_refs.input": JSON.stringify([USER_IMAGE]),
        "service.name": "support",
      });
    });

    /** @scenario "Media returned by a tool is not referenced" */
    it("leaves out every image when the shown text holds no address", () => {
      const out = redactV2Content(
        { ...MEDIA_ROW, input: "What is on this statement?" },
        toolsOnlyRestricted,
        contentPrivacy,
      );

      expect(out.inputMediaRefs).toBeUndefined();
      expect(out.attributes).toEqual({ "service.name": "support" });
      expect(out.input).toBe("What is on this statement?");
    });
  });

  describe("when a viewer who can see tool calls reads it", () => {
    /** @scenario "Media returned by a tool is not referenced" */
    it("keeps every reference", () => {
      const out = redactV2Content(MEDIA_ROW, allVisible, contentPrivacy);

      expect(out.inputMediaRefs).toEqual([USER_IMAGE, TOOL_IMAGE]);
      expect(out.attributes).toEqual(MEDIA_ROW.attributes);
    });
  });
});
