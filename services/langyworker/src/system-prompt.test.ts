import { describe, expect, it } from "vitest";

import {
  SUBAGENT_GUIDANCE,
  THINKER_GUIDANCE,
  composeSystemPrompt,
  prependResumeSeed,
} from "./system-prompt.js";

describe("composeSystemPrompt", () => {
  describe("when persona, AGENTS.md and a turn system block", () => {
    // AGENTS.md last is deliberate: its ending Replies rules take the
    // recency-max position, the layout the reply-style suite is green against.
    it("joins them persona first, turn system middle, AGENTS.md last", () => {
      expect(
        composeSystemPrompt({
          personaPrompt: "You are Langy.",
          agentsMd: "# Rules",
          turnSystem: "Turn context.",
        }),
      ).toBe("You are Langy.\n\nTurn context.\n\n# Rules");
    });
  });

  describe("when no turn system block", () => {
    it("composes persona + AGENTS.md only", () => {
      expect(composeSystemPrompt({ personaPrompt: "P", agentsMd: "A" })).toBe("P\n\nA");
    });
  });

  describe("when empty or whitespace sections", () => {
    it("drops them instead of emitting empty separators", () => {
      expect(composeSystemPrompt({ personaPrompt: "  ", agentsMd: "A", turnSystem: "" })).toBe("A");
    });
  });
});

describe("composeSystemPrompt with a role", () => {
  describe("when composing for the thinker", () => {
    /**
     * @scenario The thinker's prompt tells it to delegate and the subagent's tells it to summarise
     */
    it("places the delegation guidance after the persona and before AGENTS.md", () => {
      const prompt = composeSystemPrompt({ personaPrompt: "P", agentsMd: "A", role: "thinker" });
      expect(prompt).toBe(`P\n\n${THINKER_GUIDANCE}\n\nA`);
      expect(prompt).toContain("`subagent` tool");
      expect(prompt).toContain("reuse_id");
    });
  });

  describe("when composing for a subagent", () => {
    it("carries the summary rule instead of the delegation guidance", () => {
      const prompt = composeSystemPrompt({
        personaPrompt: "P",
        agentsMd: "A",
        turnSystem: "T",
        role: "subagent",
      });
      expect(prompt).toBe(`P\n\n${SUBAGENT_GUIDANCE}\n\nT\n\nA`);
      expect(prompt).not.toContain(THINKER_GUIDANCE);
    });
  });
});

describe("prependResumeSeed", () => {
  it("labels the seed clearly and keeps the prompt last", () => {
    const combined = prependResumeSeed({
      prompt: "do the thing",
      seed: "user: earlier context",
    });
    expect(combined.indexOf("user: earlier context")).toBeGreaterThan(-1);
    expect(combined.indexOf("user: earlier context")).toBeLessThan(
      combined.indexOf("do the thing"),
    );
    expect(combined.startsWith("[Resumed conversation")).toBe(true);
    expect(combined.endsWith("do the thing")).toBe(true);
  });
});
