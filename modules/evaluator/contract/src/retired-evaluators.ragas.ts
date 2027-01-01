/**
 * The word-overlap scores that came with RAGAS. Neither tells whether an answer is right, so each
 * is now the question it stood for (ADR-286). The checks that ask a model keep their ids, and run
 * as the judges of ragas-judge.ts.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import { z } from "zod";

import type { RetiredEvaluator } from "./retired-evaluators.row.ts";

/** The output says what the expected output says. */
export const SAME_MEANING_PROMPT = `Compare the output {{output}} with {{expected_output}}.
Answer true if the output says the same thing as the expected output, in the same words or in others.
Answer false if the output leaves out, adds or changes something that matters.`;

const NOT_READ = "No longer used: the judge answers yes or no";

const bleuScore: RetiredEvaluator = {
  definition: {
    name: "BLEU Score",
    description: "Asks a model whether the output says the same as the expected output.",
    category: "quality",
    isGuardrail: false,
    requiredFields: ["output", "expected_output"],
    optionalFields: [],
    settings: {},
    envVars: [],
    result: {
      passed: { description: "True when the two say the same thing" },
      score: { description: "1 when the two say the same thing, 0 when they do not" },
      label: { description: "The judge's answer: false when something that matters differs" },
    },
  },
  settingsSchema: z.object({}),
  evaluatorType: "langevals/llm_boolean",
  verdict: { resultType: "pass_fail", failOn: ["false"] },
  promptOf: () => SAME_MEANING_PROMPT,
};

const rougeScore: RetiredEvaluator = {
  ...bleuScore,
  definition: {
    ...bleuScore.definition,
    name: "ROUGE Score",
    settings: {
      rouge_type: { description: NOT_READ, default: "rouge1" },
      measure_type: { description: NOT_READ, default: "fmeasure" },
    },
  },
  settingsSchema: z.object({
    rouge_type: z.enum(["rouge1", "rougeL"]).describe(NOT_READ).default("rouge1"),
    measure_type: z
      .enum(["fmeasure", "precision", "recall"])
      .describe(NOT_READ)
      .default("fmeasure"),
  }),
};

export const RETIRED_RAGAS_EVALUATORS: Readonly<Record<string, RetiredEvaluator>> = {
  "ragas/bleu_score": bleuScore,
  "ragas/rouge_score": rougeScore,
};
