import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import {
  type EvaluatorApi,
  PII_DETECTION_EVALUATOR,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";

import {
  PII_EVALUATION_EMPTY_RESULT,
  piiEvaluationErrorOf,
  piiEvaluationResultOf,
  piiEvaluationSettingsOf,
  piiEvaluationTextOf,
} from "../../../rules/pii-evaluation-on-model.rules.ts";
import type { EvaluationExecutionMetricsService } from "./evaluation-execution-metrics.service.ts";

type EvaluationPiiModelDeps = {
  privacy: Pick<DataPrivacyApi, "evaluatePiiOnModel">;
  evaluators: Pick<EvaluatorApi, "augmentResult">;
  telemetry?: Pick<EvaluationExecutionMetricsService, "record"> | undefined;
};

/**
 * The PII evaluator, always on the PII model (ADR-213): a failure is an error result, a free
 * organization's refusal is thrown as the plan error, and no other detector is called.
 */
export class EvaluationPiiModelService {
  static create(deps: EvaluationPiiModelDeps): EvaluationPiiModelService {
    return new EvaluationPiiModelService(deps);
  }

  private constructor(private readonly deps: EvaluationPiiModelDeps) {}

  /** The check's result, augmented as every built-in evaluator's is. */
  async run({
    projectId,
    data,
    settings,
    idempotencyKey,
    signal,
    droppedCategories,
  }: {
    projectId: string;
    data: Record<string, unknown>;
    settings: Record<string, unknown> | undefined;
    idempotencyKey: string | undefined;
    signal: AbortSignal | undefined;
    droppedCategories: readonly string[];
  }): Promise<SingleEvaluationResult> {
    const result = await this.#check({ projectId, data, settings, idempotencyKey, signal });
    return this.deps.evaluators.augmentResult({
      evaluatorType: PII_DETECTION_EVALUATOR,
      mappedData: data,
      settings,
      droppedCategories: [...droppedCategories],
      result,
    });
  }

  async #check({
    projectId,
    data,
    settings,
    idempotencyKey,
    signal,
  }: {
    projectId: string;
    data: Record<string, unknown>;
    settings: Record<string, unknown> | undefined;
    idempotencyKey: string | undefined;
    signal: AbortSignal | undefined;
  }): Promise<SingleEvaluationResult> {
    const text = piiEvaluationTextOf(data);
    if (!text) return PII_EVALUATION_EMPTY_RESULT;
    const { entities, minThreshold } = piiEvaluationSettingsOf(settings);
    const startedAt = performance.now();
    const answer = await this.deps.privacy.evaluatePiiOnModel({
      projectId,
      text,
      entities,
      minThreshold,
      requestKey: idempotencyKey,
      signal,
    });
    const result =
      answer.kind === "answered"
        ? piiEvaluationResultOf({ answer, minThreshold })
        : piiEvaluationErrorOf(answer.reason);
    this.deps.telemetry?.record({
      evaluatorType: PII_DETECTION_EVALUATOR,
      status: result.status,
      durationMs: performance.now() - startedAt,
    });
    return result;
  }
}
