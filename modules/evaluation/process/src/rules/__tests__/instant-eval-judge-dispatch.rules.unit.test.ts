import { AVAILABLE_EVALUATORS } from "@langwatch/evaluator-contract";
import {
  INSTANT_EVAL_JUDGE_EVALUATOR_TYPES,
  INSTANT_EVAL_JUDGE_MODEL_ID,
} from "@langwatch/instant-eval-judge-contract";
import { describe, expect, it } from "vitest";

import {
  instantEvalJudgeInputsOf,
  instantEvalJudgeOf,
} from "../instant-eval-judge-dispatch.rules.ts";

const OWN_DECISION_MODEL = "openai/decisions:gpt-6-luna";

describe("instantEvalJudgeOf", () => {
  describe("given a boolean judge whose model is LangWatch Instant (preview)", () => {
    it("answers the judge with its prompt", () => {
      expect(
        instantEvalJudgeOf({
          evaluatorType: "langevals/llm_boolean",
          settings: { model: "langwatch/instant-preview", prompt: "is it polite?" },
        }),
      ).toEqual({
        kind: "instant_eval",
        judge: { evaluatorType: "langevals/llm_boolean", settings: { prompt: "is it polite?" } },
      });
    });
  });

  describe("given every evaluator the picker offers LangWatch's model to", () => {
    /** @scenario "An evaluator Instant Evals does not answer is offered no decision model" */
    it.each(INSTANT_EVAL_JUDGE_EVALUATOR_TYPES)("answers %s, and nothing else", (evaluatorType) => {
      expect(
        instantEvalJudgeOf({ evaluatorType, settings: { model: INSTANT_EVAL_JUDGE_MODEL_ID } }),
      ).toMatchObject({ kind: "instant_eval" });
      expect(
        instantEvalJudgeOf({
          evaluatorType: "langevals/select_best_compare",
          settings: { model: INSTANT_EVAL_JUDGE_MODEL_ID },
        }),
      ).toEqual({ kind: "runs_as_today" });
    });
  });

  describe("given a boolean judge whose model is LangWatch Evals (preview), or the id the picker writes", () => {
    it.each(["langwatch/evals-preview", "langwatch/instant-evals"])(
      "marks %s as one the judge router may answer",
      (model) => {
        expect(
          instantEvalJudgeOf({
            evaluatorType: "langevals/llm_boolean",
            settings: { model, prompt: "is it polite?" },
          }),
        ).toMatchObject({ kind: "instant_eval", isRoutable: true });
      },
    );
  });

  describe("given a boolean judge whose model is LangWatch Judge (preview)", () => {
    /** @scenario "An LLM judge on LangWatch Judge (preview) is answered and billed as that model" */
    it("asks for that model by name, and is not one the router may move", () => {
      const judge = instantEvalJudgeOf({
        evaluatorType: "langevals/llm_boolean",
        settings: { model: "langwatch/judge-preview", prompt: "is it polite?" },
      });
      expect(judge).toMatchObject({ kind: "instant_eval", isLangWatchJudge: true });
      expect(judge).not.toHaveProperty("isRoutable");
    });
  });

  describe("given a score judge with a range", () => {
    it("keeps the range", () => {
      expect(
        instantEvalJudgeOf({
          evaluatorType: "langevals/llm_score",
          settings: { model: INSTANT_EVAL_JUDGE_MODEL_ID, prompt: "rate it", min: 1, max: 5 },
        }),
      ).toEqual({
        kind: "instant_eval",
        isRoutable: true,
        judge: {
          evaluatorType: "langevals/llm_score",
          settings: { prompt: "rate it", min: 1, max: 5 },
        },
      });
    });
  });

  describe("given a category judge with no saved categories or prompt", () => {
    it("reads the evaluator's own defaults", () => {
      const defaults = AVAILABLE_EVALUATORS["langevals/llm_category"]?.settings as Record<
        string,
        { default: unknown }
      >;

      expect(
        instantEvalJudgeOf({
          evaluatorType: "langevals/llm_category",
          settings: { model: INSTANT_EVAL_JUDGE_MODEL_ID },
        }),
      ).toEqual({
        kind: "instant_eval",
        isRoutable: true,
        judge: {
          evaluatorType: "langevals/llm_category",
          settings: { prompt: defaults.prompt?.default, categories: defaults.categories?.default },
        },
      });
    });
  });

  describe("given a judge on a provider model", () => {
    it("answers nothing, so the judge runs as today", () => {
      expect(
        instantEvalJudgeOf({
          evaluatorType: "langevals/llm_boolean",
          settings: { model: "openai/gpt-5-mini", prompt: "is it polite?" },
        }),
      ).toEqual({ kind: "runs_as_today" });
    });
  });

  describe("given an evaluator that is not an LLM judge", () => {
    it("answers nothing, even when its settings name Instant Evals", () => {
      expect(
        instantEvalJudgeOf({
          evaluatorType: "presidio/pii_detection",
          settings: { model: INSTANT_EVAL_JUDGE_MODEL_ID },
        }),
      ).toEqual({ kind: "runs_as_today" });
    });
  });

  describe("given no settings", () => {
    it("answers nothing", () => {
      expect(
        instantEvalJudgeOf({ evaluatorType: "langevals/llm_boolean", settings: undefined }),
      ).toEqual({ kind: "runs_as_today" });
    });
  });

  describe("given a judge whose model is an own decision model", () => {
    /** @scenario "A judge on an own decision model is answered by Instant Evals" */
    it("answers the judge and carries the picked model", () => {
      expect(
        instantEvalJudgeOf({
          evaluatorType: "langevals/llm_boolean",
          settings: { model: OWN_DECISION_MODEL, prompt: "is it polite?" },
        }),
      ).toEqual({
        kind: "instant_eval",
        decisionModel: OWN_DECISION_MODEL,
        judge: { evaluatorType: "langevals/llm_boolean", settings: { prompt: "is it polite?" } },
      });
    });

    it("keeps a score judge's range, as for Instant Evals", () => {
      expect(
        instantEvalJudgeOf({
          evaluatorType: "langevals/llm_score",
          settings: { model: OWN_DECISION_MODEL, prompt: "rate it", min: 0, max: 10 },
        }),
      ).toEqual({
        kind: "instant_eval",
        decisionModel: OWN_DECISION_MODEL,
        judge: {
          evaluatorType: "langevals/llm_score",
          settings: { prompt: "rate it", min: 0, max: 10 },
        },
      });
    });
  });

  describe("given a judge whose model only looks like a decision model", () => {
    /** @scenario "A judge on an id the decision model catalogue does not hold runs as it does today" */
    it("answers nothing for an id the catalogue does not hold", () => {
      expect(
        instantEvalJudgeOf({
          evaluatorType: "langevals/llm_boolean",
          settings: { model: "openai/decisions:made-up", prompt: "is it polite?" },
        }),
      ).toEqual({ kind: "runs_as_today" });
    });

    it("answers nothing for a model that is not text", () => {
      expect(
        instantEvalJudgeOf({ evaluatorType: "langevals/llm_boolean", settings: { model: 7 } }),
      ).toEqual({ kind: "runs_as_today" });
    });
  });
});

