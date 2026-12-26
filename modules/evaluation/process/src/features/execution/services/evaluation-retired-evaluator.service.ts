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
  defaultJudgeDecisionModelOf,
  type ModelProviderApi,
} from "@langwatch/model-provider-contract";

import { failOnApplied } from "../../../rules/evaluation-llm-judge.rules.ts";

type EvaluationRetiredEvaluatorDeps = Readonly<{
  decisionModels: Pick<ModelProviderApi, "resolveDecisionModel" | "listDecisionModelsForProject">;
  /**
   * The hosted product, where LangWatch Instant answers when the project has no model of its own
   * for Instant Evals.
   */
  isSaas: boolean;
}>;

const NO_LANGUAGE_TO_COMPARE_WITH =
  "Skipped: there is no input to compare the output with, and no expected language is set.";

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
  }): Promise<RetiredEvaluatorJudge[]> {
    const read = readRetiredEvaluator({ evaluatorType, settings });
    if (read.kind === "current") return [];
    const { isSaas, decisionModels } = this.deps;
    const column = await decisionModels.resolveDecisionModel({ projectId });
    const available = isSaas
      ? []
      : await decisionModels.listDecisionModelsForProject({ projectId });
    return [read.judgeOn(defaultJudgeDecisionModelOf({ isSaas, column, available }))];
  }

  /**
   * What the judge reads of a call: the fields its question names. With no input there is no
   * language to compare with, so a question that names none of its own has no answer.
   */
  readingOf({
    judge,
    data,
  }: {
    judge: RetiredEvaluatorJudge;
    data: Record<string, unknown>;
  }):
    | { kind: "asked"; data: Record<string, unknown> }
    | { kind: "skipped"; result: SingleEvaluationResult } {
    const named = new Set(promptVariablesOf(judge.settings.prompt));
    const read = Object.fromEntries(Object.entries(data).filter(([field]) => named.has(field)));
    if (judge.settings.prompt === RIGHT_LANGUAGE_PROMPT && isBlank(read.input)) {
      return {
        kind: "skipped",
        result: { status: "skipped", details: NO_LANGUAGE_TO_COMPARE_WITH },
      };
    }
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
