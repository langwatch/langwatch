import { describe, expect, it } from "vitest";

import { stripToolCallsFromConversationJson } from "../data-privacy.tool-calls.ts";

/** Spec: modules/data-privacy/specs/span-content-drop.feature */

const conversation = [
  { role: "user", content: [{ type: "text", text: "what is the weather" }] },
  {
    role: "assistant",
    content: [
      { type: "text", text: "let me look" },
      { type: "tool_use", id: "c1", name: "weather", input: { city: "secret-city" } },
    ],
  },
  { role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content: "secret-result" }] },
  {
    role: "assistant",
    content: [{ toolUse: { toolUseId: "c2", input: { q: "secret-bedrock" } } }, { text: "sunny" }],
  },
];

const withoutTools = [
  conversation[0],
  { role: "assistant", content: [{ type: "text", text: "let me look" }] },
  { role: "user", content: [] },
  { role: "assistant", content: [{ text: "sunny" }] },
];

describe("tool call positions", () => {
  describe("given a conversation with tool parts beside text", () => {
    describe("when it is read as a model's payload", () => {
      it("removes every tool part and keeps the text", () => {
        const json = JSON.stringify(conversation);
        const result = stripToolCallsFromConversationJson({ json, reading: "payload" });

        expect(result.kind === "stripped" && JSON.parse(result.json)).toEqual(withoutTools);
      });
    });
  });

  describe("given a value that is not JSON", () => {
    describe("when it is read for tool calls", () => {
      it("leaves it unchanged", () => {
        expect(
          stripToolCallsFromConversationJson({ json: '[{"role":"tool"', reading: "payload" }),
        ).toEqual({ kind: "unchanged" });
      });
    });
  });

  describe("given a list without a declaration", () => {
    describe("when it is read as declared", () => {
      it("leaves it unchanged", () => {
        const json = JSON.stringify([{ role: "tool", content: "own row" }]);

        expect(stripToolCallsFromConversationJson({ json, reading: "declared" })).toEqual({
          kind: "unchanged",
        });
      });
    });
  });
});