describe("instantEvalJudgeInputsOf", () => {
  describe("given mapped input, output and contexts", () => {
    it("reads text as is and each context as its text", () => {
      expect(
        instantEvalJudgeInputsOf({
          data: {
            input: "question",
            output: "answer",
            contexts: ["first", { content: "second" }, { id: 3 }],
          },
          prompt: "is it right?",
        }),
      ).toEqual({
        input: "question",
        output: "answer",
        contexts: ["first", "second", JSON.stringify({ id: 3 })],
      });
    });
  });

  describe("given structured input and output", () => {
    it("reads them as JSON", () => {
      expect(
        instantEvalJudgeInputsOf({
          data: { input: { a: 1 }, output: [1, 2], contexts: "one context" },
          prompt: "is it right?",
        }),
      ).toEqual({ input: '{"a":1}', output: "[1,2]", contexts: ["one context"] });
    });
  });

  describe("given nothing mapped", () => {
    it("reads empty", () => {
      expect(instantEvalJudgeInputsOf({ data: { input: null }, prompt: "is it right?" })).toEqual(
        {},
      );
    });
  });

  describe("given a conversation-level statement whose prompt reads {{conversation}}", () => {
    /** @scenario "A decision judge reads the conversation its prompt names" */
    it("carries the transcript as a named input and nothing else", () => {
      const conversation = "# Conversation `c-1`\n\n**User:**\n\nI want a refund";
      expect(
        instantEvalJudgeInputsOf({
          data: { conversation, TraceId: "trace-1", ConversationId: "c-1" },
          prompt: "Read {{conversation}}.\nAnswer true if the user got frustrated.",
        }),
      ).toEqual({ named: [{ name: "conversation", text: conversation }] });
    });
  });

  describe("given a prompt that never names the conversation", () => {
    const row = { conversation: "the transcript", TraceId: "trace-1", ConversationId: "c-1" };

    /** @scenario "A decision judge never skips a conversation that has text" */
    it("reads the conversation when nothing else carries text", () => {
      const named = [{ name: "conversation", text: "the transcript" }];
      const read = (prompt: string) => instantEvalJudgeInputsOf({ data: row, prompt });

      expect(read("Did the user get frustrated?")).toEqual({ named });
      expect(read("Read {{ConversationTranscript}}.")).toEqual({ named });
      expect(
        instantEvalJudgeInputsOf({ data: { ...row, input: " " }, prompt: "Is it right?" }),
      ).toEqual({ input: " ", named });
    });

    it("leaves the conversation out when the row holds other text to judge", () => {
      expect(
        instantEvalJudgeInputsOf({ data: { ...row, output: "an answer" }, prompt: "Is it right?" }),
      ).toEqual({ output: "an answer" });
    });
  });

  describe("given a prompt that names a variable twice and one the row does not hold", () => {
    it("reads the held one once", () => {
      expect(
        instantEvalJudgeInputsOf({
          data: { conversation: "the transcript" },
          prompt: "Read {{conversation}}, then {{ conversation }} again, and {{missing}}.",
        }),
      ).toEqual({ named: [{ name: "conversation", text: "the transcript" }] });
    });
  });
});
