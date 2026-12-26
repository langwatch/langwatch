/**
 * The LangWatch judge each ported RAGAS evaluator means: the same question and the same result,
 * with the prompt in its settings where a person can read and edit it.
 * @see modules/evaluator/specs/ragas-judges.feature
 */
import type { EvaluatorJudgeEngine } from "./evaluator-engine.ts";
import { AVAILABLE_EVALUATORS } from "./evaluators.ts";

export const RAGAS_RUBRICS_BASED_SCORING = "ragas/rubrics_based_scoring";
export const RAGAS_SQL_QUERY_EQUIVALENCE = "ragas/sql_query_equivalence";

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
    skip_when_missing?: string[];
  }>;
}>;

type RagasSettings = Readonly<Record<string, unknown>>;

const RUBRIC_DEFAULTS = AVAILABLE_EVALUATORS[RAGAS_RUBRICS_BASED_SCORING].settings;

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
    max_tokens: typeof maxTokens === "number" ? maxTokens : RUBRIC_DEFAULTS.max_tokens.default,
    over_max_tokens: "skip" as const,
  };
}

function rubricPromptOf({
  descriptions,
  readsExpectedOutput,
}: {
  descriptions: readonly string[];
  readsExpectedOutput: boolean;
}): string {
  const levels = descriptions.map((description, index) => `${index + 1}: ${description}`);
  return [
    "Score the reply to the user's message, based only on the rubric below.",
    "# User's message\n{{input}}",
    "# Reply\n{{output}}",
    ...(readsExpectedOutput ? ["# Reference answer\n{{expected_output}}"] : []),
    `# Rubric\n${levels.join("\n")}`,
    "Answer with the number of the one level that describes the reply best, as a whole number.",
  ].join("\n\n");
}

function rubricJudgeOf({
  settings,
  readsExpectedOutput,
}: {
  settings: RagasSettings;
  readsExpectedOutput: boolean;
}): RagasJudge {
  const saved = rubricDescriptionsOf(settings.rubrics);
  const descriptions =
    saved.length > 0 ? saved : rubricDescriptionsOf(RUBRIC_DEFAULTS.rubrics.default);
  return {
    evaluatorType: "langevals/llm_score",
    engine: { kind: "llm_judge", resultType: "score" },
    settings: {
      ...keptSettingsOf(settings),
      prompt: rubricPromptOf({ descriptions, readsExpectedOutput }),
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

function sqlJudgeOf({ settings }: { settings: RagasSettings }): RagasJudge {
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

/** The judge a RAGAS evaluator means: one, or none for a type that is not ported. */
export function ragasJudgesOf({
  evaluatorType,
  settings,
  readsExpectedOutput,
}: {
  evaluatorType: string;
  settings: RagasSettings | null | undefined;
  /** Whether the run has an expected output, which a rubric reads only when there is one. */
  readsExpectedOutput: boolean;
}): RagasJudge[] {
  const saved = settings ?? {};
  if (evaluatorType === RAGAS_RUBRICS_BASED_SCORING) {
    return [rubricJudgeOf({ settings: saved, readsExpectedOutput })];
  }
  if (evaluatorType === RAGAS_SQL_QUERY_EQUIVALENCE) return [sqlJudgeOf({ settings: saved })];
  return [];
}
