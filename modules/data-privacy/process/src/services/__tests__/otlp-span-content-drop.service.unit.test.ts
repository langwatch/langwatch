import {
  EMPTY_AUDIENCE,
  PLATFORM_DEFAULT_DATA_PRIVACY,
  PRIVACY_DROPPED_ATTRIBUTES_MARKER_ATTR,
  PRIVACY_DROPPED_MARKER_ATTR,
  type ContentCategory,
  type Disposition,
  type ResolvedDataPrivacy,
} from "@langwatch/data-privacy-contract";
import type { OtlpSpan } from "@langwatch/otlp/trace-request";
import { describe, expect, it, vi } from "vitest";

import type { DataPrivacyResolutionService } from "../data-privacy-resolution.service.ts";
import { OtlpSpanContentDropService } from "../otlp-span-content-drop.service.ts";

/** A resolver built from one function, so a test states only what it answers. */
function resolverOf(
  resolve: (input: { projectId: string }) => Promise<ResolvedDataPrivacy> | ResolvedDataPrivacy,
): Pick<DataPrivacyResolutionService, "getResolvedForProject"> {
  return new (class implements Pick<DataPrivacyResolutionService, "getResolvedForProject"> {
    async getResolvedForProject(input: { projectId: string }): Promise<ResolvedDataPrivacy> {
      return resolve(input);
    }
  })();
}

/**
 * Spec: modules/data-privacy/specs/span-content-drop.feature
 */

function policy(
  categories: Partial<Record<ContentCategory, Disposition>> = {},
  rules: { pattern: string; disposition: "drop" | "restrict" }[] = [],
): ResolvedDataPrivacy {
  const customAttributes: ResolvedDataPrivacy["customAttributes"] = rules.map((rule) => ({
    ...rule,
    audience: EMPTY_AUDIENCE,
  }));
  const resolved: ResolvedDataPrivacy = {
    ...PLATFORM_DEFAULT_DATA_PRIVACY,
    categories: { ...PLATFORM_DEFAULT_DATA_PRIVACY.categories },
    customAttributes,
  };
  for (const [category, disposition] of Object.entries(categories)) {
    resolved.categories[category as ContentCategory] = {
      ...resolved.categories[category as ContentCategory],
      disposition,
    };
  }
  return resolved;
}

function span(
  attributes: { key: string; value: { stringValue?: string } }[],
  events: { attributes: { key: string; value: { stringValue?: string } }[] }[] = [],
): OtlpSpan {
  return {
    traceId: "trace-1",
    spanId: "span-1",
    name: "llm-call",
    kind: 1,
    startTimeUnixNano: { low: 0, high: 0 },
    endTimeUnixNano: { low: 1_000_000, high: 0 },
    attributes,
    events: events.map((event) => ({
      name: "event",
      timeUnixNano: { low: 0, high: 0 },
      attributes: event.attributes,
      droppedAttributesCount: 0,
    })),
    links: [],
    status: {},
    droppedAttributesCount: 0,
    droppedEventsCount: 0,
    droppedLinksCount: 0,
  };
}

interface RecordedStep {
  name: string;
  attributes: Record<string, string>;
  event?: { name: string; attributes: Record<string, string> };
}

const attributesOf = (values: Record<string, string>) =>
  Object.entries(values).map(([key, stringValue]) => ({ key, value: { stringValue } }));

function recordedSpan({ name, attributes, event }: RecordedStep): OtlpSpan {
  const target = span(
    attributesOf(attributes),
    event ? [{ attributes: attributesOf(event.attributes) }] : [],
  );
  target.name = name;
  if (event) target.events[0]!.name = event.name;
  return target;
}

const toolOutput = {
  bash_command: "cat made-up.txt",
  output: "made-up stdout",
  content: "made-up file body",
  diff: '[{"oldStart":1,"newStart":1,"lines":["+made-up line"]}]',
  file_path: "/work/made-up.txt",
};

