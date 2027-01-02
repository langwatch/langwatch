/**
 * @vitest-environment node
 * @see modules/evaluation/specs/judge-media.feature
 */
import type { EvaluatorEngine } from "@langwatch/evaluator-contract";
import { INSTANT_EVAL_JUDGE_MODEL_ID } from "@langwatch/instant-eval-judge-contract";
import type { DecisionModelResolution } from "@langwatch/model-provider-contract";
import { describe, expect, it } from "vitest";

import {
  base64Of,
  CAT,
  dataUriOf,
  PASS_FAIL,
  project,
  spansWithFiles,
} from "../../../../__tests__/support/judge-media.fixtures.ts";
import { onlineEvaluationResultColumns } from "../../../../rules/evaluation-result-columns.rules.ts";

describe("Feature: An LLM judge reads the images and audio it is asked about", () => {
  describe("given online evaluations judged on text, an image, and audio with an image", () => {
    /** @scenario "A run records what it was judged on" */
    it.each([
      ["text", []],
      ["image", spansWithFiles({ answers: [] })],
      ["audio", spansWithFiles()],
    ])("records %s", async (judgedOn, spans) => {
      const { judgeOnline } = project({ trace: { spans } });

      const result = await judgeOnline();

      const columns = onlineEvaluationResultColumns({
        evaluatorType: "langevals/llm_boolean",
        engine: PASS_FAIL,
        judged: true,
        threadId: undefined,
        judgedOn: result.judgedOn,
      });
      expect(columns.judgedOn).toBe(judgedOn);
    });

    /** @scenario "A run records what it was judged on" */
    it("answers an evaluate API call with no such field", async () => {
      const { judge } = project();

      const result = await judge({ data: { output: dataUriOf(CAT) } });

      expect(result).toMatchObject({ status: "processed" });
      expect(result).not.toHaveProperty("judgedOn");
    });
  });

  describe("given a judge on a decision model", () => {
    const DECISION: EvaluatorEngine = { kind: "decision", resultType: "pass_fail" };
    const own = (wire: "openai_decisions" | "gemini_decisions"): DecisionModelResolution => ({
      kind: "own",
      model: "acme/decision-1",
      wire,
      providerModel: "decision-1",
      endpoint: "https://decisions.test/v1",
      authHeader: "bearer",
      apiKey: "a-key",
    });

    /** @scenario "A decision model that reads text only refuses a file by name" */
    it.each<[string, DecisionModelResolution]>([
      ["LangWatch Evals (preview)", { kind: "langwatch" }],
      ["acme/decision-1", own("openai_decisions")],
    ])("skips a field that is one file, naming %s", async (name, decisionModel) => {
      const { judge, decisions } = project({ decisionModel });

      const result = await judge({
        data: { output: dataUriOf(CAT) },
        model: INSTANT_EVAL_JUDGE_MODEL_ID,
      });

      expect(decisions).toEqual([]);
      expect(result).toMatchObject({ status: "skipped" });
      expect(result.details).toContain(
        `The output cannot be judged: its image is not read by ${name}`,
      );
    });

    /** @scenario "A text-only decision model says which files it did not read" */
    it("judges the text and counts the files it did not read", async () => {
      const { judgeOnline, decisions } = project({
        trace: { spans: spansWithFiles({ answers: [] }) },
      });

      const result = await judgeOnline({ engine: DECISION, model: INSTANT_EVAL_JUDGE_MODEL_ID });

      expect(decisions[0]).not.toHaveProperty("media");
      expect(decisions[0]?.text).toContain("What is on this picture?");
      expect(result.details).toContain("The judge did not get 1 image in the input");
      expect(result.judgedOn).toBeUndefined();
    });

    /** @scenario "Gemini Decision reads the media" */
    it("sends the text and the image to Gemini Decision", async () => {
      const { judgeOnline, decisions } = project({
        decisionModel: own("gemini_decisions"),
        trace: { spans: spansWithFiles({ answers: [] }) },
      });

      const result = await judgeOnline({ engine: DECISION, model: INSTANT_EVAL_JUDGE_MODEL_ID });

      expect(decisions[0]?.media).toEqual([
        { type: "text", text: "[image 1] in the input:" },
        { type: "image", data: base64Of(CAT), mediaType: "image/png" },
      ]);
      expect(decisions[0]?.text).toContain("[image 1]");
      expect(result.judgedOn).toBe("image");
    });

    /** @scenario "A conversation the prompt does not name is read for files too" */
    it("counts the image of a conversation judged on its own", async () => {
      const { judge, decisions } = project();
      const conversation = "- user: /api/files/project-1/cat what is it?\n- assistant: a cat";

      const result = await judge({ data: { conversation }, model: INSTANT_EVAL_JUDGE_MODEL_ID });

      expect(decisions[0]?.text).toContain("a cat");
      expect(decisions[0]?.text).not.toContain("/api/files/");
      expect(result.details).toContain("The judge did not get 1 file in the conversation");
    });

    /** @scenario "With the flag off a decision judge reads the text as before" */
    it("says nothing of files while the project has the flag off", async () => {
      const { judge, decisions } = project({ isMediaOn: false });
      const output = dataUriOf(CAT);

      const result = await judge({ data: { output }, model: INSTANT_EVAL_JUDGE_MODEL_ID });

      expect(decisions[0]?.text).toContain(output);
      expect(result).toMatchObject({ status: "processed" });
      expect(result.details ?? "").not.toContain("did not get");
    });

    /** @scenario "A guardrail on a decision model reads an image by the blocking flag" */
    it.each([true, false])(
      "judges a guardrail's image as text until the blocking flag is on, editor %s",
      async (isMediaOn) => {
        const call = {
          data: { output: dataUriOf(CAT) },
          model: INSTANT_EVAL_JUDGE_MODEL_ID,
          isGuardrail: true,
        };
        const before = project({ isMediaOn });
        const after = project({ isMediaOn, isBlocking: true });

        expect(await before.judge(call)).toMatchObject({ status: "processed", passed: true });
        expect(before.decisions[0]?.text).toContain(call.data.output);
        expect(await after.judge(call)).toMatchObject({
          status: "skipped",
          details: expect.stringContaining("The output cannot be judged: its image is not read"),
        });
        expect(after.decisions).toEqual([]);
      },
    );

    /** @scenario "A guardrail on a virtual key reads an image as with the editor off" */
    it.each([
      { model: INSTANT_EVAL_JUDGE_MODEL_ID, direction: "request" },
      { model: INSTANT_EVAL_JUDGE_MODEL_ID, direction: "response" },
      { model: "openai/gpt-5-mini", direction: "request" },
      { model: "openai/gpt-5-mini", direction: "response" },
    ] as const)(
      "answers a virtual key's $direction guardrail on $model as with the editor off",
      async ({ model, direction }) => {
        const answerOf = async (flags: { isMediaOn: boolean; isBlocking: boolean }) => {
          const { judge, decisions } = project(flags);
          const data = { input: dataUriOf(CAT), output: dataUriOf(CAT) };
          const result = await judge({ data, model, guardrailDirection: direction });
          return { result, read: decisions.map(({ text, media }) => ({ text, media })) };
        };

        const before = await answerOf({ isMediaOn: false, isBlocking: false });

        expect(before.result).toMatchObject({ status: "processed", passed: true });
        for (const isBlocking of [false, true]) {
          expect(await answerOf({ isMediaOn: true, isBlocking })).toEqual(before);
        }
      },
    );

    /** @scenario "JSON text nested too deep to write again is read as plain text" */
    it("judges deeply nested JSON that names a file while the project has the flag off", async () => {
      const { judge, decisions } = project({ isMediaOn: false });
      const nested = `${"[".repeat(20_000)}${"]".repeat(20_000)}`;
      const output = `["/api/files/project-1/cat", ${nested}]`;

      const result = await judge({ data: { output }, model: INSTANT_EVAL_JUDGE_MODEL_ID });

      expect(decisions[0]?.text).toContain("/api/files/project-1/cat");
      expect(result).toMatchObject({ status: "processed" });
    });

    /** @scenario "A kept verdict is never reused for a call with files" */
    it.each([
      ["reuses the verdict of a text", {}, 1],
      ["judges a text with an image again", { spans: spansWithFiles({ answers: [] }) }, 2],
    ])("%s", async (_name, trace, calls) => {
      const { judgeOnline, decisions } = project({
        decisionModel: own("gemini_decisions"),
        keepsVerdicts: true,
        trace,
      });

      await judgeOnline({ engine: DECISION, model: INSTANT_EVAL_JUDGE_MODEL_ID });
      await judgeOnline({ engine: DECISION, model: INSTANT_EVAL_JUDGE_MODEL_ID });

      expect(decisions).toHaveLength(calls);
    });
  });
});
