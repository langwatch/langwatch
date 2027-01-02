/**
 * @see modules/evaluation/specs/online-evaluation-conversation-level.feature
 */
import { describe, expect, it } from "vitest";

import { evaluatorDataOfVariables } from "../evaluation-dispatch.rules.ts";

describe("evaluatorDataOfVariables", () => {
  describe("when a conversation-level statement selects the transcript as text", () => {
    /** @scenario A built-in judge reads the selected conversation transcript as written */
    it("passes the transcript through unchanged", () => {
      const transcript = "# Conversation `c1`\n\n**User:** hi\n\n**Agent:** hello";
      const result = evaluatorDataOfVariables({
        evaluatorType: "langevals/llm_boolean",
        variables: { conversation: transcript },
      });
      if (result.type !== "default") throw new Error("unreachable");
      expect(result.data.conversation).toBe(transcript);
    });

    /** @scenario Code and a workflow read the selected conversation transcript as written */
    it.each(["code/evaluator_1", "workflow"])("passes the transcript to %s", (evaluatorType) => {
      const variables = { conversation: "# Conversation `c1`", TraceCount: 3 };
      expect(evaluatorDataOfVariables({ evaluatorType, variables })).toEqual({
        type: "custom",
        data: variables,
      });
    });
  });

  describe("when the conversation is a list of turns", () => {
    it("serialises the turns as before", () => {
      const result = evaluatorDataOfVariables({
        evaluatorType: "langevals/llm_boolean",
        variables: { conversation: [{ input: "hi", output: "hello" }] },
      });
      if (result.type !== "default") throw new Error("unreachable");
      expect(result.data.conversation).toBe('[{"input":"hi","output":"hello"}]');
    });
  });
});
