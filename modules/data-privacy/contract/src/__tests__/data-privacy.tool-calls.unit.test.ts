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

  describe("given a message with an own field named __proto__", () => {
    describe("when its tool calls are removed", () => {
      it("keeps that field as a field", () => {
        const json =
          '[{"role":"assistant","content":"keep","__proto__":{"own":"kept"},"tool_calls":[{}]}]';
        const result = stripToolCallsFromConversationJson({ json, reading: "payload" });

        expect(result.kind === "stripped" && result.json).toBe(
          '[{"role":"assistant","content":"keep","__proto__":{"own":"kept"}}]',
        );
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

  describe("given a list under a key no convention names as messages", () => {
    describe("when one of its entries is not a chat message", () => {
      it("removes its tool turn and the tool calls of entries with a role, as main does", () => {
        const json = JSON.stringify([
          { role: "user", content: "q", tool_calls: [{ id: "c1" }] },
          { role: "tool", content: "result" },
          { role: "critic", content: "c" },
          "note",
        ]);
        const result = stripToolCallsFromConversationJson({ json, reading: "declared" });

        expect(result.kind === "stripped" && JSON.parse(result.json)).toEqual([
          { role: "user", content: "q" },
          { role: "critic", content: "c" },
          "note",
        ]);
      });
    });

    describe("when its tool rows carry no message field", () => {
      it("leaves the list unchanged", () => {
        const json = JSON.stringify([
          { name: "own", role: "tool" },
          { name: "Ana", role: "user" },
        ]);

        expect(stripToolCallsFromConversationJson({ json, reading: "declared" })).toEqual({
          kind: "unchanged",
        });
      });
    });

    describe("when every entry is a chat message", () => {
      it("removes its tool turn and keeps the others", () => {
        const json = JSON.stringify([
          { role: "user", content: "hi" },
          { role: "tool", content: "result" },
        ]);
        const result = stripToolCallsFromConversationJson({ json, reading: "declared" });

        expect(result.kind === "stripped" && JSON.parse(result.json)).toEqual([
          { role: "user", content: "hi" },
        ]);
      });
    });
  });

  describe("given an object whose type is tool or function but that is no message", () => {
    describe("when it is read as a model's payload", () => {
      it("leaves it unchanged", () => {
        const json = JSON.stringify({ type: "function", name: "calculateTax", body: "x" });

        expect(stripToolCallsFromConversationJson({ json, reading: "payload" })).toEqual({
          kind: "unchanged",
        });
      });
    });
  });

  describe("given a tool message at the root of a model's payload", () => {
    describe("when it is read for tool calls", () => {
      it("keeps the message and removes only its tool calls", () => {
        const json = JSON.stringify({ role: "tool", content: "kept", tool_calls: [{ id: "c1" }] });
        const result = stripToolCallsFromConversationJson({ json, reading: "payload" });

        expect(result.kind === "stripped" && JSON.parse(result.json)).toEqual({
          role: "tool",
          content: "kept",
        });
      });
    });
  });

  describe("given a value wrapper without a type", () => {
    describe("when it is read as a model's payload", () => {
      it("removes the tool turn from its list", () => {
        const json = JSON.stringify({ value: [{ role: "user", content: "hi" }, { role: "tool" }] });
        const result = stripToolCallsFromConversationJson({ json, reading: "payload" });

        expect(result.kind === "stripped" && JSON.parse(result.json)).toEqual({
          value: [{ role: "user", content: "hi" }],
        });
      });
    });
  });

  describe("given JSON a person typed as a message event's text", () => {
    describe("when it is read by its parts", () => {
      it("leaves an object unchanged", () => {
        const json = JSON.stringify({ question: "why?", tool_calls: [1] });

        expect(stripToolCallsFromConversationJson({ json, reading: "parts" })).toEqual({
          kind: "unchanged",
        });
      });
    });
  });
});
