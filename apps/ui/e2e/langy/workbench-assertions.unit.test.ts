/** Pins how a recorded turn's order is read (workbench-assertions.ts); the rest needs a stack. */

import { describe, expect, it } from "vitest";

import { turnOrderOf } from "./workbench-assertions";

const run = { type: "tool-bash", toolCallId: "call-1", input: { command: "langwatch" } };

describe("turnOrderOf", () => {
  describe("when Langy says a line with the say tool", () => {
    it("reads the line as words, in its place between the calls", () => {
      const say = { type: "tool-say", toolCallId: "call-2", input: { text: "The run passed." } };

      expect(turnOrderOf([run, say, run, { type: "text", text: "Done." }])).toEqual({
        texts: [1, 3],
        tools: [0, 2],
      });
    });
  });

  describe("when a turn holds an empty text part", () => {
    it("counts no words for it", () => {
      expect(turnOrderOf([run, { type: "text", text: "" }])).toEqual({ texts: [], tools: [0] });
    });
  });
});
