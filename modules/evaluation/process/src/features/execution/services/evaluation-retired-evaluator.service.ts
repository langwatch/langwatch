/**
 * A run that names a retired evaluator (ADR-286), as the judge its id and settings mean: the same
 * judge the upgrade writes for a saved one, and the same path from there on.
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import {
  readRetiredEvaluator,
  type RetiredEvaluatorJudge,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import {
  defaultJudgeDecisionModelOf,
  type ModelProviderApi,
} from "@langwatch/model-provider-contract";

import { failOnApplied } from "../../../rules/evaluation-llm-judge.rules.ts";

type EvaluationRetiredEvaluatorDeps = Readonly<{
  decisionModels: Pick<ModelProviderApi, "listDecisionModelsForProject">;
  /** The hosted product, where LangWatch Instant always answers. */
  isSaas: boolean;
}>;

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
    settings: Record<string, unknown> | undefined;
  }): Promise<RetiredEvaluatorJudge[]> {
    const read = readRetiredEvaluator({ evaluatorType, settings });
    if (read.kind === "current") return [];
    const { isSaas, decisionModels } = this.deps;
    const available = isSaas
      ? []
      : await decisionModels.listDecisionModelsForProject({ projectId });
    return [read.judgeOn(defaultJudgeDecisionModelOf({ isSaas, available }))];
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
