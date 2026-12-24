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

function dropping(category: "system" | "tools"): ResolvedDataPrivacy {
  const { categories } = PLATFORM_DEFAULT_DATA_PRIVACY;

  return {
    ...PLATFORM_DEFAULT_DATA_PRIVACY,
    categories: { ...categories, [category]: { ...categories[category], disposition: "drop" } },
  };
}

const attributesOf = (values: Record<string, string>): OtlpSpan["attributes"] =>
  Object.entries(values).map(([key, stringValue]) => ({ key, value: { stringValue } }));

const valuesOf = (attributes: OtlpSpan["attributes"]) =>
  Object.fromEntries(attributes.map((attr) => [attr.key, attr.value.stringValue]));

function strip({
  attributes = {},
  event = { name: "event", attributes: {} },
  category = "tools",
}: {
  attributes?: Record<string, string>;
  event?: { name: string; attributes: Record<string, string> };
  category?: "system" | "tools";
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
  service.stripSpanContent({ span, policy: dropping(category) });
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
      });

      it("removes a lone tool message", () => {
        expect(stripJson("langwatch.output", { role: "tool", content: "toolvalue" })).toEqual([]);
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

      it("removes tool blocks from a bare list of blocks", () => {
        const text = { type: "text", text: "Let me check" };

        expect(
          stripJson("langwatch.output", [
            text,
            { type: "tool_use", input: "toolvalue" },
            { toolUse },
          ]),
        ).toEqual([text]);
      });

      it("removes the calls and results of a Vercel AI SDK response", () => {
        expect(
          stripJson("ai.response", {
            text: "Let me check",
            toolCalls: [{ toolCallId: "c1", args: "toolvalue" }],
            toolResults: [{ toolCallId: "c1", result: "toolvalue" }],
          }),
        ).toEqual({ text: "Let me check" });
      });

      it("removes OpenAI Responses function call items", () => {
        expect(
          stripJson("gen_ai.input.messages", [
            said,
            { type: "function_call", call_id: "c1", arguments: "toolvalue" },
            { type: "function_call_output", call_id: "c1", output: "toolvalue" },
          ]),
        ).toEqual([said]);
      });

      it("removes the legacy function_call of a message", () => {
        const call = { name: "search", arguments: "toolvalue" };

        expect(stripJson("gen_ai.output.messages", [{ ...said, function_call: call }])).toEqual([
          said,
        ]);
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
        ] as const;
        for (const [name, key] of events) {
          const stripped = strip({ event: { name, attributes: { id: "e1", [key]: value } } });

          expect(stripped.event, name).toEqual({ id: "e1", [key]: JSON.stringify([text]) });
        }
      });
    });
  });

  describe("given a policy dropping only system instructions", () => {
    describe("when an agent step carries Pydantic AI history", () => {
      /** @scenario "A dropped system category strips system turns from Pydantic AI history" */
      it("removes the system turns and leaves the rest", () => {
        const key = "pydantic_ai.all_messages";
        const rest = [
          { role: "user", parts: [{ type: "text", content: "Where is my teapot?" }] },
          { role: "assistant", parts: [{ type: "tool_call", id: "c1", arguments: "{}" }] },
        ];
        const system = { role: "system", parts: [{ type: "text", content: "Be brief" }] };

        expect(
          strip({ attributes: { [key]: JSON.stringify([system, ...rest]) }, category: "system" })
            .attributes,
        ).toEqual({ [key]: JSON.stringify(rest) });
      });
    });
  });
});
