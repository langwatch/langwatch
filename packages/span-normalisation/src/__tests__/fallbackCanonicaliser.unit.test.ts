import { describe, expect, it } from "vitest";

import { ATTR_KEYS } from "../attributeKeys.ts";
import { FallbackCanonicaliserService } from "../fallbackCanonicaliser.ts";
import { createExtractorContext } from "./testHelpers.ts";

describe("FallbackCanonicaliserService", () => {
  const extractor = FallbackCanonicaliserService.create();

  describe("when no span type set and tool indicators present", () => {
    it("infers tool from operation.name = ai.toolCall", () => {
      const ctx = createExtractorContext({
        [ATTR_KEYS.OPERATION_NAME]: "ai.toolCall",
      });

      extractor.apply(ctx);

      expect(ctx.out[ATTR_KEYS.SPAN_TYPE]).toBe("tool");
    });

    it("infers tool from ai.toolCall.name presence", () => {
      const ctx = createExtractorContext({
        [ATTR_KEYS.AI_TOOL_CALL_NAME]: "search",
      });

      extractor.apply(ctx);

      expect(ctx.out[ATTR_KEYS.SPAN_TYPE]).toBe("tool");
    });

    it("infers tool from gen_ai.operation.name = tool", () => {
      const ctx = createExtractorContext({
        [ATTR_KEYS.GEN_AI_OPERATION_NAME]: "tool",
      });

      extractor.apply(ctx);

      expect(ctx.out[ATTR_KEYS.SPAN_TYPE]).toBe("tool");
    });
  });

  describe("when an AI SDK 7 step span names its operation", () => {
    /** @scenario "The AI SDK 7 step span is typed as a chain, not a model call" */
    it("types the step as a chain, not a model call", () => {
      const ctx = createExtractorContext({ [ATTR_KEYS.GEN_AI_OPERATION_NAME]: "agent_step" });

      extractor.apply(ctx);

      expect(ctx.out[ATTR_KEYS.SPAN_TYPE]).toBe("chain");
    });

    /** @scenario "The AI SDK 7 step span is typed as a chain, not a model call" */
    it("keeps an embeddings span a model call, so its model and cost stay", () => {
      const ctx = createExtractorContext({
        [ATTR_KEYS.GEN_AI_OPERATION_NAME]: "embeddings",
        [ATTR_KEYS.GEN_AI_REQUEST_MODEL]: "text-embedding-3-small",
      });

      extractor.apply(ctx);

      expect(ctx.out[ATTR_KEYS.SPAN_TYPE]).toBe("llm");
    });
  });

  describe("when no span type set and agent indicators present", () => {
    it("infers agent from gen_ai.agent.name presence", () => {
      const ctx = createExtractorContext({
        [ATTR_KEYS.GEN_AI_AGENT_NAME]: "my-agent",
      });

      extractor.apply(ctx);

      expect(ctx.out[ATTR_KEYS.SPAN_TYPE]).toBe("agent");
    });
  });

  describe("when no span type set and LLM indicators present", () => {
    it("infers llm from gen_ai.request.model", () => {
      const ctx = createExtractorContext({
        [ATTR_KEYS.GEN_AI_REQUEST_MODEL]: "gpt-4",
      });

      extractor.apply(ctx);

      expect(ctx.out[ATTR_KEYS.SPAN_TYPE]).toBe("llm");
    });

    it("infers llm from ai.prompt (Vercel)", () => {
      const ctx = createExtractorContext({
        [ATTR_KEYS.AI_PROMPT]: "Hello",
      });

      extractor.apply(ctx);

      expect(ctx.out[ATTR_KEYS.SPAN_TYPE]).toBe("llm");
    });

    it("infers llm from llm.model_name (legacy)", () => {
      const ctx = createExtractorContext({
        [ATTR_KEYS.LLM_MODEL_NAME]: "claude-3",
      });

      extractor.apply(ctx);

      expect(ctx.out[ATTR_KEYS.SPAN_TYPE]).toBe("llm");
    });
  });

  describe("when span type already set", () => {
    it("does nothing", () => {
      const ctx = createExtractorContext({
        [ATTR_KEYS.SPAN_TYPE]: "agent",
        [ATTR_KEYS.GEN_AI_REQUEST_MODEL]: "gpt-4",
      });

      extractor.apply(ctx);

      expect(ctx.setAttr).not.toHaveBeenCalled();
    });
  });
});
