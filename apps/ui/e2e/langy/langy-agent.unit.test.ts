/** Pins what the judge reads of a turn (langy-agent.ts); the rest needs a live stack. */

import { describe, expect, it } from "vitest";

import { navigationCall, type TurnSegment, turnMessages } from "./langy-agent";

describe("turnMessages", () => {
  describe("when the turn moved the user's browser", () => {
    /** @scenario "The judge sees where the browser went" */
    it("shows the page that opened, in its place in the turn", () => {
      const href = "/shop/experiments/workbench/refund-bot";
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
  });
});
