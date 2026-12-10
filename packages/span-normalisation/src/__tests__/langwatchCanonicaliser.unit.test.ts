import { describe, expect, it } from "vitest";

import { ATTR_KEYS } from "../attributeKeys.ts";
import { LangWatchCanonicaliserService } from "../spanCanonicalisation.ts";
import { createExtractorContext } from "./testHelpers.ts";

describe("LangWatchCanonicaliserService", () => {
  const extractor = LangWatchCanonicaliserService.create();

  describe("given metadata JSON on the span", () => {
    describe("when metadata JSON contains user_id", () => {
      it("promotes to langwatch.user.id via setAttrIfAbsent", () => {
        const ctx = createExtractorContext({
          metadata: JSON.stringify({ user_id: "meta-user-1" }),
        });

        extractor.apply(ctx);

        expect(ctx.setAttrIfAbsent).toHaveBeenCalledWith(
          ATTR_KEYS.LANGWATCH_USER_ID,
          "meta-user-1",
        );
        expect(ctx.out[ATTR_KEYS.LANGWATCH_USER_ID]).toBe("meta-user-1");
      });
    });

    describe("when metadata JSON contains userId (camelCase)", () => {
      it("promotes to langwatch.user.id via setAttrIfAbsent", () => {
        const ctx = createExtractorContext({
          metadata: JSON.stringify({ userId: "meta-user-camel" }),
        });

        extractor.apply(ctx);

        expect(ctx.setAttrIfAbsent).toHaveBeenCalledWith(
          ATTR_KEYS.LANGWATCH_USER_ID,
          "meta-user-camel",
        );
        expect(ctx.out[ATTR_KEYS.LANGWATCH_USER_ID]).toBe("meta-user-camel");
      });
    });

    describe("when langwatch.user.id is already set in out", () => {
      it("does not overwrite the existing value", () => {
        const ctx = createExtractorContext({
          metadata: JSON.stringify({ user_id: "meta-user" }),
        });
        // Pre-set via explicit attribute processing (simulated)
        ctx.out[ATTR_KEYS.LANGWATCH_USER_ID] = "explicit-user";

        extractor.apply(ctx);

        expect(ctx.out[ATTR_KEYS.LANGWATCH_USER_ID]).toBe("explicit-user");
      });
    });

    describe("when metadata contains thread_id", () => {
      it("promotes to gen_ai.conversation.id", () => {
        const ctx = createExtractorContext({
          metadata: JSON.stringify({ thread_id: "thread-abc" }),
        });

        extractor.apply(ctx);

        expect(ctx.setAttrIfAbsent).toHaveBeenCalledWith(
          ATTR_KEYS.GEN_AI_CONVERSATION_ID,
          "thread-abc",
        );
        expect(ctx.out[ATTR_KEYS.GEN_AI_CONVERSATION_ID]).toBe("thread-abc");
      });
    });

    describe("when metadata contains customer_id", () => {
      it("promotes to langwatch.customer.id", () => {
        const ctx = createExtractorContext({
          metadata: JSON.stringify({ customer_id: "cust-xyz" }),
        });

        extractor.apply(ctx);

        expect(ctx.setAttrIfAbsent).toHaveBeenCalledWith(
          ATTR_KEYS.LANGWATCH_CUSTOMER_ID,
          "cust-xyz",
        );
        expect(ctx.out[ATTR_KEYS.LANGWATCH_CUSTOMER_ID]).toBe("cust-xyz");
      });
    });

    describe("when metadata is invalid JSON", () => {
      it("does not throw", () => {
        const ctx = createExtractorContext({
          metadata: "{not valid json",
        });

        expect(() => extractor.apply(ctx)).not.toThrow();
      });

      it("does not set any promoted attributes", () => {
        const ctx = createExtractorContext({
          metadata: "{not valid json",
        });

        extractor.apply(ctx);

        expect(ctx.out[ATTR_KEYS.LANGWATCH_USER_ID]).toBeUndefined();
        expect(ctx.out[ATTR_KEYS.GEN_AI_CONVERSATION_ID]).toBeUndefined();
        expect(ctx.out[ATTR_KEYS.LANGWATCH_CUSTOMER_ID]).toBeUndefined();
      });
    });
  });

  describe("given langwatch.evaluation.custom events", () => {
    describe("when span has a langwatch.evaluation.custom event", () => {
      it("maps first evaluation to GenAI semconv attributes", () => {
        const ctx = createExtractorContext({}, void 0, [
          {
            name: "langwatch.evaluation.custom",
            timeUnixMs: Date.now(),
            attributes: {
              json_encoded_event: JSON.stringify({
                name: "toxicity",
                score: 0.95,
                label: "safe",
              }),
            },
          },
        ]);

        extractor.apply(ctx);

        expect(ctx.setAttrIfAbsent).toHaveBeenCalledWith(
          ATTR_KEYS.GEN_AI_EVALUATION_NAME,
          "toxicity",
        );
        expect(ctx.setAttrIfAbsent).toHaveBeenCalledWith(
          ATTR_KEYS.GEN_AI_EVALUATION_SCORE_VALUE,
          0.95,
        );
        expect(ctx.setAttrIfAbsent).toHaveBeenCalledWith(
          ATTR_KEYS.GEN_AI_EVALUATION_SCORE_LABEL,
          "safe",
        );
      });

      it("handles already-parsed json_encoded_event (from parseJsonStringValues)", () => {
        const ctx = createExtractorContext({}, void 0, [
          {
            name: "langwatch.evaluation.custom",
            timeUnixMs: Date.now(),
            attributes: {
              // After parseJsonStringValues, JSON strings become objects
              json_encoded_event: { name: "toxicity", score: 0.8 },
            },
          },
        ]);

        extractor.apply(ctx);

        expect(ctx.setAttrIfAbsent).toHaveBeenCalledWith(
          ATTR_KEYS.GEN_AI_EVALUATION_NAME,
          "toxicity",
        );
      });
    });

    describe("when span has a gen_ai.evaluation.result event", () => {
      it("maps it to the span's GenAI semconv attributes like the older event", () => {
        const ctx = createExtractorContext({}, void 0, [
          {
            name: "gen_ai.evaluation.result",
            timeUnixMs: Date.now(),
            attributes: {
              "gen_ai.evaluation.name": "toxicity",
              "gen_ai.evaluation.score.value": 0.95,
              "gen_ai.evaluation.score.label": "safe",
              "langwatch.evaluation.passed": true,
            },
          },
        ]);

        extractor.apply(ctx);

        expect(ctx.setAttrIfAbsent).toHaveBeenCalledWith(
          ATTR_KEYS.GEN_AI_EVALUATION_NAME,
          "toxicity",
        );
        expect(ctx.setAttrIfAbsent).toHaveBeenCalledWith(
          ATTR_KEYS.GEN_AI_EVALUATION_SCORE_VALUE,
          0.95,
        );
        expect(ctx.setAttrIfAbsent).toHaveBeenCalledWith(
          ATTR_KEYS.GEN_AI_EVALUATION_SCORE_LABEL,
          "safe",
        );
      });

      it("maps no score from a blank score value", () => {
        const ctx = createExtractorContext({}, void 0, [
          {
            name: "gen_ai.evaluation.result",
            timeUnixMs: Date.now(),
            attributes: {
              "gen_ai.evaluation.name": "toxicity",
              "gen_ai.evaluation.score.value": "",
            },
          },
        ]);

        extractor.apply(ctx);

        expect(ctx.setAttrIfAbsent).not.toHaveBeenCalledWith(
          ATTR_KEYS.GEN_AI_EVALUATION_SCORE_VALUE,
          expect.anything(),
        );
      });

      it("skips a blank-named event and maps the next evaluation event", () => {
        const ctx = createExtractorContext({}, void 0, [
          {
            name: "gen_ai.evaluation.result",
            timeUnixMs: Date.now(),
            attributes: { "gen_ai.evaluation.name": "  " },
          },
          {
            name: "langwatch.evaluation.custom",
            timeUnixMs: Date.now(),
            attributes: { json_encoded_event: JSON.stringify({ name: "toxicity", score: 1 }) },
          },
        ]);

        extractor.apply(ctx);

        expect(ctx.setAttrIfAbsent).toHaveBeenCalledWith(
          ATTR_KEYS.GEN_AI_EVALUATION_NAME,
          "toxicity",
        );
      });
    });

    describe("when span has no evaluation events", () => {
      it("does not set GenAI evaluation attributes", () => {
        const ctx = createExtractorContext({});

        extractor.apply(ctx);

        expect(ctx.out[ATTR_KEYS.GEN_AI_EVALUATION_NAME]).toBeUndefined();
      });
    });

    describe("when span has no langwatch.reserved.evaluations attribute", () => {
      it("does not leak reserved attributes to metadata", () => {
        const ctx = createExtractorContext({}, void 0, [
          {
            name: "langwatch.evaluation.custom",
            timeUnixMs: Date.now(),
            attributes: {
              json_encoded_event: JSON.stringify({ name: "test", score: 1 }),
            },
          },
        ]);

        extractor.apply(ctx);

        expect(ctx.out[ATTR_KEYS.LANGWATCH_RESERVED_EVALUATIONS]).toBeUndefined();
      });
    });
  });

  describe("given RAG contexts on the span", () => {
    describe("when span has langwatch.rag.contexts (canonical key)", () => {
      it("promotes to canonical output", () => {
        const contexts = [{ document_id: "doc-1", chunk_id: "chunk-1", content: "hello world" }];
        const ctx = createExtractorContext({
          [ATTR_KEYS.LANGWATCH_RAG_CONTEXTS]: contexts,
        });

        extractor.apply(ctx);

        expect(ctx.setAttr).toHaveBeenCalledWith(ATTR_KEYS.LANGWATCH_RAG_CONTEXTS, contexts);
        expect(ctx.out[ATTR_KEYS.LANGWATCH_RAG_CONTEXTS]).toEqual(contexts);
      });
    });

    describe("when span has langwatch.rag_contexts (legacy key)", () => {
      it("promotes to canonical output", () => {
        const contexts = [{ document_id: "doc-2", chunk_id: "chunk-2", content: "legacy data" }];
        const ctx = createExtractorContext({
          [ATTR_KEYS.LANGWATCH_RAG_CONTEXTS_LEGACY]: contexts,
        });

        extractor.apply(ctx);

        expect(ctx.setAttr).toHaveBeenCalledWith(ATTR_KEYS.LANGWATCH_RAG_CONTEXTS, contexts);
        expect(ctx.out[ATTR_KEYS.LANGWATCH_RAG_CONTEXTS]).toEqual(contexts);
      });
    });

    describe("when span has langwatch.contexts (old TS SDK key, pre-fix)", () => {
      it("does NOT promote — legacy/unrecognized key, SDK now emits langwatch.rag.contexts", () => {
        const contexts = [{ document_id: "doc-3", chunk_id: "chunk-3", content: "ts sdk data" }];
        // Old TS SDK (<=0.26.0) sent "langwatch.contexts" which is not recognized
        const ctx = createExtractorContext({
          "langwatch.contexts": JSON.stringify({
            type: "json",
            value: contexts,
          }),
        });

        extractor.apply(ctx);

        // Intentionally not promoted — SDK now emits the canonical key
        expect(ctx.out[ATTR_KEYS.LANGWATCH_RAG_CONTEXTS]).toBeUndefined();
      });
    });
  });
});
