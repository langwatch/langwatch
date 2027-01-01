/** Pins what the judge reads of a turn (langy-agent.ts); the rest needs a live stack. */

import { describe, expect, it } from "vitest";

import {
  boundOutputForJudge,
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

describe("boundOutputForJudge", () => {
  const output = '{"kind":"json","payload":[0,1,2]}';

  describe("when one shell line ran several langwatch commands", () => {
    it("names the commands whose answers Langy read and the card leaves out", () => {
      const input = { command: "langwatch experiment results a; langwatch workbench get-state a" };

      const shown = boundOutputForJudge({ output, input });

      expect(shown).toContain("chains 2 commands and only one answer is shown");
      expect(shown).toContain("langwatch workbench get-state a");
    });
  });

  describe("when the line ran one command", () => {
    it("leaves the output as it is", () => {
      const input = { command: "langwatch experiment results a" };

      expect(boundOutputForJudge({ output, input })).toBe(output);
    });
  });

  describe("when the card names the keys it left out", () => {
    it("tells the judge that Langy read more than the card shows", () => {
      const reduced = '{"kind":"card","payload":{"…":"9 more keys truncated"}}';

      expect(boundOutputForJudge({ output: reduced, input: {} })).toContain("reduced for display");
    });
  });
});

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
