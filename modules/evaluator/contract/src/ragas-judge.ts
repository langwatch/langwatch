/**
 * The LangWatch judge each ported RAGAS evaluator means: the same question and the same result,
 * with the prompt in its settings where a person can read and edit it.
 * @see modules/evaluator/specs/ragas-judges.feature
 */
import { z } from "zod";

import type { EvaluatorJudgeEngine } from "./evaluator-engine.ts";
import { AVAILABLE_EVALUATORS, isLlmJudgeEvaluator, isRetiredEvaluatorType } from "./evaluators.ts";
import {
  contextPrecisionPrompt,
  contextRecallPrompt,
  factualCorrectnessPromptOf,
  faithfulnessPrompt,
  summarizationPrompt,
} from "./ragas-list-prompts.ts";

export const RAGAS_FAITHFULNESS = "ragas/faithfulness";
export const RAGAS_FACTUAL_CORRECTNESS = "ragas/factual_correctness";
export const RAGAS_RESPONSE_CONTEXT_RECALL = "ragas/response_context_recall";
export const RAGAS_RESPONSE_CONTEXT_PRECISION = "ragas/response_context_precision";
export const RAGAS_RESPONSE_RELEVANCY = "ragas/response_relevancy";
export const RAGAS_SUMMARIZATION_SCORE = "ragas/summarization_score";
export const RAGAS_RUBRICS_BASED_SCORING = "ragas/rubrics_based_scoring";
export const RAGAS_SQL_QUERY_EQUIVALENCE = "ragas/sql_query_equivalence";

/** How a judge that answers with a list of verdicts gets one score from it. */
export const LIST_SCORE_FORMULAS = [
  "share",
  "average_precision",
  "precision",
  "recall",
  "f1",
  "coverage_and_brevity",
] as const;
export type ListScoreFormula = (typeof LIST_SCORE_FORMULAS)[number];

/** The judge settings no settings schema declares, so a schema parse drops them. */
const JUDGE_OPTIONS = [
  "over_max_tokens",
  "named_fields_only",
  "skip_when_missing",
  "score_from_list",
  "skip_dont_know",
] as const;

/** The judge options these settings carry, to put back after a schema parse. */
export function pickJudgeOptions(settings: RagasSettings): Record<string, unknown> {
  return Object.fromEntries(
    JUDGE_OPTIONS.flatMap((key) => (settings[key] === undefined ? [] : [[key, settings[key]]])),
  );
}

/** A judge as an evaluator stores it; no model means the project's own default one. */
export type RagasJudge = Readonly<{
  evaluatorType: "langevals/llm_boolean" | "langevals/llm_score";
  engine: EvaluatorJudgeEngine;
  settings: Readonly<{
    model?: string;
    prompt: string;
    min?: number;
    max?: number;
    max_tokens: number;
    /** Content over `max_tokens` is skipped, as RAGAS does, not cut to fit. */
    over_max_tokens: "skip";
    /** The model reads the fields the prompt names, and no other the run carries. */
    named_fields_only: true;
    /** The fields a run is skipped without; in a list of names, one with a value is enough. */
    skip_when_missing?: (string | string[])[];
    score_from_list?: ListScoreFormula;
    /** Skip an output that says it does not know, when almost nothing in it passes. */
    skip_dont_know?: true;
  }>;
}>;

type RagasSettings = Readonly<Record<string, unknown>>;

const RUBRIC_SETTINGS = AVAILABLE_EVALUATORS[RAGAS_RUBRICS_BASED_SCORING]?.settings;
const DEFAULT_RUBRICS = RUBRIC_SETTINGS?.rubrics?.default;
const DEFAULT_MAX_TOKENS = z.number().parse(RUBRIC_SETTINGS?.max_tokens?.default);

function rubricDescriptionsOf(rubrics: unknown): string[] {
  if (!Array.isArray(rubrics)) return [];
  return rubrics.flatMap((rubric: unknown) => {
    const { description } = (rubric ?? {}) as { description?: unknown };
    return typeof description === "string" ? [description] : [];
  });
}

/** What every ported judge keeps of its saved settings: the model picked and the token limit. */
function keptSettingsOf({ model, max_tokens: maxTokens }: RagasSettings) {
  return {
    ...(typeof model === "string" && model ? { model } : {}),
    max_tokens: typeof maxTokens === "number" ? maxTokens : DEFAULT_MAX_TOKENS,
    over_max_tokens: "skip" as const,
    named_fields_only: true as const,
  };
}

function rubricPromptOf(descriptions: readonly string[]): string {
  const levels = descriptions.map((description, index) => `${index + 1}: ${description}`);
  return [
    "Score the reply to the user's message, based only on the rubric below.",
    "# User's message\n{{input}}",
    "# Reply\n{{output}}",
    `{% if expected_output %}# Reference answer\n{{expected_output}}\n\n{% endif %}# Rubric\n${levels.join("\n")}`,
    "Answer with the number of the one level that describes the reply best, as a whole number.",
  ].join("\n\n");
}

function rubricJudgeOf({ settings }: JudgeInput): RagasJudge {
  const saved = rubricDescriptionsOf(settings.rubrics);
  const descriptions = saved.length > 0 ? saved : rubricDescriptionsOf(DEFAULT_RUBRICS);
  return {
    evaluatorType: "langevals/llm_score",
    engine: { kind: "llm_judge", resultType: "score" },
    settings: {
      ...keptSettingsOf(settings),
      prompt: rubricPromptOf(descriptions),
      min: 1,
      max: descriptions.length,
    },
  };
}

