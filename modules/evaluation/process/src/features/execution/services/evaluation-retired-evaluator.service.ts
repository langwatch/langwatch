/**
 * A run that names a retired evaluator (ADR-286), as the judge its id and settings mean: the same
 * judge the upgrade writes for a saved one, and the same path from there on.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import {
  promptVariablesOf,
  readRetiredEvaluator,
  type RetiredEvaluatorJudge,
  RIGHT_LANGUAGE_PROMPT,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import {
  defaultJudgeModelOf,
  isDecisionModelId,
  type ModelProviderApi,
} from "@langwatch/model-provider-contract";

import { failOnApplied } from "../../../rules/evaluation-llm-judge.rules.ts";
import type { EvaluationModelCascadeService } from "./evaluation-model-cascade.service.ts";

/** The feature whose model is the project's normal evaluator model. */
const PROJECT_JUDGE_FEATURE_KEY = "evaluator.create_default";

type EvaluationRetiredEvaluatorDeps = Readonly<{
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
  async judgesOf({
    projectId,
    evaluatorType,
    settings,
  }: {
    projectId: string;
    evaluatorType: string;
    settings: Record<string, unknown> | null | undefined;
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
    const kind = isDecisionModelId(model) ? "decision" : "llm_judge";
    return [{ ...read.judgeOn({ model, kind }), hasModel: true }];
  }

  /**
   * What the judge reads of a call: the fields its question names. With no input there is no
   * language to compare with, so a question that names none of its own has no answer. With no
   * model to ask, the result says what to set up.
   */
  readingOf({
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
    if (!judge.hasModel) return { kind: "unasked", result: NO_MODEL_TO_ASK };
    return { kind: "asked", data: read };
  }

  /** The judge's result with its failing answers applied, saying what ran. */
  resultOf({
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
