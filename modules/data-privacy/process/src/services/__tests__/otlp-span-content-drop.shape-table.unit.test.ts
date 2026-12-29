import {
  PLATFORM_DEFAULT_DATA_PRIVACY,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import { describe, expect, it } from "vitest";

import { stepKindOf } from "../../rules/tool-call-positions.rules.ts";
import { OtlpSpanContentDropService } from "../otlp-span-content-drop.service.ts";
import {
  TEXT_MARKER,
  TOOL_CALL_FORMATS,
  spanOf,
  type ToolCallFormat,
} from "./tool-call-formats.fixture.ts";

/** Spec: modules/data-privacy/specs/span-content-drop.feature */

/** The value each case expects gone. */
const GONE = "gonemarker";
const json = (value: unknown) => JSON.stringify(value);
const user = { role: "user", content: `ask ${TEXT_MARKER}` };
const llm = { "langwatch.span.type": "llm" };
const agent = { "langwatch.span.type": "agent" };

/** One row of the docs tables: a span that holds that shape with the marker inside it. */
type Shape = Readonly<{
  shape: string;
  attributes: Record<string, string>;
  events?: ToolCallFormat["events"];
}>;

/** A message whose `content` (or `parts`) holds the part, under a model message attribute. */
const inParts = (part: Record<string, unknown>, list = "content"): Shape["attributes"] => ({
  "gen_ai.input.messages": json([
    user,
    { role: "assistant", [list]: [{ type: "text", text: "ok" }, part] },
  ]),
});

const PART_TYPES = [
  "tool_call",
  "tool_call_response",
  "tool_use",
  "tool_result",
  "server_tool_use",
  "mcp_tool_use",
  "mcp_tool_result",
  "function_call",
  "function_call_output",
  "dynamic-tool",
];

const ITEM_TYPES = [
  "function_call",
  "function_call_output",
  "custom_tool_call",
  "custom_tool_call_output",
  "mcp_call",
  "computer_call",
  "computer_call_output",
  "web_search_call",
  "file_search_call",
  "code_interpreter_call",
];

const MESSAGE_ATTRIBUTES = [
  "gen_ai.input.messages",
  "gen_ai.output.messages",
  "gen_ai.prompt",
  "gen_ai.completion",
  "llm.input_messages",
  "llm.output_messages",
  "ai.prompt",
  "ai.prompt.messages",
  "pydantic_ai.all_messages",
];

const WHOLE_KEYS = [
  "gen_ai.tool.call.arguments",
  "gen_ai.tool.call.result",
  "ai.toolCall",
  "ai.toolCall.args",
  "ai.toolCall.result",
  "ai.response.toolCalls",
  "anthropic.tool_result.content",
  "gcp.vertex.agent.tool_call_args",
  "gcp.vertex.agent.tool_response",
];

const MESSAGE_EVENTS = [
  "gen_ai.user.message",
  "gen_ai.assistant.message",
  "gen_ai.system.message",
  "gen_ai.choice",
];

const CHAT_ROLES = [
  "user",
  "assistant",
  "system",
  "developer",
  "model",
  "tool",
  "function",
  "human",
  "ai",
];
const CHAT_FIELDS = ["parts", "blocks", "tool_calls", "function_call", "refusal", "tool_call_id"];

const toolTurn = { role: "tool", tool_call_id: "c1", content: GONE };
const callTurn = {
  role: "assistant",
  content: "ok",
  tool_calls: [{ id: "c1", function: { arguments: GONE } }],
};

const SHAPES: readonly Shape[] = [
  ...PART_TYPES.map((type) => ({
    shape: `part type ${type}`,
    attributes: inParts({ type, id: "c1", input: GONE }),
  })),
  {
    shape: "part type with the tool- prefix",
    attributes: inParts({ type: "tool-call", toolCallId: "c1", input: GONE }),
  },
  {
    shape: "part type with the _tool_result suffix",
    attributes: inParts({ type: "web_search_tool_result", tool_use_id: "c1", content: GONE }),
  },
  {
    shape: "a tool part in parts",
    attributes: inParts({ type: "tool_use", input: GONE }, "parts"),
  },
  ...["toolUse", "toolResult", "functionCall", "functionResponse"].map((key) => ({
    shape: `part key ${key}`,
    attributes: inParts({ [key]: { input: GONE } }),
  })),
  ...ITEM_TYPES.map((type) => ({
    shape: `item type ${type}`,
    attributes: { "gen_ai.input.messages": json([user, { type, call_id: "c1", arguments: GONE }]) },
  })),
  ...["tool", "function"].map((role) => ({
    shape: `a message with role ${role}`,
    attributes: { "gen_ai.input.messages": json([user, { role, content: GONE }]) },
  })),
  ...["tool", "function"].map((type) => ({
    shape: `a LangChain message of type ${type}`,
    attributes: {
      "gen_ai.input.messages": json([user, { type, tool_call_id: "c1", content: GONE }]),
    },
  })),
  ...["tool_calls", "function_call"].map((field) => ({
    shape: `the ${field} field`,
    attributes: {
      "gen_ai.input.messages": json([user, { role: "assistant", content: "ok", [field]: [GONE] }]),
    },
  })),
  ...MESSAGE_ATTRIBUTES.map((key) => ({
    shape: `a tool item under ${key} on a step that is no model step`,
    attributes: { ...agent, [key]: json([user, { type: "function_call", arguments: GONE }]) },
  })),
  {
    shape: "the function_call in a message's additional_kwargs",
    attributes: {
      "gen_ai.input.messages": json([
        user,
        {
          role: "assistant",
          content: "ok",
          additional_kwargs: { function_call: { arguments: GONE } },
        },
      ]),
    },
  },
  ...CHAT_ROLES.map((role) => ({
    shape: `a chat list on another step with role ${role}`,
    attributes: {
      ...agent,
      "input.value": json([
        {
          role,
          content: [
            { type: "text", text: "x" },
            { type: "tool_use", input: GONE },
          ],
        },
      ]),
    },
  })),
  ...CHAT_FIELDS.map((field) => ({
    shape: `a chat list on another step with an entry holding only ${field}`,
    attributes: {
      ...agent,
      "input.value": json([
        { role: "assistant", content: [{ type: "tool_use", input: GONE }] },
        { role: "user", [field]: "x" },
      ]),
    },
  })),
  ...["messages", "contents", "input"].map((list) => ({
    shape: `a model request's ${list} list`,
    attributes: { ...llm, "input.value": json({ model: "m", [list]: [user, toolTurn] }) },
  })),
  {
    shape: "a model answer's choices[].message",
    attributes: { ...llm, "output.value": json({ choices: [{ message: callTurn }] }) },
  },
  {
    shape: "a model answer's candidates[].content",
    attributes: {
      ...llm,
      "output.value": json({
        candidates: [{ content: { role: "model", parts: [{ functionCall: { args: GONE } }] } }],
      }),
    },
  },
  {
    shape: "a model answer's output list",
    attributes: {
      ...llm,
      "output.value": json({ output: [{ type: "function_call", arguments: GONE }] }),
    },
  },
  {
    shape: "a model answer's output.message",
    attributes: { ...llm, "output.value": json({ output: { message: callTurn } }) },
  },
  {
    shape: "a value wrapper",
    attributes: { "gen_ai.input.messages": json({ value: [user, toolTurn] }) },
  },
  {
    shape: "a numbered tool turn",
    attributes: {
      "input.value.0.role": "user",
      "input.value.0.content": "ask",
      "input.value.1.role": "tool",
      "input.value.1.content": GONE,
    },
  },
  {
    shape: "a numbered turn's tool_calls",
    attributes: {
      ...llm,
      "llm.input_messages.0.role": "assistant",
      "llm.input_messages.0.tool_calls.0.function.arguments": GONE,
    },
  },
  {
    shape: "a chat list on another step",
    attributes: { ...agent, "input.value": json([user, callTurn]) },
  },
  {
    shape: "a chat_messages value on another step",
    attributes: {
      ...agent,
      "langwatch.input": json({ type: "chat_messages", value: [user, callTurn] }),
    },
  },
  {
    shape: "a tool message in any other list on another step",
    attributes: {
      ...agent,
      "input.value": json([user, toolTurn, { role: "critic", content: "c" }, "note"]),
    },
  },
  {
    shape: "the tool calls of a named entry in any other list on another step",
    attributes: {
      ...agent,
      "input.value": json([user, callTurn, { role: "critic", content: "c" }]),
    },
  },
  {
    shape: "a v4 message's toolInvocations",
    attributes: {
      "gen_ai.input.messages": json([
        user,
        { role: "assistant", content: "", toolInvocations: [{ args: GONE }] },
      ]),
    },
  },
  {
    shape: "a v4 tool-invocation part",
    attributes: inParts({
      type: "tool-invocation",
      toolInvocation: { toolCallId: "c1", args: GONE },
    }),
  },
  ...["additional_kwargs", "kwargs"].flatMap((field) =>
    ["tool", "function"].map((type) => ({
      shape: `a LangChain message of type ${type} with ${field}`,
      attributes: { "gen_ai.input.messages": json([user, { type, [field]: {}, content: GONE }]) },
    })),
  ),
  {
    shape: "the tool calls in a message's additional_kwargs",
    attributes: {
      "gen_ai.input.messages": json([
        user,
        {
          role: "assistant",
          content: "ok",
          additional_kwargs: { tool_calls: [{ arguments: GONE }] },
        },
      ]),
    },
  },
  {
    shape: "a numbered function turn",
    attributes: {
      "input.value.0.role": "user",
      "input.value.0.content": "ask",
      "input.value.1.role": "function",
      "input.value.1.content": GONE,
    },
  },
  {
    shape: "a numbered turn's function_call",
    attributes: {
      ...llm,
      "llm.input_messages.0.role": "assistant",
      "llm.input_messages.0.function_call.arguments": GONE,
    },
  },
  {
    shape: "the function_call of a named entry in any other list on another step",
    attributes: {
      ...agent,
      "input.value": json([
        user,
        { role: "assistant", function_call: { arguments: GONE } },
        { role: "critic", content: "c" },
      ]),
    },
  },
  {
    shape: "the tool calls of an entry named by its type in any other list on another step",
    attributes: {
      ...agent,
      "input.value": json([
        user,
        { type: "assistant_turn", tool_calls: [{ arguments: GONE }] },
        { role: "critic", content: "c" },
      ]),
    },
  },
  {
    shape: "a tool step's message event content",
    attributes: { "langwatch.span.type": "tool" },
    events: [{ name: "gen_ai.assistant.message", attributes: { content: GONE } }],
  },
  ...WHOLE_KEYS.map((key) => ({ shape: `the attribute ${key}`, attributes: { [key]: GONE } })),
  {
    shape: "a tool step's input and output",
    attributes: { "langwatch.span.type": "tool", input: GONE, output: GONE },
  },
  ...MESSAGE_EVENTS.flatMap((name) => [
    {
      shape: `${name}'s tool_calls`,
      attributes: {},
      events: [{ name, attributes: { tool_calls: json([{ arguments: GONE }]) } }],
    },
    {
      shape: `a tool part in ${name}'s content`,
      attributes: {},
      events: [
        { name, attributes: { content: json([{ text: "ok" }, { toolUse: { input: GONE } }]) } },
      ],
    },
    {
      shape: `${name}'s message`,
      attributes: {},
      events: [{ name, attributes: { message: json(callTurn) } }],
    },
    {
      shape: `${name}'s gen_ai.event.content`,
      attributes: {},
      events: [{ name, attributes: { "gen_ai.event.content": json(callTurn) } }],
    },
  ]),
  {
    shape: "a gen_ai.tool.message's content",
    attributes: {},
    events: [{ name: "gen_ai.tool.message", attributes: { content: GONE } }],
  },
];

const dropsTools: ResolvedDataPrivacy = {
  ...PLATFORM_DEFAULT_DATA_PRIVACY,
  categories: {
    ...PLATFORM_DEFAULT_DATA_PRIVACY.categories,
    tools: { ...PLATFORM_DEFAULT_DATA_PRIVACY.categories.tools, disposition: "drop" },
  },
};

const dropping = (categories: readonly ("output" | "tools")[]): ResolvedDataPrivacy => {
  const { output, tools } = PLATFORM_DEFAULT_DATA_PRIVACY.categories;
  const disposition = (name: "output" | "tools") =>
    categories.includes(name) ? ("drop" as const) : ("capture" as const);

  return {
    ...PLATFORM_DEFAULT_DATA_PRIVACY,
    categories: {
      ...PLATFORM_DEFAULT_DATA_PRIVACY.categories,
      output: { ...output, disposition: disposition("output") },
      tools: { ...tools, disposition: disposition("tools") },
    },
  };
};

const service = OtlpSpanContentDropService.create({
  dataPrivacy: { getResolvedForProject: () => Promise.reject(new Error("not resolved here")) },
  nativePolicyEnforced: true,
});

describe("OtlpSpanContentDropService over every shape the docs name", () => {
  describe("given tool calls set to Dropped", () => {
    describe.each(SHAPES.map((shape) => [shape.shape, shape] as const))(
      "when a span holds %s",
      (_name, shape) => {
        /** @scenario "A dropped tools category removes the tool parts of every covered format" */
        it("stores none of it", () => {
          const span = spanOf({
            name: shape.shape,
            spanName: "step",
            attributes: shape.attributes,
            events: shape.events,
            hasText: false,
          });
          expect(JSON.stringify(span)).toContain(GONE);

          service.stripSpanContent({ span, policy: dropsTools });

          expect(JSON.stringify(span)).not.toContain(GONE);
        });
      },
    );
  });

  describe("given a tool step format with tool calls set to Dropped", () => {
    describe.each(
      TOOL_CALL_FORMATS.filter((format) => !format.hasText).map(
        (format) => [format.name, format] as const,
      ),
    )("when %s is stripped", (_name, format) => {
      /** @scenario "A step marked as a tool loses its input and output" */
      it("keeps the step's name, its type and its times", () => {
        const span = {
          ...spanOf(format),
          startTimeUnixNano: { low: 1_700_000_000, high: 412 },
          endTimeUnixNano: { low: 1_700_500_000, high: 412 },
        };
        const before = {
          name: span.name,
          start: span.startTimeUnixNano,
          end: span.endTimeUnixNano,
        };
        expect(stepKindOf(span)).toBe("tool");

        service.stripSpanContent({ span, policy: dropsTools });

        expect({
          name: span.name,
          start: span.startTimeUnixNano,
          end: span.endTimeUnixNano,
        }).toEqual(before);
        expect(stepKindOf(span)).toBe("tool");
      });
    });
  });

  describe.each([[["tools"]], [["output"]], [["output", "tools"]]] as const)(
    "given a tool step's gen_ai.choice event and %j set to Dropped",
    (categories) => {
      /** @scenario "A tool step's answer event loses its message once" */
      it("removes the message once and keeps the finish reason", () => {
        const span = spanOf({
          name: "tool answer event",
          spanName: "execute_tool lookup",
          attributes: { "gen_ai.operation.name": "execute_tool" },
          events: [
            { name: "gen_ai.choice", attributes: { message: GONE, finish_reason: "end_turn" } },
          ],
          hasText: false,
        });
        expect(stepKindOf(span)).toBe("tool");

        const result = service.stripSpanContent({ span, policy: dropping(categories) });

        expect(span.events[0]?.attributes.map(({ key }) => key)).toEqual(["finish_reason"]);
        expect(result.droppedCount).toBe(1);
      });
    },
  );
});
