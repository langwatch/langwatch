import { EvaluatorNotFoundError } from "@langwatch/evaluation-contract";
import {
  type EvaluatorApi,
  type EvaluatorDefinition,
  findEvaluatorDefinitions,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { OnlineEvaluationSpendReference } from "@langwatch/gateway-contract";

import {
  langevalsAzureEnvOf,
  langevalsSettingsOf,
} from "../../../rules/evaluation-langevals-azure.rules.ts";
import type { EvaluatorModelEnvService } from "../../evaluators/services/evaluator-model-env.service.ts";
import type { LangevalsEvaluatorService } from "../../evaluators/services/langevals-evaluator.service.ts";
import type { RunEvaluationParams } from "./evaluation-execution.service.ts";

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

  /** A run on Azure sent with its own type and settings, a retired type's too (ADR-292). */
  runAsSaved(params: RunEvaluationParams): Promise<SingleEvaluationResult> {
    const { projectId, evaluatorType, data, settings, idempotencyKey, signal } = params;
    const [evaluator] = findEvaluatorDefinitions(evaluatorType);
    if (!evaluator) throw new EvaluatorNotFoundError(evaluatorType);
    return this.run({
      projectId,
      evaluatorType,
      evaluator,
      data: data.data,
      settings,
      idempotencyKey,
      signal,
      droppedCategories: params.droppedCategories ?? params.trace?.privacy?.droppedCategories ?? [],
      onlineEvaluation: params.onlineEvaluation,
      isOnAzure: true,
    });
  }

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
    isOnAzure = false,
  }: {
    projectId: string;
    evaluatorType: string;
    evaluator: EvaluatorDefinition;
    data: Record<string, unknown>;
    settings: Record<string, unknown> | undefined;
    idempotencyKey: string | undefined;
    signal: AbortSignal | undefined;
    droppedCategories: string[];
    /** The online evaluation the run's spend rows name (ADR-275). */
    onlineEvaluation: OnlineEvaluationSpendReference | undefined;
    /** A check langevals answers because its model is on Azure (ADR-292). */
    isOnAzure?: boolean;
  }): Promise<SingleEvaluationResult> {
    const { env, headers } = await this.deps.modelEnvResolver.resolveForEvaluator({
      evaluatorType,
      evaluator,
      projectId,
      settings,
    });
    const result = await this.deps.langevalsClient.evaluate({
      evaluatorType,
      data,
      settings: langevalsSettingsOf({ evaluatorType, settings }),
      env: isOnAzure ? langevalsAzureEnvOf(env) : env,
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
