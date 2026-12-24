import {
  PLATFORM_DEFAULT_DATA_PRIVACY,
  PRIVACY_DROPPED_MARKER_ATTR,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { describe, expect, it } from "vitest";

import { OtlpSpanContentDropService } from "../otlp-span-content-drop.service.ts";

/**
 * Spec: modules/data-privacy/specs/span-content-drop.feature
 */

type DroppedCategory = "system" | "tools";

function dropping(dropped: DroppedCategory[]): ResolvedDataPrivacy {
  const categories = { ...PLATFORM_DEFAULT_DATA_PRIVACY.categories };
  for (const category of dropped) {
    categories[category] = { ...categories[category], disposition: "drop" };
  }

  return { ...PLATFORM_DEFAULT_DATA_PRIVACY, categories };
}

const attributesOf = (values: Record<string, string>): OtlpSpan["attributes"] =>
  Object.entries(values).map(([key, stringValue]) => ({ key, value: { stringValue } }));

const valuesOf = (attributes: OtlpSpan["attributes"]) =>
  Object.fromEntries(attributes.map((attr) => [attr.key, attr.value.stringValue]));

function strip({
  attributes = {},
  event = { name: "event", attributes: {} },
  dropped = ["tools"],
}: {
  attributes?: Record<string, string>;
  event?: { name: string; attributes: Record<string, string> };
  dropped?: DroppedCategory[];
}) {
  const time = { low: 0, high: 0 };
  const span: OtlpSpan = {
    traceId: "trace-1",
    spanId: "span-1",
    name: "chat",
    kind: 1,
    startTimeUnixNano: time,
    endTimeUnixNano: time,
    attributes: attributesOf(attributes),
    events: [
      {
        name: event.name,
        timeUnixNano: time,
        attributes: attributesOf(event.attributes),
        droppedAttributesCount: 0,
      },
    ],
    links: [],
    status: {},
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
  const service = OtlpSpanContentDropService.create({
    dataPrivacy: {
      getResolvedForProject: () => Promise.reject(new Error("the strip resolves no policy")),
    },
    nativePolicyEnforced: true,
  });
  service.stripSpanContent({ span, policy: dropping(dropped) });
  const { [PRIVACY_DROPPED_MARKER_ATTR]: _marker, ...kept } = valuesOf(span.attributes);

  return { attributes: kept, event: valuesOf(span.events[0]!.attributes) };
}

/** Strips one JSON value under one key and reads it back. */
function stripJson(key: string, value: unknown): unknown {
  const stripped = strip({ attributes: { [key]: JSON.stringify(value) } }).attributes[key];

  return JSON.parse(stripped ?? "null");
}

const toolUse = { toolUseId: "c1", name: "search", input: { ref: "toolvalue" } };
const toolResult = { toolUseId: "c1", content: [{ text: "toolvalue" }] };
const calls = [{ id: "c1", function: { name: "search", arguments: "toolvalue" } }];
const toolTurn = { role: "tool", tool_call_id: "c1", content: "toolvalue" };
const said = { role: "assistant", content: "Let me check" };

describe("OtlpSpanContentDropService message shapes", () => {
  describe("given a policy dropping tool calls", () => {
    describe("when a turn holds text and tool parts in different fields", () => {
      /** @scenario "A turn keeps its text when its tool parts are removed" */
      it("keeps the text of a turn whose parts were all tool parts", () => {
        const parts = [{ type: "tool_call", arguments: "toolvalue" }];

        expect(stripJson("gen_ai.output.messages", [{ ...said, parts }])).toEqual([
          { ...said, parts: [] },
        ]);
      });

      it("keeps the parts of a turn whose content was all tool blocks", () => {
        const content = [{ type: "tool_use", input: "toolvalue" }];
        const parts = [{ type: "text", content: "Let me check" }];

        expect(
          stripJson("gen_ai.output.messages", [{ role: "assistant", parts, content }]),
        ).toEqual([{ role: "assistant", parts, content: [] }]);
      });

      it("keeps text held in a field it does not know", () => {
        const turn = { role: "assistant", refusal: "I cannot do that" };

        expect(stripJson("gen_ai.output.messages", [{ ...turn, tool_calls: calls }])).toEqual([
          turn,
        ]);
      });
    });

    describe("when tool content arrives in a known message shape", () => {
      /** @scenario "A dropped tools category strips tool content from every known message shape" */
      it("removes Bedrock blocks, which carry no type", () => {
        expect(
          stripJson("gen_ai.input.messages", [
            { role: "assistant", content: [{ text: "Let me check" }, { toolUse }] },
            { role: "user", content: [{ toolResult }] },
          ]),
        ).toEqual([{ role: "assistant", content: [{ text: "Let me check" }] }]);
      });

      it("keeps text that shares a Bedrock block with a tool call", () => {
        expect(
          stripJson("gen_ai.input.messages", [
            { role: "assistant", content: [{ text: "Let me check", toolUse }] },
          ]),
        ).toEqual([{ role: "assistant", content: [{ text: "Let me check" }] }]);
      });

      it("removes the tool calls of a lone message", () => {
        expect(stripJson("langwatch.output", { ...said, tool_calls: calls })).toEqual(said);
        expect(stripJson("langwatch.output", { ...said, toolCalls: calls })).toEqual(said);
      });

      it("removes a lone tool message", () => {
        expect(stripJson("langwatch.output", toolTurn)).toEqual([]);
      });

      it("removes the tool calls of response choices", () => {
        const choice = { index: 0, finish_reason: "tool_calls" };

        expect(
          stripJson("output.value", {
            id: "r1",
            choices: [{ ...choice, message: { ...said, tool_calls: calls } }],
          }),
        ).toEqual({ id: "r1", choices: [{ ...choice, message: said }] });
      });

      it("removes the tool calls and tool turns of wrapped messages", () => {
        expect(
          stripJson("gen_ai.input.messages", [
            { message: { content: "Let me check", tool_calls: calls } },
            { message: { role: "tool", content: "toolvalue" } },
          ]),
        ).toEqual([{ message: { content: "Let me check" } }]);
      });

      it("removes the tool calls beside a wrapped message", () => {
        expect(
          stripJson("gen_ai.input.messages", [
            { message: said, tool_calls: calls },
            { message: toolTurn, tool_calls: calls },
          ]),
        ).toEqual([{ message: said }]);
      });

      it("removes tool blocks from a bare list of blocks", () => {
        const text = { type: "text", text: "Let me check" };

        expect(
          stripJson("langwatch.output", [
            text,
            { type: "tool_use", id: "c1", input: "toolvalue" },
            { toolUse },
          ]),
        ).toEqual([text]);
      });

      it.each([
        ["tool_use_id", { type: "tool_result", tool_use_id: "c1", content: "toolvalue" }],
        ["toolCallId", { type: "tool-error", toolCallId: "c1", error: "toolvalue" }],
        ["id and arguments", { type: "tool_call", id: "c1", arguments: "toolvalue" }],
        ["id and response", { type: "tool_call_response", id: "c1", response: "toolvalue" }],
        ["id and output", { type: "function_call_output", id: "c1", output: "toolvalue" }],
      ])("removes a bare block identified by its %s", (_fields, block) => {
        const text = { type: "text", text: "Let me check" };

        expect(stripJson("langwatch.output", [text, block])).toEqual([text]);
      });

      it.each(["id", "name", "type", "status", "finish_reason"])(
        "removes a turn left with only its role and %s",
        (field) => {
          const turn = { role: "assistant", [field]: "x", tool_calls: calls };

          expect(stripJson("gen_ai.output.messages", [said, turn])).toEqual([said]);
        },
      );

      it.each(["args", "input", "result", "output"])(
        "removes a toolCalls entry with a toolName and %s",
        (field) => {
          const toolCalls = [{ toolName: "search", [field]: "toolvalue" }];

          expect(stripJson("ai.response", { text: "Let me check", toolCalls })).toEqual({
            text: "Let me check",
          });
        },
      );

      it("removes the calls and results of a Vercel AI SDK response", () => {
        expect(
          stripJson("ai.response", {
            text: "Let me check",
            toolCalls: [{ toolCallId: "c1", args: "toolvalue" }],
            toolResults: [{ toolCallId: "c1", result: "toolvalue" }],
          }),
        ).toEqual({ text: "Let me check" });
      });

      it("removes function call items", () => {
        expect(
          stripJson("gen_ai.input.messages", [
            said,
            { type: "function_call", call_id: "c1", arguments: "toolvalue" },
            { type: "function_call_output", call_id: "c1", output: "toolvalue" },
            { type: "function_call", name: "search", arguments: "toolvalue" },
            { type: "tool_call_response", id: "c1", result: "toolvalue" },
          ]),
        ).toEqual([said]);
      });

      it("removes tool errors and function turns", () => {
        const error = { type: "tool-error", toolCallId: "c1", error: "toolvalue" };
        const text = { type: "text", text: "Let me check" };

        expect(
          stripJson("gen_ai.input.messages", [
            { role: "assistant", content: [text, error] },
            { role: "function", name: "search", content: "toolvalue" },
          ]),
        ).toEqual([{ role: "assistant", content: [text] }]);
      });

      it("reads past a message whose tool_calls is null", () => {
        const withoutCalls = { ...said, tool_calls: null };

        expect(stripJson("gen_ai.output.messages", [withoutCalls, toolTurn])).toEqual([
          withoutCalls,
        ]);
      });

      it("removes the legacy function_call of a message", () => {
        const call = { name: "search", arguments: "toolvalue" };

        expect(stripJson("gen_ai.output.messages", [{ ...said, function_call: call }])).toEqual([
          said,
        ]);
      });
    });

    describe("when a lone message or conversation sits inside a wrapper object", () => {
      /** @scenario "A dropped tools category strips a message held inside a wrapper object" */
      it("removes its tool calls and tool turns and keeps the text", () => {
        const message = { ...said, tool_calls: calls };
        const cases = [
          [{ value: message }, { value: said }],
          [{ value: { messages: [message, toolTurn] } }, { value: { messages: [said] } }],
          [{ value: { choices: [{ message }] } }, { value: { choices: [{ message: said }] } }],
          [{ value: toolTurn }, { value: [] }],
          [{ message }, { message: said }],
          [{ message: toolTurn }, {}],
        ];
        for (const [sent, kept] of cases) {
          expect(stripJson("langwatch.output", { type: "json", ...sent })).toEqual({
            type: "json",
            ...kept,
          });
        }
      });
    });

    describe("when list entries carry no role", () => {
      /** @scenario "A list entry without a role is never deleted for its tool field" */
      it("keeps every entry and removes only real tool calls", () => {
        const row = { id: "1", name: "Nightly", status: "ok" };
        const rows = [
          { ...row, toolCalls: [{ count: 3 }] },
          { ...row, toolResults: [{ count: 3 }] },
          { ...row, tool_calls: [{ id: "c1", count: 3 }] },
        ];
        const toolCalls = [{ toolCallId: "c1", toolName: "search", args: "toolvalue" }];

        expect(stripJson("langwatch.input", rows)).toEqual(rows);
        expect(
          stripJson("langwatch.input", [
            { ...row, toolCalls },
            { ...row, tool_calls: calls },
            { ...row, tool_calls: [{ id: "c1", name: "search", args: "toolvalue" }] },
          ]),
        ).toEqual([row, row, row]);
      });

      it.each([
        ["custom tool calls", [{ id: "c1", custom: { name: "search", input: "toolvalue" } }]],
        ["calls with an id, name and input", [{ id: "c1", name: "search", input: "toolvalue" }]],
        ["calls with a name and parameters", [{ name: "search", parameters: "toolvalue" }]],
        ["calls held in a JSON string", JSON.stringify(calls)],
      ])("removes %s and keeps the text", (_shape, toolCalls) => {
        const entry = { content: "Let me check" };

        expect(stripJson("langwatch.input", [{ ...entry, tool_calls: toolCalls }])).toEqual([
          entry,
        ]);
      });
    });

    describe("when a value only shares a type or role with tool content", () => {
      /** @scenario "A row that only shares a type or role with tool content is kept" */
      it("leaves the value byte for byte", () => {
        const values = [
          [
            { type: "function_call", customer: "Bob", minutes: 3 },
            { type: "sms", customer: "Bob" },
          ],
          [{ type: "tool_use", id: "7", customer: "Bob" }],
          [{ type: "tool_use", input: "x", customer: "Bob" }],
          { day: "Mon", toolCalls: [{ toolName: "search", count: 3 }] },
          [{ toolUse: { input: "manual", hours: 3 } }],
          { content: [{ type: "tool_call", customer: "Bob" }] },
          { role: "tool", name: "hammer", content: "steel head" },
          { value: { role: "tool", name: "hammer", content: "steel head" } },
          { message: { role: "tool", name: "hammer", content: "steel head" } },
        ].map((value) => JSON.stringify(value));
        for (const value of values) {
          const attributes = { "langwatch.input": value, "langwatch.output": value };

          expect(strip({ attributes }).attributes).toEqual(attributes);
        }
      });
    });

    describe("when a value is not a chat message", () => {
      /** @scenario "Ordinary JSON that shares a key name with a message is left alone" */
      it("leaves the value byte for byte", () => {
        const values = [
          '{ "message": "Where is my teapot?" }',
          '{ "message": {"text": "hi", "toolUse": "often"} }',
          '[ {"message": {"content": "hi"}, "tool_calls": 3} ]',
          '{ "choices": [{"role": "tool", "label": "Hammer"}] }',
          '{ "role": "tool", "label": "Hammer" }',
          '{ "toolCalls": 3, "function_call": "none" }',
          '{ "role": "user", "content": "hi", "tool_calls": [] }',
          '[ {"toolUse": {"hours": 3}} ]',
          '[ {"content": "hi", "fields": [{"id": "1", "name": "City", "input": "Oslo"}]} ]',
          '{ "message": {"tool_calls": ',
        ];
        for (const value of values) {
          expect(strip({ attributes: { "langwatch.input": value } }).attributes).toEqual({
            "langwatch.input": value,
          });
        }
      });
    });

    describe("when a model step carries flattened messages", () => {
      /** @scenario "A dropped tools category strips flattened tool calls and tool messages" */
      it("removes tool calls and the content of tool messages", () => {
        const kept = {
          "llm.input_messages.0.message.role": "user",
          "llm.input_messages.0.message.content": "Where is my teapot?",
          "llm.input_messages.1.message.role": "tool",
          "llm.input_messages.10.message.content": "Thank you",
          "llm.output_messages.0.message.content": "Let me check",
          "gen_ai.completion.0.content": "Let me check",
        };
        const call = "message.tool_calls.0.tool_call.function.arguments";

        expect(
          strip({
            attributes: {
              ...kept,
              "llm.input_messages.1.message.content": "toolvalue",
              "llm.input_messages.1.message.contents.0.message_content.text": "toolvalue",
              [`llm.input_messages.2.${call}`]: "toolvalue",
              [`llm.output_messages.0.${call}`]: "toolvalue",
              "llm.output_messages.1.message.tool_calls": "toolvalue",
              "llm.output_messages.1.message.function_call_arguments_json": "toolvalue",
              "gen_ai.completion.0.tool_calls.0.arguments": "toolvalue",
            },
          }).attributes,
        ).toEqual(kept);
      });
    });

    describe("when a model step's message event carries tool blocks", () => {
      /** @scenario "A dropped tools category strips tool blocks from message events" */
      it("removes them from the event and keeps the text", () => {
        const text = { text: "Let me check" };
        const value = JSON.stringify([text, { toolUse }, { toolResult }]);
        const events = [
          ["gen_ai.choice", "message"],
          ["gen_ai.assistant.message", "content"],
          ["gen_ai.user.message", "content"],
          ["gen_ai.assistant.message", "gen_ai.content"],
          ["gen_ai.assistant.message", "gen_ai.event.content"],
          ["gen_ai.assistant.message", "gen_ai.prompt.content"],
          ["gen_ai.assistant.message", "text"],
        ] as const;
        for (const [name, key] of events) {
          const stripped = strip({ event: { name, attributes: { id: "e1", [key]: value } } });

          expect(stripped.event, name).toEqual({ id: "e1", [key]: JSON.stringify([text]) });
        }
      });

      /** @scenario "A dropped tools category strips tool call attributes from message events" */
      it("removes tool call attributes and keeps the text beside them", () => {
        const kept = { role: "assistant", content: "Let me check" };
        for (const name of ["gen_ai.assistant.message", "gen_ai.choice"]) {
          const attributes = {
            ...kept,
            tool_calls: JSON.stringify(calls),
            "tool_calls.0.function.arguments": "toolvalue",
            function_call: "toolvalue",
          };

          expect(strip({ event: { name, attributes } }).event, name).toEqual(kept);
        }
      });
    });
  });

  describe("given a policy dropping only system instructions", () => {
    const system = { role: "system", content: "Be brief" };
    const conversation = [system, { role: "user", content: "Where is my teapot?" }];

    describe("when a system turn sits outside a conversation list", () => {
      /** @scenario "Dropping only system instructions reaches no further than a conversation list" */
      it("leaves the value byte for byte", () => {
        const values = [
          system,
          { messages: conversation },
          { message: system },
          { choices: [{ message: system }] },
          { value: { messages: conversation } },
          [{ message: system }],
        ].map((value) => JSON.stringify(value));
        for (const value of values) {
          const attributes = { "langwatch.input": value };

          expect(strip({ attributes, dropped: ["system"] }).attributes).toEqual(attributes);
        }
      });

      it("leaves Pydantic AI history and message events byte for byte", () => {
        const value = JSON.stringify(conversation);
        const attributes = { "pydantic_ai.all_messages": value };
        const event = { name: "gen_ai.user.message", attributes: { content: value } };

        expect(strip({ attributes, event, dropped: ["system"] })).toEqual({
          attributes,
          event: event.attributes,
        });
      });
    });

    describe("when tool calls are dropped as well", () => {
      /** @scenario "Dropping tool calls as well does not widen the system drop" */
      it("removes system turns only from a conversation list", () => {
        const messages = [...conversation, toolTurn];
        const attributes = {
          "langwatch.input": JSON.stringify(messages),
          "langwatch.output": JSON.stringify({ messages }),
          "pydantic_ai.all_messages": JSON.stringify(messages),
        };

        expect(strip({ attributes, dropped: ["system", "tools"] }).attributes).toEqual({
          "langwatch.input": JSON.stringify(conversation.slice(1)),
          "langwatch.output": JSON.stringify({ messages: conversation }),
          "pydantic_ai.all_messages": JSON.stringify(conversation),
        });
      });
    });
  });
});
