import type { DataPrivacyApi } from "@langwatch/data-privacy-contract";
import {
  type EvaluatorApi,
  PII_DETECTION_EVALUATOR,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { OnlineEvaluationSpendReference } from "@langwatch/gateway-contract";

import {
  PII_EVALUATION_EMPTY_RESULT,
  piiEvaluationResultOfAnswer,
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
 * The PII evaluator, always on the PII model (ADR-213): a failure is an error result, a check
 * with no payer is skipped, a free organization's refusal is thrown as the plan error.
 */
export class EvaluationPiiModelService {
  static create(deps: EvaluationPiiModelDeps): EvaluationPiiModelService {
    return new EvaluationPiiModelService(deps);
  }

  private constructor(private readonly deps: EvaluationPiiModelDeps) {}

  /**
   * The check's result, augmented as every built-in evaluator's is. One with no payer stays the
   * skip it is: augmenting could turn it into a failure that blocks a guardrail's traffic.
   */
  async run({
    projectId,
    data,
    settings,
    idempotencyKey,
    signal,
    guardrail,
    droppedCategories,
    onlineEvaluation,
  }: {
    projectId: string;
    data: Record<string, unknown>;
    settings: Record<string, unknown> | undefined;
    idempotencyKey: string | undefined;
    signal: AbortSignal | undefined;
    /** The check runs as a guardrail: staff count it apart from evaluators. */
    guardrail: boolean;
    droppedCategories: readonly string[];
    /** The online evaluation the check's spend row names (ADR-275). */
    onlineEvaluation?: OnlineEvaluationSpendReference | undefined;
  }): Promise<SingleEvaluationResult> {
    const call = { projectId, data, settings, idempotencyKey, signal, guardrail, onlineEvaluation };
    const { result, refused } = await this.#check(call);
    if (refused) return result;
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
    guardrail,
    onlineEvaluation,
  }: {
    projectId: string;
    data: Record<string, unknown>;
    settings: Record<string, unknown> | undefined;
    idempotencyKey: string | undefined;
    signal: AbortSignal | undefined;
    /** The check runs as a guardrail: staff count it apart from evaluators. */
    guardrail: boolean;
    onlineEvaluation: OnlineEvaluationSpendReference | undefined;
  }): Promise<{ result: SingleEvaluationResult; refused: boolean }> {
    const text = piiEvaluationTextOf(data);
    if (!text) return { result: PII_EVALUATION_EMPTY_RESULT, refused: false };
    const { entities, minThreshold } = piiEvaluationSettingsOf(settings);
    const startedAt = performance.now();
    const answer = await this.deps.privacy.evaluatePiiOnModel({
      projectId,
      text,
      entities,
      minThreshold,
      requestKey: idempotencyKey,
      guardrail,
      signal,
      ...(onlineEvaluation ? { onlineEvaluation } : {}),
    });
    const result = piiEvaluationResultOfAnswer({ answer, minThreshold });
    this.deps.telemetry?.record({
      evaluatorType: PII_DETECTION_EVALUATOR,
      status: result.status,
      durationMs: performance.now() - startedAt,
    });
    return { result, refused: answer.kind === "not_paid" };
  }
}
