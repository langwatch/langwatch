import { describe, expect, it } from "vitest";

import { stripRolesFromChatArrayJson } from "../data-privacy.chat-array.ts";

/**
 * Spec: modules/data-privacy/specs/span-content-drop.feature
 */

const TOOL_ROLES = new Set(["tool", "function"]);
const toolTurn = { role: "tool", tool_call_id: "c1", content: "toolvalue" };
const said = { role: "assistant", content: "Let me check" };

describe("stripRolesFromChatArrayJson", () => {
  describe("given a reader who may not see tool calls", () => {
    describe("when the value is a lone object or wraps its messages", () => {
      /** @scenario "Hiding tool calls when content is read leaves a lone object whole" */
      it("leaves the value unchanged", () => {
        const values = [
          { role: "tool", name: "hammer", content: "steel head" },
          toolTurn,
          { messages: [said, toolTurn] },
          { message: toolTurn },
          { choices: [{ message: toolTurn }] },
          [{ type: "function_call", call_id: "c1", arguments: "toolvalue" }],
        ];
        for (const value of values) {
          expect(stripRolesFromChatArrayJson(JSON.stringify(value), TOOL_ROLES, true)).toEqual({
            kind: "unchanged",
          });
        }
      });
    });

    describe("when the value is a conversation list", () => {
      it("removes the tool turns and tool_calls", () => {
        const json = JSON.stringify([{ ...said, tool_calls: [{ id: "c1" }] }, toolTurn]);

        expect(stripRolesFromChatArrayJson(json, TOOL_ROLES, true)).toEqual({
          kind: "stripped",
          json: JSON.stringify([said]),
          removed: 2,
        });
      });
    });
  });
});
