/**
 * @vitest-environment node
 * @see modules/evaluator/specs/ragas-judges.feature
 */
import {
  type ListScoreFormula,
  RAGAS_RESPONSE_CONTEXT_PRECISION,
  RAGAS_RESPONSE_CONTEXT_RECALL,
  ragasJudgesOf,
} from "@langwatch/evaluator-contract";
import { describe, expect, it } from "vitest";

import type { LlmJudgeListVerdict } from "../evaluation-llm-judge-list.rules.ts";
import {
  llmJudgeRequestOf,
  llmJudgeResultOf,
  llmJudgeSettingsOf,
} from "../evaluation-llm-judge.rules.ts";

const SUPPORTED = { item: "Paris is in France", reason: "The context says so.", passes: true };
const UNSUPPORTED = { item: "It has 9 rivers", reason: "No context says it.", passes: false };

function resultOf({
  formula,
  verdict,
  data = {},
}: {
  formula: ListScoreFormula;
  verdict: LlmJudgeListVerdict;
  data?: Record<string, unknown>;
}) {
  return llmJudgeResultOf({
    engine: { kind: "llm_judge", resultType: "score" },
    verdict,
    costUsd: 0.002,
    list: { scoreFromList: formula, data },
  });
}

function judgeSettingsOf(evaluatorType: string): Record<string, unknown> {
  const reads = ["input", "output", "contexts"];
  const [judge] = ragasJudgesOf({ evaluatorType, settings: {}, reads });
  if (!judge) throw new Error(`${evaluatorType} has no judge`);
  return judge.settings;
}

function requestOf({
  settings,
  data,
}: {
  settings: Record<string, unknown>;
  data: Record<string, unknown>;
}) {
  const read = llmJudgeSettingsOf({ resultType: "score", settings });
  return llmJudgeRequestOf({ resultType: "score", settings: read, data });
}

describe("the result of a list verdict", () => {
  /** @scenario The details list every item with its verdict and reason */
  it("gives the score, each item and the cost", () => {
    const verdict = { items: [SUPPORTED, UNSUPPORTED] };

    expect(resultOf({ formula: "share", verdict })).toEqual({
      status: "processed",
      score: 0.5,
      cost: { amount: 0.002, currency: "USD" },
      details: [
        'Pass: "Paris is in France"\nThe context says so.',
        'Fail: "It has 9 rivers"\nNo context says it.',
      ].join("\n\n"),
    });
  });

  /** @scenario The details keep the two sides of a comparison apart */
  it("lists each side under its heading", () => {
    const verdict = { items: [SUPPORTED], expected_items: [UNSUPPORTED] };

    expect(resultOf({ formula: "f1", verdict })).toMatchObject({
      score: 0.67,
      details: expect.stringMatching(
        /# Claims in the output\nPass: [^]*# Claims in the expected output\nFail: /,
      ),
    });
  });

  /** @scenario An answer with no claims is skipped */
  it("skips an empty list", () => {
    const result = resultOf({ formula: "share", verdict: { items: [] } });

    expect(result).toMatchObject({ status: "skipped" });
  });

  /** @scenario An answer that does not know is skipped only when almost nothing in it passes */
  it("skips an I don't know that nothing supports, and scores one that is half supported", () => {
    const none = { items: [UNSUPPORTED], says_dont_know: true };
    const half = { items: [SUPPORTED, UNSUPPORTED], says_dont_know: true };

    expect(resultOf({ formula: "share", verdict: none })).toMatchObject({ status: "skipped" });
    expect(resultOf({ formula: "share", verdict: half })).toMatchObject({ score: 0.5 });
  });

  /** @scenario A context without a verdict is an error, not a guess */
  it("is an error when a context has no verdict", () => {
    const contexts = [1, 3].map((context) => ({ context, reason: "Useful.", passes: true }));
    const result = resultOf({
      formula: "average_precision",
      verdict: { contexts },
      data: { contexts: ["a", "b", "c"] },
    });

    expect(result).toMatchObject({
      status: "error",
      details: expect.stringContaining("2 of 3 contexts"),
    });
  });
});

describe("the request of a list judge", () => {
  /** @scenario A list judge is asked for its list */
  it.each([
    { formula: "share", answer: { items: [SUPPORTED] } },
    { formula: "f1", answer: { items: [SUPPORTED], expected_items: [UNSUPPORTED] } },
    {
      formula: "average_precision",
      answer: { contexts: [{ context: 1, reason: "", passes: true }] },
    },
  ])("asks for the list $formula reads", ({ formula, answer }) => {
    const request = requestOf({
      settings: { prompt: "Judge {{output}}", score_from_list: formula },
      data: { output: "Paris is in France" },
    });
    if (request.kind !== "ask") throw new Error(request.details);

    expect(request.schema.safeParse(answer).success).toBe(true);
    expect(request.schema.safeParse({ reasoning: "", score: 1 }).success).toBe(false);
  });

  /** @scenario Contexts that do not fit are not scored by rank */
  it("skips contexts that would be cut", () => {
    const { over_max_tokens: _, ...settings } = judgeSettingsOf(RAGAS_RESPONSE_CONTEXT_PRECISION);
    const contexts = Array.from({ length: 5 }, () => "long context ".repeat(2000));
    const request = requestOf({ settings, data: { input: "Where?", output: "Here", contexts } });

    expect(request).toMatchObject({ kind: "skip", reason: "evaluator_input_too_large" });
  });

  /** @scenario The model reads only the fields the prompt names */
  it("leaves out an output the prompt does not name", () => {
    const output = "The capital is Lyon. ".repeat(2000);
    const request = requestOf({
      settings: judgeSettingsOf(RAGAS_RESPONSE_CONTEXT_RECALL),
      data: { input: "Capital?", output, contexts: ["Paris"], expected_output: "Paris" },
    });

    expect(request.kind).toBe("ask");
    expect(JSON.stringify(request)).not.toContain("Lyon");
  });
});