/** Tool steps as each SDK sends them; every piece of tool content says "made-up". */
const recordedToolSteps: RecordedStep[] = [
  {
    name: "claude_code.tool",
    attributes: {
      tool_name: "Bash",
      full_command: "cat made-up.txt",
      file_path: "/work/made-up.txt",
    },
    event: { name: "tool.output", attributes: toolOutput },
  },
  {
    name: "execute_tool search",
    attributes: {
      "gen_ai.system": "strands-agents",
      "gen_ai.operation.name": "execute_tool",
      "gen_ai.tool.name": "search",
    },
    event: {
      name: "gen_ai.choice",
      attributes: { id: "call-1", message: '[{"text":"made-up balance"}]' },
    },
  },
  {
    name: "execute_tool search",
    attributes: { "gen_ai.system": "strands-agents", "gen_ai.operation.name": "execute_tool" },
    event: {
      name: "gen_ai.tool.message",
      attributes: { role: "tool", id: "call-1", content: '{"account":"made-up"}' },
    },
  },
  {
    name: "execute_tool bash",
    attributes: {
      "gen_ai.operation.name": "execute_tool",
      "gen_ai.tool.name": "bash",
      "gen_ai.tool.call.arguments": '{"command":"cat made-up.txt"}',
      "github.copilot.tool.parameters.command": "cat made-up.txt",
      "gen_ai.tool.call.result": "made-up stdout",
    },
  },
  {
    name: "copilot_studio.tool_call",
    attributes: {
      "langwatch.span.type": "tool",
      tool_name: "lookup",
      full_command: '{"account":"made-up"}',
    },
  },
  {
    name: "pi.harness.tool",
    attributes: {
      "pi.tool.name": "read",
      "gen_ai.tool.call.arguments": '{"path":"/work/made-up.txt"}',
      "gen_ai.tool.call.result": "made-up file body",
    },
  },
];

const keys = (target: OtlpSpan): string[] => target.attributes.map((attr) => attr.key);

/**
 * The strip is pure: it resolves no policy and touches no database. This
 * service is built over a resolver that THROWS, so a strip that reached for one
 * would fail the test rather than quietly acquiring an I/O dependency.
 */
const pureDrop = (): OtlpSpanContentDropService =>
  OtlpSpanContentDropService.create({
    dataPrivacy: resolverOf(() => {
      throw new Error("the strip must not resolve a policy");
    }),
    nativePolicyEnforced: true,
  });
const marker = (target: OtlpSpan, key: string): string | null | undefined =>
  target.attributes.find((attr) => attr.key === key)?.value.stringValue;

