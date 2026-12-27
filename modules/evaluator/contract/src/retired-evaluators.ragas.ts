/**
 * The word-overlap scores that came with RAGAS. Neither tells whether an answer is right, so each
 * is now the question it stood for, asked of a decision model (ADR-286). The checks that ask a
 * model keep their ids, and run as the judges of ragas-judge.ts.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import { z } from "zod";

import type { RetiredEvaluator } from "./evaluators.ts";

export const RAGAS_BLEU_SCORE = "ragas/bleu_score";
export const RAGAS_ROUGE_SCORE = "ragas/rouge_score";

/** The output says what the expected output says. */
export const SAME_MEANING_PROMPT = `Compare the output {{output}} with {{expected_output}}.
Answer true if the output says the same thing as the expected output, in the same words or in others.
Answer false if the output leaves out, adds or changes something that matters.`;

const ROUGE_SETTINGS = {
  rouge_type: { description: "No longer used: the judge answers yes or no", default: "rouge1" },
  measure_type: { description: "No longer used: the judge answers yes or no", default: "fmeasure" },
};

function overlapScore({
  name,
  settings,
}: {
  name: string;
  settings: RetiredEvaluator["definition"]["settings"];
}): RetiredEvaluator["definition"] {
  return {
    name,
    description: "Asks a decision model whether the output says the same as the expected output.",
    category: "quality",
    isGuardrail: false,
    requiredFields: ["output", "expected_output"],
    optionalFields: [],
    settings,
    envVars: [],
    result: {
      passed: { description: "True when the two say the same thing" },
      score: { description: "1 when the two say the same thing, 0 when they do not" },
      label: { description: "The judge's answer: false when something that matters differs" },
    },
  };
}

const ASKED = {
  evaluatorType: "langevals/llm_boolean",
  engine: { kind: "decision", resultType: "pass_fail", failOn: ["false"] },
  promptOf: () => SAME_MEANING_PROMPT,
} satisfies Pick<RetiredEvaluator, "evaluatorType" | "engine" | "promptOf">;

export const RETIRED_RAGAS_EVALUATORS: Readonly<Record<string, RetiredEvaluator>> = {
  [RAGAS_BLEU_SCORE]: {
    ...ASKED,
    definition: overlapScore({ name: "BLEU Score", settings: {} }),
    settingsSchema: z.object({}),
  },
  [RAGAS_ROUGE_SCORE]: {
    ...ASKED,
    definition: overlapScore({ name: "ROUGE Score", settings: ROUGE_SETTINGS }),
    settingsSchema: z.object({
      rouge_type: z
        .union([z.literal("rouge1"), z.literal("rougeL")])
        .describe(ROUGE_SETTINGS.rouge_type.description)
        .default("rouge1"),
      measure_type: z
        .union([z.literal("fmeasure"), z.literal("precision"), z.literal("recall")])
        .describe(ROUGE_SETTINGS.measure_type.description)
        .default("fmeasure"),
    }),
  },
};
