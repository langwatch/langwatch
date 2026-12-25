/**
 * Built-in evaluators that are no longer in the catalogue, each with the judge its id and settings
 * now mean (ADR-286). The upgrade's move writes that judge; a call by the old id runs it.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import type { EvaluatorJudgeEngine } from "./evaluator-engine.ts";
import type { EvaluatorDefinition } from "./evaluator.ts";
import {
  LANGUAGE_DETECTION_FAIL_ON,
  languageDetectionPromptOf,
} from "./language-detection-question.ts";

/** The id language detection had while a library answered it. */
export const LANGUAGE_DETECTION = "lingua/language_detection";

type RetiredEvaluator = Readonly<{
  /** What a row or a call still naming the id is called, and the fields it sends. */
  definition: EvaluatorDefinition;
  evaluatorType: "langevals/llm_boolean";
  engine: EvaluatorJudgeEngine;
  promptOf: (settings: unknown) => string;
}>;

const RETIRED_EVALUATORS: Readonly<Record<string, RetiredEvaluator>> = {
  [LANGUAGE_DETECTION]: {
    definition: {
      name: "Language Detection",
      description: "Asks a decision model whether the output is in the right language.",
      category: "quality",
      isGuardrail: true,
      requiredFields: ["output"],
      optionalFields: ["input"],
      settings: {},
      envVars: [],
      result: {
        passed: { description: "True when the output is in the right language" },
        score: { description: "1 when the output is in the right language, 0 when it is not" },
        label: { description: "The judge's answer: true when the language is wrong" },
      },
    },
    evaluatorType: "langevals/llm_boolean",
    engine: {
      kind: "decision",
      resultType: "pass_fail",
      failOn: [...LANGUAGE_DETECTION_FAIL_ON],
    },
    promptOf: languageDetectionPromptOf,
  },
};

/** A judge as an evaluator stores it: its type, its settings and its engine. */
export type RetiredEvaluatorJudge = Readonly<{
  evaluatorType: string;
  settings: { model: string; prompt: string };
  engine: EvaluatorJudgeEngine;
}>;

/** What an evaluator id means today: the judge it was retired to, or itself. */
export type RetiredEvaluatorReading =
  | Readonly<{ kind: "retired"; judgeOn: (model: string) => RetiredEvaluatorJudge }>
  | Readonly<{ kind: "current" }>;

export function readRetiredEvaluator({
  evaluatorType,
  settings,
}: {
  evaluatorType: string;
  settings: unknown;
}): RetiredEvaluatorReading {
  const [retired] = retiredRows(evaluatorType);
  if (!retired) return { kind: "current" };
  const { engine, promptOf } = retired;
  const prompt = promptOf(settings);
  return {
    kind: "retired",
    judgeOn: (model) => ({
      evaluatorType: retired.evaluatorType,
      settings: { model, prompt },
      engine,
    }),
  };
}

export function isRetiredEvaluatorType(evaluatorType: string): boolean {
  return retiredRows(evaluatorType).length > 0;
}

/** The definition a retired id had: one, or none for an id that is not retired. */
export function retiredEvaluatorDefinitions(evaluatorType: string): EvaluatorDefinition[] {
  return retiredRows(evaluatorType).map(({ definition }) => definition);
}

/** The table's row for an id: one, or none. */
function retiredRows(evaluatorType: string): RetiredEvaluator[] {
  return Object.entries(RETIRED_EVALUATORS)
    .filter(([id]) => id === evaluatorType)
    .map(([, row]) => row);
}