describe("OtlpSpanContentDropService.stripSpanContent", () => {
  describe("given a policy dropping a content category", () => {
    describe("when a span carrying that category is stripped", () => {
      /** @scenario "A dropped category removes every key in its set" */
      it("removes the category's keys and keeps the metadata", () => {
        const target = span([
          { key: "gen_ai.prompt", value: { stringValue: "secret" } },
          { key: "input.value", value: { stringValue: "secret" } },
          { key: "gen_ai.usage.input_tokens", value: { stringValue: "12" } },
          { key: "gen_ai.completion", value: { stringValue: "kept" } },
        ]);

        const result = pureDrop().stripSpanContent({
          span: target,
          policy: policy({ input: "drop" }),
        });

        expect(keys(target)).toEqual([
          "gen_ai.usage.input_tokens",
          "gen_ai.completion",
          PRIVACY_DROPPED_MARKER_ATTR,
        ]);
        expect(result.droppedCount).toBe(2);
        expect(result.droppedCategories).toEqual(["input"]);
      });

      /** @scenario Metadata always survives a drop */
      it("keeps token, cost, model and latency metadata when every category is dropped", () => {
        const target = span([
          { key: "gen_ai.input.messages", value: { stringValue: "hello" } },
          { key: "gen_ai.output.messages", value: { stringValue: "hi there" } },
          { key: "gen_ai.system_instructions", value: { stringValue: "be nice" } },
          { key: "gen_ai.tool.call.arguments", value: { stringValue: "{}" } },
          { key: "gen_ai.usage.input_tokens", value: { stringValue: "12" } },
          { key: "gen_ai.usage.output_tokens", value: { stringValue: "8" } },
          { key: "gen_ai.request.model", value: { stringValue: "gpt-5-mini" } },
        ]);

        pureDrop().stripSpanContent({
          span: target,
          policy: policy({ input: "drop", output: "drop", system: "drop", tools: "drop" }),
        });

        expect(keys(target)).not.toContain("gen_ai.input.messages");
        expect(keys(target)).not.toContain("gen_ai.output.messages");
        expect(keys(target)).not.toContain("gen_ai.system_instructions");
        expect(keys(target)).not.toContain("gen_ai.tool.call.arguments");
        expect(keys(target)).toContain("gen_ai.usage.input_tokens");
        expect(keys(target)).toContain("gen_ai.usage.output_tokens");
        expect(keys(target)).toContain("gen_ai.request.model");
      });

      /** @scenario Each content category is dropped independently */
      it("drops only the requested category, leaving the others untouched", () => {
        const target = span([
          { key: "gen_ai.input.messages", value: { stringValue: "hello" } },
          { key: "gen_ai.output.messages", value: { stringValue: "hi" } },
          { key: "gen_ai.tool.call.arguments", value: { stringValue: "{}" } },
          { key: "gen_ai.tool.call.result", value: { stringValue: "ok" } },
        ]);

        pureDrop().stripSpanContent({
          span: target,
          policy: policy({ tools: "drop" }),
        });

        expect(keys(target)).toContain("gen_ai.input.messages");
        expect(keys(target)).toContain("gen_ai.output.messages");
        expect(keys(target)).not.toContain("gen_ai.tool.call.arguments");
        expect(keys(target)).not.toContain("gen_ai.tool.call.result");
      });

      /** @scenario A coding-agent's full request body is never stored when input is dropped */
      it("removes the raw request body carried under gen_ai.prompt but keeps the completion", () => {
        const target = span([
          { key: "gen_ai.prompt", value: { stringValue: "FULL RAW REQUEST BODY" } },
          { key: "gen_ai.completion", value: { stringValue: "the answer" } },
        ]);

        pureDrop().stripSpanContent({
          span: target,
          policy: policy({ input: "drop" }),
        });

        expect(keys(target)).not.toContain("gen_ai.prompt");
        expect(keys(target)).toContain("gen_ai.completion");
      });

      /** @scenario "The drop marker names the dropped categories in catalog order" */
      it("stamps the marker with the categories comma-joined", () => {
        const target = span([{ key: "gen_ai.prompt", value: { stringValue: "secret" } }]);

        pureDrop().stripSpanContent({
          span: target,
          policy: policy({ tools: "drop", input: "drop" }),
        });

        expect(marker(target, PRIVACY_DROPPED_MARKER_ATTR)).toBe("input,tools");
      });

      /** @scenario "A span event's attributes are dropped too" */
      it("strips the same keys from every event", () => {
        const target = span(
          [{ key: "gen_ai.usage.input_tokens", value: { stringValue: "12" } }],
          [{ attributes: [{ key: "gen_ai.prompt", value: { stringValue: "secret" } }] }],
        );

        const result = pureDrop().stripSpanContent({
          span: target,
          policy: policy({ input: "drop" }),
        });

        expect(target.events[0]!.attributes).toEqual([]);
        expect(result.droppedCount).toBe(1);
      });
    });
  });

  describe("given a policy dropping a role-based category", () => {
    describe("when the conversation still carries that role", () => {
      /**
       * @scenario "A dropped system category strips system turns from the conversation"
       * @scenario Dropping system instructions strips the system turn from the conversation
       *
       * Canonicalisation runs AFTER the drop and re-derives
       * `gen_ai.system_instructions` from the conversation, so removing only
       * the attribute would put the system prompt straight back.
       */
      it("removes the system messages from the chat array", () => {
        const target = span([
          {
            key: "langwatch.input",
            value: {
              stringValue: JSON.stringify([
                { role: "system", content: "you are a bank" },
                { role: "user", content: "hi" },
              ]),
            },
          },
        ]);

        const result = pureDrop().stripSpanContent({
          span: target,
          policy: policy({ system: "drop" }),
        });

        expect(marker(target, "langwatch.input")).toBe(
          JSON.stringify([{ role: "user", content: "hi" }]),
        );
        expect(result.droppedCount).toBe(1);
      });

      /**
       * @scenario "A dropped tools category strips tool turns and assistant tool_calls"
       * @scenario Dropping tool calls strips tool messages and assistant tool_calls
       */
      it("removes tool and function turns and the tool_calls key", () => {
        const target = span([
          {
            key: "langwatch.output",
            value: {
              stringValue: JSON.stringify({
                type: "chat_messages",
                value: [
                  { role: "assistant", content: "ok", tool_calls: [{ id: "1" }] },
                  { role: "tool", content: "result" },
                  { role: "function", content: "result" },
                  { role: "user", content: "hi" },
                ],
              }),
            },
          },
        ]);

        pureDrop().stripSpanContent({
          span: target,
          policy: policy({ tools: "drop" }),
        });

        expect(marker(target, "langwatch.output")).toBe(
          JSON.stringify({
            type: "chat_messages",
            value: [
              { role: "assistant", content: "ok" },
              { role: "user", content: "hi" },
            ],
          }),
        );
      });

      const text = { type: "text", content: "Where is my teapot?" };
      const reasoning = { type: "reasoning", content: "I should look it up" };
      const call = { type: "tool_call", id: "c1", arguments: { ref: "secretARG" } };
      const response = { type: "tool_call_response", id: "c1", result: "secretRES" };
      const genAi = [
        { role: "user", parts: [text] },
        { role: "assistant", parts: [reasoning, call] },
        { role: "user", parts: [response] },
      ];
      const genAiKept = [
        { role: "user", parts: [text] },
        { role: "assistant", parts: [reasoning] },
      ];
      const blocks = (toolUse: object, toolResult: object) => [
        { role: "assistant", content: [text, toolUse] },
        { role: "user", content: [toolResult] },
      ];
      const blocksKept = [{ role: "assistant", content: [text] }];
      const vercel = blocks(
        { type: "tool-call", toolCallId: "c1", input: { ref: "secretARG" } },
        { type: "tool-result", toolCallId: "c1", output: "secretRES" },
      );
      const anthropic = blocks(
        { type: "tool_use", id: "c1", input: { ref: "secretARG" } },
        { type: "tool_result", tool_use_id: "c1", content: "secretRES" },
      );

      /** @scenario "A dropped tools category strips tool parts and blocks from messages" */
      it.each([
        ["gen_ai.input.messages", genAi, genAiKept],
        ["gen_ai.output.messages", [{ role: "assistant", parts: [call] }], []],
        ["pydantic_ai.all_messages", genAi, genAiKept],
        ["gen_ai.input.messages", vercel, blocksKept],
        ["langwatch.input", anthropic, blocksKept],
        ["ai.prompt", { messages: vercel }, { messages: blocksKept }],
      ])("removes the tool parts from %s", (key, value, expected) => {
        const target = span([{ key, value: { stringValue: JSON.stringify(value) } }]);

        pureDrop().stripSpanContent({ span: target, policy: policy({ tools: "drop" }) });

        expect(marker(target, key)).toBe(JSON.stringify(expected));
      });

      /** @scenario "A conversation with no tool part is stored byte for byte" */
      it("leaves a conversation with no tool part byte for byte", () => {
        const stringValue = `[ {"role": "assistant", "parts": []}, {"role":"user","content":[]} ]`;
        const target = span([{ key: "gen_ai.input.messages", value: { stringValue } }]);

        pureDrop().stripSpanContent({ span: target, policy: policy({ tools: "drop" }) });

        expect(marker(target, "gen_ai.input.messages")).toBe(stringValue);
      });

      /** @scenario "Tool parts are stored when nothing is dropped" */
      it("leaves tool parts alone without a drop rule", () => {
        const stringValue = JSON.stringify(genAi);
        const target = span([{ key: "gen_ai.input.messages", value: { stringValue } }]);

        pureDrop().stripSpanContent({ span: target, policy: policy() });

        expect(marker(target, "gen_ai.input.messages")).toBe(stringValue);
      });

      /** @scenario "A value that is not a conversation is left untouched" */
      it("leaves an unparseable chat-array value alone", () => {
        const target = span([{ key: "langwatch.input", value: { stringValue: "not json" } }]);

        pureDrop().stripSpanContent({
          span: target,
          policy: policy({ system: "drop" }),
        });

        expect(marker(target, "langwatch.input")).toBe("not json");
      });
    });
  });

  describe("given a policy dropping tool calls", () => {
    const secret = { stringValue: "secret" };
    /** One tool step per SDK: what types it and names the tool, then the keys holding content. */
    const toolSteps: {
      sdk: string;
      name?: string;
      kept: Record<string, string>;
      content: string[];
    }[] = [
      {
        sdk: "LangWatch",
        kept: { "langwatch.span.type": "tool", "gen_ai.tool.name": "search" },
        content: ["langwatch.input", "langwatch.output", "langwatch.params"],
      },
      {
        sdk: "OpenInference",
        kept: {
          "openinference.span.kind": "TOOL",
          "tool.name": "search",
          "input.mime_type": "application/json",
        },
        content: [
          "input.value",
          "output.value",
          "tool.parameters",
          "tool.parameters.query",
          "llm.input_messages.0.message.content",
          "llm.output_messages.0.message.content",
        ],
      },
      {
        sdk: "Traceloop",
        kept: { "traceloop.span.kind": "tool", "traceloop.entity.name": "search" },
        content: [
          "traceloop.entity.input",
          "traceloop.entity.output",
          "gen_ai.prompt.0.content",
          "gen_ai.completion.0.content",
        ],
      },
      {
        sdk: "Vercel AI SDK",
        name: "ai.toolCall",
        kept: { "ai.toolCall.name": "search", "ai.toolCall.id": "call-1" },
        content: ["ai.toolCall.args", "ai.toolCall.result"],
      },
      {
        sdk: "OpenTelemetry GenAI",
        kept: {
          "gen_ai.operation.name": "execute_tool",
          "gen_ai.tool.name": "search",
          "gen_ai.tool.call.id": "call-1",
          "gen_ai.tool.definitions": "[]",
          "gen_ai.usage.input_tokens": "12",
        },
        content: [
          "gen_ai.tool.call.arguments",
          "gen_ai.tool.call.result",
          "gen_ai.input.messages",
          "gen_ai.output.messages",
        ],
      },
      {
        sdk: "Google ADK",
        kept: { "gen_ai.operation.name": "execute_tool", "gcp.vertex.agent.session_id": "s-1" },
        content: ["gcp.vertex.agent.tool_call_args", "gcp.vertex.agent.tool_response"],
      },
      {
        sdk: "Mastra",
        kept: { "mastra.span.type": "tool_call", "mastra.metadata.threadId": "thread-1" },
        content: ["input", "output", "mastra.output", "mastra.tool_call.input"],
      },
      {
        sdk: "Claude Code",
        name: "claude_code.tool",
        kept: { tool_name: "Bash", "session.id": "s-1", result_tokens: "42" },
        content: ["full_command", "file_path"],
      },
      {
        sdk: "Strands",
        kept: {
          "gen_ai.system": "strands-agents",
          "gen_ai.operation.name": "execute_tool",
          "gen_ai.tool.name": "search",
          "gen_ai.tool.call.id": "call-1",
        },
        content: ["tool.result"],
      },
      {
        sdk: "GitHub Copilot",
        kept: {
          "gen_ai.operation.name": "execute_tool",
          "gen_ai.tool.name": "bash",
          "gen_ai.tool.type": "function",
          "process.exit.code": "0",
        },
        content: [
          "gen_ai.tool.call.arguments",
          "gen_ai.tool.call.result",
          "github.copilot.tool.parameters.command",
        ],
      },
      {
        sdk: "Copilot Studio and Genie",
        kept: { "langwatch.span.type": "tool", tool_name: "lookup" },
        content: ["full_command"],
      },
      {
        sdk: "pi",
        name: "pi.harness.tool",
        kept: { "pi.tool.name": "read", "pi.tool.call_id": "call-1", "pi.session.id": "s-1" },
        content: ["gen_ai.tool.call.arguments", "gen_ai.tool.call.result"],
      },
      {
        sdk: "Langy worker",
        kept: { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": "bash" },
        content: ["gen_ai.tool.arguments", "gen_ai.tool.result"],
      },
      {
        sdk: "Pydantic AI",
        name: "running tool",
        kept: { "gen_ai.operation.name": "execute_tool", "gen_ai.tool.name": "search" },
        content: ["tool_arguments", "tool_response"],
      },
    ];

    const contentOf = (contentKeys: string[]) => contentKeys.map((key) => ({ key, value: secret }));

    describe("when a tool step is stripped", () => {
      /** @scenario "A dropped tools category strips a tool step's input and output" */
      it("removes each SDK's arguments and result and keeps the rest", () => {
        for (const step of toolSteps) {
          const target = span(
            [...attributesOf(step.kept), ...contentOf(step.content)],
            [{ attributes: contentOf(step.content) }],
          );
          target.name = step.name ?? target.name;

          const result = pureDrop().stripSpanContent({
            span: target,
            policy: policy({ tools: "drop" }),
          });

          expect(keys(target), step.sdk).toEqual([
            ...Object.keys(step.kept),
            PRIVACY_DROPPED_MARKER_ATTR,
          ]);
          expect(target.events[0]!.attributes, step.sdk).toEqual([]);
          expect(result.droppedCount, step.sdk).toBe(step.content.length * 2);
          expect(result.droppedCategories, step.sdk).toEqual(["tools"]);
        }
      });

      it("removes the content of its message events and keeps their ids", () => {
        const target = span(attributesOf({ "gen_ai.operation.name": "execute_tool" }), [
          { attributes: [...attributesOf({ id: "call-1" }), { key: "message", value: secret }] },
        ]);
        target.events[0]!.name = "gen_ai.choice";

        pureDrop().stripSpanContent({ span: target, policy: policy({ tools: "drop" }) });

        expect(target.events[0]!.attributes.map((attr) => attr.key)).toEqual(["id"]);
      });

      /** @scenario "A dropped tools category strips a tool step's input and output" */
      it("leaves no tool content anywhere in the stored span", () => {
        for (const step of recordedToolSteps) {
          const target = recordedSpan(step);
          expect(JSON.stringify(target), step.name).toContain("made-up");

          pureDrop().stripSpanContent({ span: target, policy: policy({ tools: "drop" }) });

          expect(JSON.stringify(target), step.name).not.toContain("made-up");
        }
      });
    });

    describe("when a span that is not a tool step carries tool content", () => {
      /** @scenario "A tool's result on a model or agent step's events is removed" */
      it("removes Claude Code's tool output from the execution child", () => {
        const target = recordedSpan({
          name: "claude_code.tool.execution",
          attributes: { success: "true", full_command: "cat made-up.txt" },
          event: { name: "tool.output", attributes: toolOutput },
        });

        pureDrop().stripSpanContent({ span: target, policy: policy({ tools: "drop" }) });

        expect(keys(target)).toEqual(["success", PRIVACY_DROPPED_MARKER_ATTR]);
        expect(target.events[0]!.attributes).toEqual([]);
      });

      /** @scenario "A tool's result on a model or agent step's events is removed" */
      it("removes the tool result from Strands' cycle and keeps the model's answer", () => {
        const answer = JSON.stringify([{ text: "Let me look that up." }]);
        const target = recordedSpan({
          name: "execute_event_loop_cycle",
          attributes: { "gen_ai.system": "strands-agents", "event_loop.cycle_id": "c-1" },
          event: {
            name: "gen_ai.choice",
            attributes: {
              message: answer,
              "tool.result": '[{"toolResult":{"content":[{"text":"made-up balance"}]}}]',
            },
          },
        });

        pureDrop().stripSpanContent({ span: target, policy: policy({ tools: "drop" }) });

        expect(target.events[0]!.attributes).toEqual(attributesOf({ message: answer }));
        expect(JSON.stringify(target)).not.toContain("made-up");
      });

      it("changes nothing but the marker when the span carries no tool content", () => {
        const step = {
          name: "claude_code.llm_request",
          attributes: { model: "claude-opus-5", file_path: "/notes.md", "langwatch.input": "hi" },
          event: { name: "gen_ai.choice", attributes: { message: "hello", output: "hello" } },
        };
        const target = recordedSpan(step);

        pureDrop().stripSpanContent({ span: target, policy: policy({ tools: "drop" }) });

        const expected = recordedSpan(step);
        expected.attributes.push(...attributesOf({ [PRIVACY_DROPPED_MARKER_ATTR]: "tools" }));
        expect(target).toEqual(expected);
      });

      /** @scenario "A dropped tools category strips tool content keys from any span" */
      it("removes Pydantic AI's arguments and response when no operation is named", () => {
        const target = recordedSpan({
          name: "running tool",
          attributes: {
            "gen_ai.tool.name": "search",
            tool_arguments: '{"account":"made-up"}',
            tool_response: "made-up balance",
          },
        });

        pureDrop().stripSpanContent({ span: target, policy: policy({ tools: "drop" }) });

        expect(keys(target)).toEqual(["gen_ai.tool.name", PRIVACY_DROPPED_MARKER_ATTR]);
      });

      /** @scenario "A dropped tools category strips tool content keys from any span" */
      it("removes Mastra's tool call keys from a span typed as span", () => {
        const kept = {
          "langwatch.span.type": "span",
          "mastra.span.type": "tool_call",
          "mastra.output": "hello",
        };
        const target = recordedSpan({
          name: "tool call",
          attributes: {
            ...kept,
            "mastra.tool_call.input": "made-up",
            "mastra.tool_call.output": "made-up",
            "mastra.mcp_tool_call.input": "made-up",
            "mastra.mcp_tool_call.output": "made-up",
          },
        });

        pureDrop().stripSpanContent({ span: target, policy: policy({ tools: "drop" }) });

        expect(keys(target)).toEqual([...Object.keys(kept), PRIVACY_DROPPED_MARKER_ATTR]);
      });

      /** @scenario "A dropped tools category strips tool content keys from any span" */
      it("removes the tool content and keeps the span's own input and output", () => {
        const target = span(
          [
            ...attributesOf({
              "langwatch.span.type": "llm",
              "langwatch.input": "hi",
              "ai.response.text": "hello",
            }),
            ...contentOf([
              "ai.response.toolCalls",
              "gen_ai.tool.arguments",
              "gen_ai.tool.call.arguments",
              "gen_ai.tool.call.result",
              "gen_ai.tool.result",
              "github.copilot.tool.parameters.command",
            ]),
          ],
          [
            {
              attributes: [...attributesOf({ name: "search", id: "1" }), ...contentOf(["content"])],
            },
            { attributes: attributesOf({ content: "hi" }) },
          ],
        );
        target.events[0]!.name = "gen_ai.tool.message";
        target.events[1]!.name = "gen_ai.user.message";

        pureDrop().stripSpanContent({ span: target, policy: policy({ tools: "drop" }) });

        expect(keys(target)).toEqual([
          "langwatch.span.type",
          "langwatch.input",
          "ai.response.text",
          PRIVACY_DROPPED_MARKER_ATTR,
        ]);
        expect(target.events[0]!.attributes.map((attr) => attr.key)).toEqual(["name", "id"]);
        expect(target.events[1]!.attributes.map((attr) => attr.key)).toEqual(["content"]);
      });
    });

    describe("when a span declares a type that is not tool", () => {
      /** @scenario A span with an explicit type that is not tool keeps its input and output */
      it("keeps its input and output although it names a tool", () => {
        for (const type of ["llm", "agent", "chain", "guardrail", "module"]) {
          const target = span(
            attributesOf({
              "langwatch.span.type": type,
              "gen_ai.operation.name": "execute_tool",
              "langwatch.input": "hi",
              "langwatch.output": "hello",
            }),
          );

          pureDrop().stripSpanContent({ span: target, policy: policy({ tools: "drop" }) });

          expect(marker(target, "langwatch.input"), type).toBe("hi");
          expect(marker(target, "langwatch.output"), type).toBe("hello");
        }
      });
    });

    describe("when a tool step and an llm step of one trace are stripped", () => {
      /** @scenario Other steps of the same trace keep their input and output */
      it("removes only the tool step's input and output", () => {
        const drop = pureDrop();
        const step = (type: string) =>
          span(
            attributesOf({ "langwatch.span.type": type, "langwatch.input": "hi", output: "ok" }),
          );
        const tool = step("tool");
        const llm = step("llm");

        for (const target of [tool, llm]) {
          drop.stripSpanContent({ span: target, policy: policy({ tools: "drop" }) });
        }

        expect(keys(tool)).toEqual(["langwatch.span.type", PRIVACY_DROPPED_MARKER_ATTR]);
        expect(keys(llm)).toEqual([
          "langwatch.span.type",
          "langwatch.input",
          "output",
          PRIVACY_DROPPED_MARKER_ATTR,
        ]);
      });
    });
  });

  describe("given a policy that does not drop tool calls", () => {
    const toolStep = () =>
      span([
        { key: "langwatch.span.type", value: { stringValue: "tool" } },
        { key: "langwatch.input", value: { stringValue: "hi" } },
        { key: "langwatch.output", value: { stringValue: "ok" } },
        { key: "tool.parameters", value: { stringValue: "{}" } },
      ]);

    describe("when tool calls are captured or restricted", () => {
      /** @scenario A tool step is unchanged while tool calls are not dropped */
      it("leaves the tool step exactly as it arrived", () => {
        for (const disposition of ["capture", "restrict"] as const) {
          const target = toolStep();

          pureDrop().stripSpanContent({ span: target, policy: policy({ tools: disposition }) });

          expect(target, disposition).toEqual(toolStep());

          for (const step of recordedToolSteps) {
            const recorded = recordedSpan(step);

            pureDrop().stripSpanContent({ span: recorded, policy: policy({ tools: disposition }) });

            expect(recorded, `${step.name} ${disposition}`).toEqual(recordedSpan(step));
          }
        }
      });
    });

    describe("when only input or only output is dropped", () => {
      /** @scenario Dropping only input or output leaves a tool step's other content */
      it("removes that category's keys alone", () => {
        for (const category of ["input", "output"] as const) {
          const target = toolStep();

          pureDrop().stripSpanContent({ span: target, policy: policy({ [category]: "drop" }) });

          expect(keys(target), category).toEqual([
            ...keys(toolStep()).filter((key) => key !== `langwatch.${category}`),
            PRIVACY_DROPPED_MARKER_ATTR,
          ]);
        }
      });
    });
  });

  describe("given a policy with custom attribute rules", () => {
    describe("when a matching attribute is stripped", () => {
      /**
       * @scenario "Custom attribute rules drop by wildcard and name the keys"
       * @scenario A wildcard attribute rule drops every matching key
       */
      it("removes matching keys and lists their names in the second marker", () => {
        const target = span([
          { key: "my.secret.token", value: { stringValue: "shhh" } },
          { key: "my.secret.id", value: { stringValue: "shhh" } },
          { key: "my.public", value: { stringValue: "fine" } },
        ]);

        const result = pureDrop().stripSpanContent({
          span: target,
          policy: policy({}, [{ pattern: "my.secret.*", disposition: "drop" }]),
        });

        expect(keys(target)).toEqual(["my.public", PRIVACY_DROPPED_ATTRIBUTES_MARKER_ATTR]);
        expect(marker(target, PRIVACY_DROPPED_ATTRIBUTES_MARKER_ATTR)).toBe(
          "my.secret.token,my.secret.id",
        );
        expect(result.droppedAttributeKeys).toEqual(["my.secret.token", "my.secret.id"]);
      });

      /** @scenario Extra blacklisted attribute keys are dropped */
      it("removes an exact custom key without touching captured categories", () => {
        const target = span([
          { key: "http.request.body", value: { stringValue: "secret payload" } },
          { key: "gen_ai.input.messages", value: { stringValue: "hello" } },
        ]);

        pureDrop().stripSpanContent({
          span: target,
          policy: policy({}, [{ pattern: "http.request.body", disposition: "drop" }]),
        });

        expect(keys(target)).not.toContain("http.request.body");
        expect(keys(target)).toContain("gen_ai.input.messages");
      });

      /**
       * @scenario "The dropped-keys marker is capped"
       *
       * The marker lists key NAMES, never values, and a runaway attribute
       * namespace would otherwise put thousands of them on every span.
       */
      it("lists at most twenty keys", () => {
        const target = span(
          Array.from({ length: 25 }, (_unused, index) => ({
            key: `drop.me.${index}`,
            value: { stringValue: "x" },
          })),
        );

        pureDrop().stripSpanContent({
          span: target,
          policy: policy({}, [{ pattern: "drop.me.*", disposition: "drop" }]),
        });

        expect(marker(target, PRIVACY_DROPPED_ATTRIBUTES_MARKER_ATTR)?.split(",")).toHaveLength(20);
      });

      /** @scenario "A restrict rule is not a drop rule" */
      it("keeps an attribute whose rule only restricts it", () => {
        const target = span([{ key: "my.secret.token", value: { stringValue: "shhh" } }]);

        const result = pureDrop().stripSpanContent({
          span: target,
          policy: policy({}, [{ pattern: "my.secret.*", disposition: "restrict" }]),
        });

        expect(keys(target)).toEqual(["my.secret.token"]);
        expect(result.droppedCount).toBe(0);
      });
    });
  });

  describe("given a policy that drops nothing", () => {
    describe("when a span is stripped", () => {
      /** @scenario "A policy with no drop leaves the span exactly as it arrived" */
      it("stamps no marker and removes nothing", () => {
        const target = span([{ key: "gen_ai.prompt", value: { stringValue: "kept" } }]);

        const result = pureDrop().stripSpanContent({
          span: target,
          policy: policy({}),
        });

        expect(keys(target)).toEqual(["gen_ai.prompt"]);
        expect(result).toEqual({
          droppedCount: 0,
          droppedCategories: [],
          droppedAttributeKeys: [],
        });
      });
    });
  });
});

describe("OtlpSpanContentDropService.dropSpanContent", () => {
  function service(options: {
    policy?: ResolvedDataPrivacy;
    throws?: Error;
    nativePolicyEnforced?: boolean;
  }): {
    drop: OtlpSpanContentDropService;
    getResolvedForProject: ReturnType<typeof vi.fn>;
  } {
    const getResolvedForProject = vi.fn(async (input: { projectId: string }) => {
      void input;
      if (options.throws) throw options.throws;
      return options.policy ?? policy({ input: "drop" });
    });
    return {
      drop: OtlpSpanContentDropService.create({
        dataPrivacy: resolverOf(getResolvedForProject),
        nativePolicyEnforced: options.nativePolicyEnforced ?? true,
      }),
      getResolvedForProject,
    };
  }

  describe("given enforcement is on", () => {
    describe("when a span is dropped for a project", () => {
      /** @scenario "The policy is resolved for the ingesting project" */
      it("resolves the project's own policy and applies it", async () => {
        const { drop, getResolvedForProject } = service({});
        const target = span([{ key: "gen_ai.prompt", value: { stringValue: "secret" } }]);

        const result = await drop.dropSpanContent({
          span: target,
          instrumentationScope: null,
          projectId: "project-3",
        });

        expect(getResolvedForProject).toHaveBeenCalledWith({ projectId: "project-3" });
        expect(keys(target)).toEqual([PRIVACY_DROPPED_MARKER_ATTR]);
        expect(result.droppedCount).toBe(1);
      });
    });

    describe("when the policy cannot be resolved", () => {
      /**
       * @scenario "A policy that cannot be resolved fails open"
       *
       * Fail-open is the deliberate direction: the alternative is dropping a
       * customer's content on a guess, and the read path's visibility rules
       * still apply to whatever is stored.
       */
      it("keeps the span's content and reports nothing dropped", async () => {
        const { drop } = service({ throws: new Error("postgres is down") });
        const target = span([{ key: "gen_ai.prompt", value: { stringValue: "secret" } }]);

        const result = await drop.dropSpanContent({
          span: target,
          instrumentationScope: null,
          projectId: "project-3",
        });

        expect(keys(target)).toEqual(["gen_ai.prompt"]);
        expect(result).toEqual({
          droppedCount: 0,
          droppedCategories: [],
          droppedAttributeKeys: [],
        });
      });
    });
  });

  describe("given enforcement is off", () => {
    describe("when a span is dropped for a project", () => {
      /**
       * @scenario "With enforcement off nothing is dropped and no policy is read"
       *
       * This is the operator's kill switch. A process that resolved the policy
       * anyway would remove content on a deployment that has not turned native
       * enforcement on.
       */
      it("never resolves a policy and leaves the span whole", async () => {
        const { drop, getResolvedForProject } = service({ nativePolicyEnforced: false });
        const target = span([{ key: "gen_ai.prompt", value: { stringValue: "secret" } }]);

        const result = await drop.dropSpanContent({
          span: target,
          instrumentationScope: null,
          projectId: "project-3",
        });

        expect(getResolvedForProject).not.toHaveBeenCalled();
        expect(keys(target)).toEqual(["gen_ai.prompt"]);
        expect(result.droppedCount).toBe(0);
      });
    });
  });
});