const SQL_EQUIVALENCE_PROMPT = `Compare two SQL queries on the database schema below. First explain what each query returns, then decide whether they have a significant logical difference.

# Database schema
{{expected_contexts}}

# Reference query
{{expected_output}}

# Generated query
{{output}}

Answer true if the generated query is equivalent to the reference query on this schema.
Answer false if the two have a significant logical difference.`;

function sqlJudgeOf({ settings }: JudgeInput): RagasJudge {
  return {
    evaluatorType: "langevals/llm_boolean",
    engine: { kind: "llm_judge", resultType: "pass_fail", failOn: ["false"] },
    settings: {
      ...keptSettingsOf(settings),
      prompt: SQL_EQUIVALENCE_PROMPT,
      skip_when_missing: ["expected_contexts"],
    },
  };
}

function listJudgeOf({
  settings,
  prompt,
  formula,
  skips = {},
}: {
  settings: RagasSettings;
  prompt: string;
  formula: ListScoreFormula;
  skips?: Pick<RagasJudge["settings"], "skip_when_missing" | "skip_dont_know">;
}): RagasJudge {
  return {
    evaluatorType: "langevals/llm_score",
    engine: { kind: "llm_judge", resultType: "score" },
    settings: { ...keptSettingsOf(settings), prompt, score_from_list: formula, ...skips },
  };
}

function faithfulnessJudgeOf({ settings }: JudgeInput): RagasJudge {
  return listJudgeOf({
    settings,
    prompt: faithfulnessPrompt(),
    formula: "share",
    skips: settings.autodetect_dont_know === false ? {} : { skip_dont_know: true },
  });
}

function factualCorrectnessJudgeOf({ settings }: JudgeInput): RagasJudge {
  const mode = settings.mode === "precision" || settings.mode === "recall" ? settings.mode : "f1";
  const prompt = factualCorrectnessPromptOf({
    mode,
    atomicity: settings.atomicity === "high" ? "high" : "low",
    coverage: settings.coverage === "high" ? "high" : "low",
  });
  return listJudgeOf({ settings, prompt, formula: mode });
}

function contextPrecisionJudgeOf({ settings }: JudgeInput): RagasJudge {
  return listJudgeOf({
    settings,
    prompt: contextPrecisionPrompt(),
    formula: "average_precision",
    skips: { skip_when_missing: [["expected_output", "output"]] },
  });
}

const RELEVANCY_PROMPT = `Score how well the answer addresses the question, from 0 to 1.

# Question
{{input}}

# Answer
{{output}}

1: the answer is about what was asked, covers all of it and adds nothing beside it.
0.5: the answer covers only part of the question, or mixes the answer with other matters.
0: the answer is about something else, or avoids the question, as "I don't know" does.
Judge only whether it addresses the question. Whether it is true does not count.`;

/** RAGAS compared made-up questions by their embeddings; the judge is asked what that stood for. */
function relevancyJudgeOf({ settings }: JudgeInput): RagasJudge {
  return {
    evaluatorType: "langevals/llm_score",
    engine: { kind: "llm_judge", resultType: "score" },
    settings: { ...keptSettingsOf(settings), prompt: RELEVANCY_PROMPT, min: 0, max: 1 },
  };
}

type JudgeInput = Readonly<{ settings: RagasSettings }>;

const JUDGES: Readonly<Record<string, (input: JudgeInput) => RagasJudge>> = {
  [RAGAS_FAITHFULNESS]: faithfulnessJudgeOf,
  [RAGAS_FACTUAL_CORRECTNESS]: factualCorrectnessJudgeOf,
  [RAGAS_RESPONSE_CONTEXT_RECALL]: ({ settings }) =>
    listJudgeOf({ settings, prompt: contextRecallPrompt(), formula: "share" }),
  [RAGAS_RESPONSE_CONTEXT_PRECISION]: contextPrecisionJudgeOf,
  [RAGAS_RESPONSE_RELEVANCY]: relevancyJudgeOf,
  [RAGAS_SUMMARIZATION_SCORE]: ({ settings }) =>
    listJudgeOf({ settings, prompt: summarizationPrompt(), formula: "coverage_and_brevity" }),
  [RAGAS_RUBRICS_BASED_SCORING]: rubricJudgeOf,
  [RAGAS_SQL_QUERY_EQUIVALENCE]: sqlJudgeOf,
};

/** The judge a RAGAS evaluator means: one, or none for a type that is not ported. */
export function ragasJudgesOf({
  evaluatorType,
  settings,
}: {
  evaluatorType: string;
  settings: RagasSettings | null | undefined;
}): RagasJudge[] {
  const judgeOf = Object.hasOwn(JUDGES, evaluatorType) ? JUDGES[evaluatorType] : undefined;
  return judgeOf ? [judgeOf({ settings: settings ?? {} })] : [];
}

/** Whether a judge model answers this type: an LLM judge, a retired check or a RAGAS evaluator. */
export function asksJudgeModel(evaluatorType: string): boolean {
  if (isLlmJudgeEvaluator(evaluatorType) || isRetiredEvaluatorType(evaluatorType)) return true;
  return ragasJudgesOf({ evaluatorType, settings: {} }).length > 0;
}
