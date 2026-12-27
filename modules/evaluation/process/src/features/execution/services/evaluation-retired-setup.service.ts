/**
 * A retired evaluator that sent its texts to Azure Content Safety or OpenAI's moderation API judged
 * nothing where that service was not set up, so its judge does not start to there (ADR-288).
 * @see modules/evaluator/specs/retired-evaluators.feature
 */
import { AZURE_SAFETY_NOT_CONFIGURED_MESSAGE } from "@langwatch/evaluation-contract";
import {
  type EvaluatorTypes,
  readRetiredEvaluator,
  retiredEvaluatorDefinitions,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";

import { OPENAI_MODERATION_NOT_SET_UP } from "../../../rules/evaluation-guardrail.rules.ts";
import type { EvaluatorModelEnvService } from "../../evaluators/services/evaluator-model-env.service.ts";

type EvaluationRetiredSetupDeps = Readonly<{
  modelEnvResolver: Pick<EvaluatorModelEnvService, "resolveForEvaluator">;
  /** The hosted product, whose moderation checks never had a key. */
  isSaas: boolean;
}>;

export class EvaluationRetiredSetupService {
  static create(deps: EvaluationRetiredSetupDeps): EvaluationRetiredSetupService {
    return new EvaluationRetiredSetupService(deps);
  }

  private constructor(private readonly deps: EvaluationRetiredSetupDeps) {}

  /** The skipped result of a run whose service was never set up; none for any other run. */
  async findSkips({
    projectId,
    evaluatorType,
  }: {
    projectId: string;
    evaluatorType: string;
  }): Promise<SingleEvaluationResult[]> {
    const read = readRetiredEvaluator({ evaluatorType, settings: undefined });
    if (read.kind === "current" || !read.neededService) return [];
    const [evaluator] = retiredEvaluatorDefinitions(evaluatorType);
    if (!evaluator || (await this.#isSetUp({ projectId, evaluatorType, evaluator }))) return [];
    const details =
      read.neededService === "azure_safety"
        ? AZURE_SAFETY_NOT_CONFIGURED_MESSAGE
        : OPENAI_MODERATION_NOT_SET_UP;
    return [{ status: "skipped", details }];
  }

  /** Whether every variable the evaluator sent its service is set. */
  async #isSetUp({
    projectId,
    evaluatorType,
    evaluator,
  }: {
    projectId: string;
    evaluatorType: string;
    evaluator: ReturnType<typeof retiredEvaluatorDefinitions>[number];
  }): Promise<boolean> {
    if (this.deps.isSaas && evaluatorType === "openai/moderation") return false;
    const { env } = await this.deps.modelEnvResolver.resolveForEvaluator({
      projectId,
      evaluatorType: evaluatorType as EvaluatorTypes,
      evaluator,
    });
    return evaluator.envVars.every((name) => Boolean(env[name]));
  }
}
