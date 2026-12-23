/**
 * @vitest-environment node
 * Tool calls and results inside a visible input or output, in a message whose reader is unknown.
 * Spec: modules/trace/specs/trace-viewer-protection.feature
 */
import type { Protections } from "@langwatch/trace-contract";
import { describe, expect, it } from "vitest";

import { redactOutgoingContent } from "../trace-outgoing-content.rules.ts";

const REDACTED = "[REDACTED]";
const NOTE = "refund Ann in full";
const QUESTION = { role: "user", content: "Where is my order? It cost 4500." };

function protectionsWith({ canSeeTools }: { canSeeTools: boolean }): Protections {
  const visible = { canSee: true, restrictVisibleTo: null };
  return {
    canSeeCapturedInput: true,
    canSeeCapturedOutput: true,
    contentCategories: {
      input: visible,
      output: visible,
      system: visible,
      tools: { canSee: canSeeTools, restrictVisibleTo: null },
    },
    hiddenAttributes: [],
  };
}

const TOOLS_HIDDEN = protectionsWith({ canSeeTools: false });

const readInput = (value: unknown) =>
  redactOutgoingContent({
    content: { input: JSON.stringify(value), output: null },
    protections: TOOLS_HIDDEN,
  }).input;

const BLOCKS: [string, Record<string, unknown>, Record<string, unknown>][] = [
  [
    "Anthropic's call",
    {
      type: "tool_use",
      id: "toolu_1",
      name: "issue_refund",
      input: { amount: 4500, ok: true, "ann@corp.example": 1 },
    },
    { type: "tool_use", id: "toolu_1", name: "issue_refund", input: REDACTED },
  ],
  [
    "Anthropic's result",
    { type: "tool_result", tool_use_id: "toolu_1", content: "9120" },
    { type: "tool_result", tool_use_id: "toolu_1", content: REDACTED },
  ],
  [
    "the AI SDK's result",
    { type: "tool-result", toolCallId: "call-1", toolName: "issue_refund", result: 9120 },
    { type: "tool-result", toolCallId: "call-1", toolName: "issue_refund", result: REDACTED },
  ],
  [
    "OpenAI's call",
    { type: "function_call", call_id: "call-1", name: "issue_refund", arguments: '{"amount":1}' },
    { type: "function_call", call_id: "call-1", name: "issue_refund", arguments: REDACTED },
  ],
  [
    "OpenAI's result",
    { type: "function_call_output", call_id: "call-1", output: "9120" },
    { type: "function_call_output", call_id: "call-1", output: REDACTED },
  ],
];

const MESSAGE_CALLS: [string, Record<string, unknown>, Record<string, unknown>][] = [
  [
    "function_call",
    { function_call: { name: "issue_refund", arguments: JSON.stringify({ note: NOTE }) } },
    { function_call: { name: "issue_refund", arguments: REDACTED } },
  ],
  [
    "function_call as JSON text",
    { function_call: JSON.stringify({ name: "issue_refund", arguments: { note: NOTE } }) },
    { function_call: JSON.stringify({ name: "issue_refund", arguments: REDACTED }) },
  ],
  [
    "toolCalls",
    { toolCalls: [{ toolCallId: "call-1", toolName: "issue_refund", args: { note: NOTE } }] },
    { toolCalls: [{ toolCallId: "call-1", toolName: "issue_refund", args: REDACTED }] },
  ],
  [
    "functionCall",
    { functionCall: { name: "issue_refund", arguments: { note: NOTE } } },
    { functionCall: { name: "issue_refund", arguments: REDACTED } },
  ],
  [
    "Gemini's functionCall part",
    { parts: [{ functionCall: { name: "issue_refund", args: { note: NOTE } } }] },
    { parts: [{ functionCall: { name: "issue_refund", args: REDACTED } }] },
  ],
  [
    "Gemini's functionResponse part",
    { parts: [{ functionResponse: { name: "issue_refund", response: { note: NOTE } } }] },
    { parts: [{ functionResponse: { name: "issue_refund", response: REDACTED } }] },
  ],
];

