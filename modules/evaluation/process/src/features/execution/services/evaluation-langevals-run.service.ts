import {
  type AVAILABLE_EVALUATORS,
  type EvaluatorApi,
  type EvaluatorTypes,
  isLlmJudgeEvaluator,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { OnlineEvaluationSpendReference } from "@langwatch/gateway-contract";

import { settledCallOf } from "../../../rules/evaluation-settled-judge.rules.ts";
import type { EvaluatorModelEnvService } from "../../evaluators/services/evaluator-model-env.service.ts";
import type { LangevalsEvaluatorService } from "../../evaluators/services/langevals-evaluator.service.ts";

type EvaluationLangevalsRunDeps = {
  modelEnvResolver: Pick<EvaluatorModelEnvService, "resolveForEvaluator">;
  langevalsClient: Pick<LangevalsEvaluatorService, "evaluate">;
  evaluators: Pick<EvaluatorApi, "augmentResult">;
};

/** A built-in evaluator run on the langevals service, with the project's own provider keys. */
export class EvaluationLangevalsRunService {
  static create(deps: EvaluationLangevalsRunDeps): EvaluationLangevalsRunService {
    return new EvaluationLangevalsRunService(deps);
  }

  private constructor(private readonly deps: EvaluationLangevalsRunDeps) {}

  /** The evaluator's result, augmented as every built-in evaluator's is. */
  async run({
    projectId,
    evaluatorType,
    evaluator,
    data,
    settings,
    idempotencyKey,
    signal,
    droppedCategories,
    onlineEvaluation,
  }: {
    projectId: string;
    evaluatorType: EvaluatorTypes;
    evaluator: (typeof AVAILABLE_EVALUATORS)[EvaluatorTypes];
    data: Record<string, unknown>;
    settings: Record<string, unknown> | undefined;
    idempotencyKey: string | undefined;
    signal: AbortSignal | undefined;
    droppedCategories: string[];
    /** The online evaluation the run's spend rows name (ADR-275). */
    onlineEvaluation: OnlineEvaluationSpendReference | undefined;
  }): Promise<SingleEvaluationResult> {
    const { env, headers } = await this.deps.modelEnvResolver.resolveForEvaluator({
      evaluatorType,
      evaluator,
      projectId,
      settings,
    });
    // langevals knows no judge messages: it reads the saved prompt, the messages joined.
    const { messages: _judgeMessages, ...langevalsSettings } = settings ?? {};
    const sent = { settings: langevalsSettings, data };
    const result = await this.deps.langevalsClient.evaluate({
      evaluatorType,
      ...(isLlmJudgeEvaluator(evaluatorType) ? settledCallOf(sent) : sent),
      env,
      headers,
      idempotencyKey,
      projectId,
      onlineEvaluation,
      signal,
    });
    return this.deps.evaluators.augmentResult({
      evaluatorType,
      mappedData: data,
      settings,
      droppedCategories,
      result,
    });
  }
}
