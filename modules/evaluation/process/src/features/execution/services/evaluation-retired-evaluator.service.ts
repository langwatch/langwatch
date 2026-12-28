/**
 * A run that names a retired evaluator (ADR-286) or a RAGAS check, as the judge its id and
 * settings mean: for a retired one, the same judge the upgrade writes for a saved one.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import {
  promptVariablesOf,
  type RagasJudge,
  ragasJudgesOf,
  readRetiredEvaluator,
  type RetiredEvaluatorJudge,
  RIGHT_LANGUAGE_PROMPT,
  SAME_MEANING_PROMPT,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import { defaultJudgeModelOf, type ModelProviderApi } from "@langwatch/model-provider-contract";

import { failOnApplied } from "../../../rules/evaluation-llm-judge.rules.ts";
import type { DataForEvaluation } from "./evaluation-execution.service.ts";
import type { EvaluationModelCascadeService } from "./evaluation-model-cascade.service.ts";

/** The feature whose model is the project's normal evaluator model. */
const PROJECT_JUDGE_FEATURE_KEY = "evaluator.create_default";

export type EvaluationRetiredEvaluatorDeps = Readonly<{
  decisionModels: Pick<ModelProviderApi, "resolveDecisionModel" | "listDecisionModelsForProject">;
  /** The project's normal evaluator model, asked where no decision model can answer. */
  projectModels: Pick<EvaluationModelCascadeService, "findModelToCall">;
  /**
   * The hosted product, where LangWatch Instant answers when the project has no model of its own
   * for Instant Evals.
   */
  isSaas: boolean;
}>;

/** The judge of a run; without a model it names none, and its reading is the error saying so. */
type RetiredRunJudge = RetiredEvaluatorJudge & Readonly<{ hasModel: boolean }>;

/** What replaces a run's own evaluator, settings and data when its judge is asked. */
export type RetiredEvaluatorAsk = Readonly<{
  evaluatorType: string;
  settings: Record<string, unknown>;
  data: DataForEvaluation;
  /** The question names all it reads, so the agent's own instructions are not sent beside it. */
  systemInstructions: "";
  variables: undefined;
}>;

const NO_EXPECTED_OUTPUT = "Skipped: there is no expected output to compare the output with.";
const NO_LANGUAGE_TO_COMPARE_WITH =
  "Skipped: there is no input to compare the output with, and no expected language is set.";
const NO_MODEL_TO_ASK: SingleEvaluationResult = {
  status: "error",
  error_type: "model_not_configured",
  details:
    "This check asks a model, and the project has none it can use. Add a model provider and set a default model in Settings > Model Providers.",
  traceback: [],
};

function isBlank(value: unknown): boolean {
  return value === undefined || value === null || (typeof value === "string" && !value.trim());
}

export class EvaluationRetiredEvaluatorService {
  static create(deps: EvaluationRetiredEvaluatorDeps): EvaluationRetiredEvaluatorService {
    return new EvaluationRetiredEvaluatorService(deps);
  }

  private constructor(private readonly deps: EvaluationRetiredEvaluatorDeps) {}

  /** The judge a run is answered by; none for an evaluator that still answers itself. */
  async judgesOf(input: {
    projectId: string;
    evaluatorType: string;
    settings: Record<string, unknown> | null | undefined;
  }): Promise<(RetiredRunJudge | RagasJudge)[]> {
    const asked = ragasJudgesOf(input);
    return asked.length > 0 ? asked : this.retiredJudgesOf(input);
  }

  /** The judge a retired evaluator's id means, on the model that can answer for the project. */
  async retiredJudgesOf({
    projectId,
    evaluatorType,
    settings,
  }: {
    projectId: string;
    evaluatorType: string;
    settings?: Record<string, unknown> | null | undefined;
  }): Promise<RetiredRunJudge[]> {
    const read = readRetiredEvaluator({ evaluatorType, settings });
    if (read.kind === "current") return [];
    const { isSaas, decisionModels, projectModels } = this.deps;
    const column = await decisionModels.resolveDecisionModel({ projectId });
    const available = isSaas
      ? []
      : await decisionModels.listDecisionModelsForProject({ projectId });
    const chosen = defaultJudgeModelOf({ isSaas, column, available });
    if (chosen.kind === "decision") return [{ ...read.judgeOn(chosen), hasModel: true }];
    const model = await projectModels.findModelToCall({
      projectId,
      featureKey: PROJECT_JUDGE_FEATURE_KEY,
    });
    if (!model) return [{ ...read.judgeOn({ model: "", kind: "llm_judge" }), hasModel: false }];
    return [{ ...read.judgeOn({ model, kind: "llm_judge" }), hasModel: true }];
  }

  /** The run answered by its judge, or why nothing was asked. */
  async answer({
    judge,
    data,
    ask,
  }: {
    judge: RetiredRunJudge;
    data: DataForEvaluation;
    ask: (asked: RetiredEvaluatorAsk) => Promise<SingleEvaluationResult>;
  }): Promise<SingleEvaluationResult> {
    const reading = this.readingOf({ judge, data: data.data });
    if (reading.kind === "unasked") return reading.result;
    const { evaluatorType, settings } = judge;
    const read = { ...data, data: reading.data };
    const context = { systemInstructions: "", variables: undefined } as const;
    const result = await ask({ evaluatorType, settings, data: read, ...context });
    return this.resultOf({ judge, result });
  }

  /**
   * What the judge reads of a call: the fields its question names. Without an input or an expected
   * output to compare the output with, nothing is asked. With no model, the result says so.
   */
  private readingOf({
    judge,
    data,
  }: {
    judge: RetiredRunJudge;
    data: Record<string, unknown>;
  }):
    | { kind: "asked"; data: Record<string, unknown> }
    | { kind: "unasked"; result: SingleEvaluationResult } {
    const named = new Set(promptVariablesOf(judge.settings.prompt));
    const read = Object.fromEntries(Object.entries(data).filter(([field]) => named.has(field)));
    if (judge.settings.prompt === RIGHT_LANGUAGE_PROMPT && isBlank(read.input)) {
      return {
        kind: "unasked",
        result: { status: "skipped", details: NO_LANGUAGE_TO_COMPARE_WITH },
      };
    }
    if (judge.settings.prompt === SAME_MEANING_PROMPT && isBlank(read.expected_output)) {
      return { kind: "unasked", result: { status: "skipped", details: NO_EXPECTED_OUTPUT } };
    }
    if (!judge.hasModel) return { kind: "unasked", result: NO_MODEL_TO_ASK };
    return { kind: "asked", data: read };
  }

  /** The judge's result with its failing answers applied, saying what ran. */
  private resultOf({
    judge,
    result,
  }: {
    judge: RetiredEvaluatorJudge;
    result: SingleEvaluationResult;
  }): SingleEvaluationResult {
    const applied = failOnApplied({ engine: judge.engine, result });
    if (applied.status !== "processed") return applied;
    const ran = `Ran as ${judge.evaluatorType} on ${judge.settings.model}.`;
    return { ...applied, details: applied.details ? `${ran} ${applied.details}` : ran };
  }
}
