/**
 * @vitest-environment node
 * @see modules/evaluation/specs/online-evaluation-llm-judge.feature
 */
import type { EvaluatorJudgeEngine } from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import {
  failOnApplied,
  llmJudgeRequestOf,
  llmJudgeResultOf,
  llmJudgeSettingsOf,
} from "../evaluation-llm-judge.rules.ts";

const CATEGORIES = [
  { name: "solved", description: "The agent solved the problem" },
  { name: "unsolved", description: "The agent did not solve it" },
];

function askOf(request: ReturnType<typeof llmJudgeRequestOf>) {
  if (request.kind !== "ask") throw new Error(`expected a call, got a skip: ${request.details}`);
  return request;
}

function userTextOf(request: ReturnType<typeof askOf>): string {
  const [turn] = request.messages;
  if (turn?.role !== "user") throw new Error("expected one user turn");
  return turn.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

const judge = (engine: Omit<EvaluatorJudgeEngine, "kind">): EvaluatorJudgeEngine => ({
  kind: "llm_judge",
  ...engine,
});

describe("Feature: An online evaluation's LLM judge runs in TypeScript", () => {
  describe("given a judge whose prompt names {{output}}", () => {
    describe("when it judges a trace with an input and an output", () => {
      /** @scenario The judge reads the prompt as instructions and the mapped trace data as content */
      it("sends the sections and the task, with {{output}} filled in the prompt", () => {
        const settings = llmJudgeSettingsOf({
          resultType: "pass_fail",
          settings: { model: "openai/gpt-6-luna", prompt: "Return false when {{output}} is rude" },
        });
        const request = askOf(
          llmJudgeRequestOf({
            resultType: "pass_fail",
            settings,
            data: { input: "hi", output: "go away" },
          }),
        );

        expect(userTextOf(request)).toBe(
          "# Input\nhi\n\n# Output\ngo away\n\n# Task\nReturn false when go away is rude",
        );
        expect(request.system).toContain("Return false when go away is rude");
        expect(request.system).toContain("never invert it");
        expect(request.schema.parse({ reasoning: "r", result: false })).toEqual({
          reasoning: "r",
          result: false,
        });
      });
    });
  });

  describe("given a category judge with the categories solved and unsolved", () => {
    describe("when it judges a trace", () => {
      /** @scenario A category judge lists its categories and may only answer one of them */
      it("lists both categories and accepts only those labels", () => {
        const settings = llmJudgeSettingsOf({
          resultType: "category",
          settings: { prompt: "Did the agent solve it?", categories: CATEGORIES },
        });
        const request = askOf(
          llmJudgeRequestOf({ resultType: "category", settings, data: { output: "Done!" } }),
        );

        expect(request.system).toBe(
          "Did the agent solve it?\n\n# Categories\n- solved: The agent solved the problem\n- unsolved: The agent did not solve it",
        );
        expect(request.schema.validate({ reasoning: "r", label: "solved" })).toBe(true);
        expect(request.schema.validate({ reasoning: "r", label: "maybe" })).toBe(false);
      });
    });
  });

  describe("given a trace whose mapped input, output and contexts are all empty", () => {
    /** @scenario A judge with nothing to read is skipped without a call */
    it("skips with No content to evaluate", () => {
      const settings = llmJudgeSettingsOf({ resultType: "pass_fail", settings: {} });

      expect(
        llmJudgeRequestOf({
          resultType: "pass_fail",
          settings,
          data: { input: "", output: null, contexts: [" "] },
        }),
      ).toEqual({ kind: "skip", details: "No content to evaluate" });
    });
  });

  describe("given a category judge whose settings list no categories", () => {
    /** @scenario A category judge with no categories is skipped without a call */
    it("skips, and reads the catalogue default only when the setting is unset", () => {
      const fromDefault = llmJudgeSettingsOf({ resultType: "category", settings: {} });
      expect(fromDefault.categories.length).toBeGreaterThan(0);

      const saved = llmJudgeSettingsOf({
        resultType: "category",
        settings: { prompt: "Classify", categories: [] },
      });
      const request = llmJudgeRequestOf({
        resultType: "category",
        settings: saved,
        data: { output: "x" },
      });
      expect(saved.categories).toEqual([]);
      expect(request.kind).toBe("skip");
    });
  });

  describe("given a judge whose max tokens is far below a long output", () => {
    /** @scenario Content over the judge's max tokens is cut keeping both ends */
    it("cuts the output keeping its opening and ending, and notes what was left out", () => {
      const output = `OPENING ${"filler ".repeat(4_000)}ENDING`;
      const settings = llmJudgeSettingsOf({
        resultType: "pass_fail",
        settings: { prompt: "Rude?", max_tokens: 1_000 },
      });
      const request = askOf(
        llmJudgeRequestOf({ resultType: "pass_fail", settings, data: { output } }),
      );
      const text = userTextOf(request);

      expect(text.length).toBeLessThan(output.length / 4);
      expect(text).toContain("OPENING");
      expect(text).toContain("ENDING");
      expect(request.note).toMatch(/tokens were omitted .* maximum of 1000 tokens/);
    });

    /** @scenario A prompt that leaves no room within the max tokens skips the run */
    it("skips when the prompt alone fills the budget", () => {
      const settings = llmJudgeSettingsOf({
        resultType: "pass_fail",
        settings: { prompt: "word ".repeat(400), max_tokens: 300 },
      });

      const request = llmJudgeRequestOf({
        resultType: "pass_fail",
        settings,
        data: { output: "x" },
      });

      expect(request).toMatchObject({ kind: "skip" });
      expect(request.kind === "skip" && request.details).toContain("leaves no room");
    });
  });

  describe("given a judge result whose failing answers were already applied", () => {
    /** @scenario A decision model's answer reads the judge's failing answers too */
    it("reads the same verdict when applied again", () => {
      const engine = judge({ resultType: "pass_fail", failOn: ["true"] });
      const once = failOnApplied({
        engine,
        result: { status: "processed", passed: true, score: 1 },
      });

      expect(once).toMatchObject({ passed: false, score: 0, label: "true" });
      expect(failOnApplied({ engine, result: once })).toEqual(once);
    });
  });

  describe("given a pass/fail judge", () => {
    /** @scenario A pass/fail judge fails on false unless the evaluator marks another answer */
    it("fails on false by default and on true when failOn says so", () => {
      const plain = judge({ resultType: "pass_fail" });
      const inverted = judge({ resultType: "pass_fail", failOn: ["true"] });
      const answer = (engine: EvaluatorJudgeEngine, result: boolean) =>
        llmJudgeResultOf({ engine, verdict: { reasoning: "r", result }, costUsd: null });

      expect(answer(plain, true)).toMatchObject({ passed: true, score: 1 });
      expect(answer(plain, false)).toMatchObject({ passed: false, score: 0 });
      expect(answer(inverted, true)).toMatchObject({ passed: false, score: 0 });
      expect(answer(inverted, false)).toMatchObject({ passed: true, score: 1 });
    });
  });

  describe("given a category judge whose failOn is unsolved", () => {
    /** @scenario A category answer marked as failing fails the run */
    it("fails unsolved and passes solved, recording the label", () => {
      const engine = judge({ resultType: "category", failOn: ["unsolved"] });
      const answer = (label: string) =>
        llmJudgeResultOf({ engine, verdict: { reasoning: "r", label }, costUsd: null });

      expect(answer("unsolved")).toMatchObject({ label: "unsolved", passed: false });
      expect(answer("solved")).toMatchObject({ label: "solved", passed: true });
    });
  });

  describe("given a category judge with no failOn", () => {
    /** @scenario A category judge with no failing answers records its label with no verdict */
    it("records the label and no pass or fail", () => {
      const result = llmJudgeResultOf({
        engine: judge({ resultType: "category" }),
        verdict: { reasoning: "r", label: "solved" },
        costUsd: null,
      });

      expect(result).toEqual({ status: "processed", details: "r", label: "solved" });
    });
  });

  describe("given a score judge", () => {
    /** @scenario A score judge records its score with no verdict */
    it("records the score and no pass or fail", () => {
      const result = llmJudgeResultOf({
        engine: judge({ resultType: "score" }),
        verdict: { reasoning: "r", score: 0.7 },
        costUsd: null,
      });

      expect(result).toEqual({ status: "processed", details: "r", score: 0.7 });
    });
  });

  describe("given a judge call that answered with a justification and a cost", () => {
    /** @scenario The judge's justification and cost are recorded on the run */
    it("records the justification as details and the cost in USD, and no cost when unpriced", () => {
      const engine = judge({ resultType: "pass_fail" });
      const verdict = { reasoning: "The output thanks the user.", result: true };

      expect(llmJudgeResultOf({ engine, verdict, costUsd: 0.0004 })).toMatchObject({
        details: "The output thanks the user.",
        cost: { amount: 0.0004, currency: "USD" },
      });
      expect(llmJudgeResultOf({ engine, verdict, costUsd: null })).not.toHaveProperty("cost");
    });
  });
});
