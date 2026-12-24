/** Pins what the judge reads of a turn (langy-agent.ts); the rest needs a live stack. */

import { describe, expect, it } from "vitest";

import {
  navigationCall,
  newTurnStreamState,
  parseTurnStreamFrame,
  type TurnSegment,
  turnMessages,
  turnTextOf,
} from "./langy-agent";

const href = "/shop/experiments/workbench/refund-bot";

/** The judge's messages for a turn whose stream carried these entries. */
function messagesOf(entries: Record<string, unknown>[]) {
  const segments: TurnSegment[] = [];
  const state = newTurnStreamState();
  for (const entry of entries) {
    parseTurnStreamFrame({
      rawFrame: `data: ${JSON.stringify(entry)}`,
      turnId: "turn-1",
      state,
      onNarration: (narration) => segments.push({ kind: "text", narration }),
      onNavigate: (opened) =>
        segments.push({ kind: "tool", call: navigationCall({ href: opened, seq: 1 }) }),
    });
  }
  return turnMessages({ segments, ...turnTextOf(state) });
}

describe("turnMessages", () => {
  describe("when the turn moved the user's browser", () => {
    /** @scenario "The judge sees where the browser went" */
    it("shows the page that opened, in its place in the turn", () => {
      const segments: TurnSegment[] = [
        { kind: "text", narration: "I created the experiment." },
        { kind: "tool", call: navigationCall({ href, seq: 1 }) },
      ];

      const messages = turnMessages({ segments, text: "It is open.", hasEndedOnText: true });

      expect(messages.map((message) => message.role)).toEqual(["assistant", "tool", "assistant"]);
      expect(JSON.stringify(messages[0])).toContain("I created the experiment.");
      expect(JSON.stringify(messages[1])).toContain(`The user's browser opened ${href}`);
      expect(messages[2]).toEqual({ role: "assistant", content: "It is open." });
    });

    /** @scenario "The judge sees where the browser went" */
    it("keeps the words streamed before the page opened in front of it", () => {
      const messages = messagesOf([
        { type: "delta", text: "I created the experiment." },
        { type: "navigate", href },
        { type: "delta", text: "It is open." },
        { type: "end" },
      ]);

      expect(messages.map((message) => message.role)).toEqual(["assistant", "tool", "assistant"]);
      expect(JSON.stringify(messages[0])).toContain("I created the experiment.");
      expect(messages[2]).toEqual({ role: "assistant", content: "It is open." });
    });

    /** @scenario "The judge sees where the browser went" */
    it("says the words once when the turn ends on the page it opened", () => {
      const messages = messagesOf([
        { type: "delta", text: "Opening it now." },
        { type: "navigate", href },
        { type: "end" },
      ]);

      expect(messages.map((message) => message.role)).toEqual(["assistant", "tool"]);
      expect(JSON.stringify(messages).split("Opening it now.")).toHaveLength(2);
    });
  });
});
