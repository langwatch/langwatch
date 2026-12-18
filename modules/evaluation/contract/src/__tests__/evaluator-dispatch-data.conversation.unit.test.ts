/**
 * @see modules/evaluation/specs/online-evaluation-conversation-level.feature
 */
import { describe, expect, it } from "vitest";

import { getEvaluatorDataForParams } from "../evaluator-dispatch-data.ts";

describe("getEvaluatorDataForParams conversation", () => {
  describe("when a conversation-level query selects the transcript as text", () => {
    /** @scenario A built-in judge reads the selected conversation transcript as written */
    it("passes the transcript through unchanged", () => {
      const transcript = "# Conversation `c1`\n\n**User:** hi\n\n**Agent:** hello";
      const result = getEvaluatorDataForParams("langevals/llm_boolean", {
        conversation: transcript,
      });
      if (result.type !== "default") throw new Error("unreachable");
      expect(result.data.conversation).toBe(transcript);
    });
  });

  describe("when the conversation is a list of turns", () => {
    it("serialises the turns as before", () => {
      const result = getEvaluatorDataForParams("langevals/llm_boolean", {
        conversation: [{ input: "hi", output: "hello" }],
      });
      if (result.type !== "default") throw new Error("unreachable");
      expect(result.data.conversation).toBe('[{"input":"hi","output":"hello"}]');
    });
  });
});
