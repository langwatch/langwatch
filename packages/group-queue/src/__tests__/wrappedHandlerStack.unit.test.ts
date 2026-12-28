/** @see specs/observability/ai-error-content.feature */
import { describe, expect, it } from "vitest";

import { wrappedHandlerStack } from "../wrappedHandlerStack.ts";

function handleSpanReceived(): Error {
  return new Error("could not store the span\nmy card is blocked");
}

describe("given a handler's error that the queue wrapped", () => {
  describe("when its message has two lines", () => {
    /** @scenario "A blocked job's handler stack names the handler, never its message" */
    it("names the handler that threw, and holds neither line of the message", () => {
      const stack = wrappedHandlerStack(new Error("quarantined", { cause: handleSpanReceived() }));

      expect(stack).toContain("handleSpanReceived");
      expect(stack).not.toContain("could not store the span");
      expect(stack).not.toContain("my card is blocked");
    });
  });

  describe("when nothing was wrapped", () => {
    it("has no stack to add", () => {
      expect(wrappedHandlerStack(new Error("down"))).toBeUndefined();
    });
  });
});