describe("tool calls and results inside visible trace text", () => {
  describe("given a project that restricts only tool calls", () => {
    /** @scenario "Trace text for an unknown reader hides what a tool call sent and returned" */
    it("replaces what every kind of tool block holds and keeps its type, name and ids", () => {
      const message = (block: unknown) => [QUESTION, { role: "assistant", content: [block] }];

      expect(BLOCKS.map(([kind, block]) => [kind, readInput(message(block))])).toEqual(
        BLOCKS.map(([kind, , shown]) => [kind, JSON.stringify(message(shown))]),
      );
    });

    it("replaces a tool block of the output, in JSON text inside JSON text", () => {
      const [[, block, expected] = ["", {}, {}]] = BLOCKS;
      const encoded = (held: unknown) => JSON.stringify({ reply: JSON.stringify([held]) });
      const content = { input: null, output: encoded(block) };

      expect(redactOutgoingContent({ content, protections: TOOLS_HIDDEN }).output).toBe(
        encoded(expected),
      );
    });

    it("replaces the arguments a message's own call field holds, in every spelling", () => {
      const conversation = (call: Record<string, unknown>) => [
        QUESTION,
        { role: "assistant", ...call },
      ];

      expect(
        MESSAGE_CALLS.map(([spelling, call]) => [spelling, readInput(conversation(call))]),
      ).toEqual(
        MESSAGE_CALLS.map(([spelling, , shown]) => [spelling, JSON.stringify(conversation(shown))]),
      );
    });

    it("redacts the output that quotes those arguments, not one that names the tool", () => {
      const outputFor = (call: Record<string, unknown>, output: string) =>
        redactOutgoingContent({
          content: { input: JSON.stringify([{ role: "assistant", ...call }]), output },
          protections: TOOLS_HIDDEN,
        }).output;
      const naming = "The tool issue_refund ran.";

      expect(MESSAGE_CALLS.map(([, call]) => outputFor(call, `It said: ${NOTE}`))).toEqual(
        MESSAGE_CALLS.map(() => REDACTED),
      );
      expect(MESSAGE_CALLS.map(([, call]) => outputFor(call, naming))).toEqual(
        MESSAGE_CALLS.map(() => naming),
      );
    });

    it("replaces a tool block held in the metadata", () => {
      const metadata = { page: "checkout", last: { type: "tool_result", content: 9120 } };

      expect(
        redactOutgoingContent({ content: { metadata }, protections: TOOLS_HIDDEN }).metadata,
      ).toEqual({ page: "checkout", last: { type: "tool_result", content: REDACTED } });
    });

    it("hides a text whose tool block sits deeper than the rules can walk", () => {
      const block = JSON.stringify({ type: "tool_result", content: 9120 });
      const input = "[".repeat(3000) + block + "]".repeat(3000);

      expect(redactOutgoingContent({ content: { input }, protections: TOOLS_HIDDEN }).input).toBe(
        REDACTED,
      );
    });

    it("keeps text without a tool call exactly as it was stored", () => {
      const texts = [
        "The function_call returned 9120.",
        '[ {"role": "user",  "content": "Paid 4500"} ]',
        '{ "tool_calls": 3, "input": {"amount": 4500}, "type": "order" }',
      ];

      expect(
        texts.map(
          (input) => redactOutgoingContent({ content: { input }, protections: TOOLS_HIDDEN }).input,
        ),
      ).toEqual(texts);
    });
  });

  describe("given a project that restricts nothing", () => {
    it("answers the very content it was given", () => {
      const content = {
        input: JSON.stringify(BLOCKS.map(([, block]) => block)),
        output: JSON.stringify(MESSAGE_CALLS.map(([, call]) => call)),
      };

      expect(
        redactOutgoingContent({ content, protections: protectionsWith({ canSeeTools: true }) }),
      ).toBe(content);
    });
  });
});
