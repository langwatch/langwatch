import {
  type DataPrivacyApi,
  isBeforePiiChecksPayer,
  type PiiEvaluationOnModel,
  PiiModelPlanRequiredError,
} from "@langwatch/data-privacy-contract";
import {
  type EvaluatorApi,
  PII_DETECTION_EVALUATOR,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { OnlineEvaluationSpendReference } from "@langwatch/gateway-contract";
import { createLogger } from "@langwatch/observability";

import {
  PII_EVALUATION_EMPTY_RESULT,
  piiEvaluationResultOfAnswer,
  piiEvaluationResultOfLocalAnswer,
  piiEvaluationSettingsOf,
  piiEvaluationTextOf,
  piiNotPaidResultOf,
  piiSimpleCheckScopeOf,
  type WayToPiiModel,
  wayToPiiModelOf,
} from "../../../rules/pii-evaluation-on-model.rules.ts";
import type { EvaluationExecutionMetricsService } from "./evaluation-execution-metrics.service.ts";
import type { EvaluationMonitorReference } from "./evaluation-monitor-judgments.service.ts";

const logger = createLogger("langwatch:evaluation:pii-model");

export type EvaluationPiiModelDeps = {
  privacy: Pick<
    DataPrivacyApi,
    "evaluatePiiOnModel" | "evaluatePiiLocally" | "ranPiiChecksBeforePayer"
  >;
  evaluators: Pick<EvaluatorApi, "augmentResult" | "detectedPiiBeforePayer">;
  telemetry?: Pick<EvaluationExecutionMetricsService, "record"> | undefined;
};

/** What a check is dated by: its online evaluation, else its evaluator, else its organization. */
type DatedCheck = {
  projectId: string;
  evaluatorId: string | null | undefined;
  piiDatedAt: number | undefined;
};

/**
 * The PII evaluator on the PII model (ADR-213): a failure is an error result. The simple check
 * answers where the server has no model, and without a payer for a check older than the price.
 * A newer one is skipped, or its refusal by plan thrown, which a direct call reads.
 */
export class EvaluationPiiModelService {
  static create(deps: EvaluationPiiModelDeps): EvaluationPiiModelService {
    return new EvaluationPiiModelService(deps);
  }

  private constructor(private readonly deps: EvaluationPiiModelDeps) {}

  /** The check's result, augmented as every built-in evaluator's is unless it was skipped. */
  async run({
    projectId,
    data,
    settings,
    idempotencyKey,
    signal,
    guardrail,
    evaluatorId,
    piiDatedAt,
    droppedCategories,
    onlineEvaluation,
  }: {
    projectId: string;
    data: Record<string, unknown>;
    settings: Record<string, unknown> | undefined;
    idempotencyKey: string | undefined;
    signal: AbortSignal | undefined;
    /** The check runs as a guardrail: one that cannot run at all never blocks the text. */
    guardrail: boolean;
    /** What tells whether the check is older than its price; without both, its organization. */
    evaluatorId?: string | null | undefined;
    piiDatedAt?: EvaluationMonitorReference["piiDatedAt"];
    droppedCategories: readonly string[];
    /** The online evaluation the check's spend row names (ADR-275). */
    onlineEvaluation?: OnlineEvaluationSpendReference | undefined;
  }): Promise<SingleEvaluationResult> {
    const call = { projectId, data, settings, idempotencyKey, signal, guardrail, onlineEvaluation };
    const dated = { evaluatorId, piiDatedAt };
    const result = await this.#check({ ...call, ...dated }).catch((error: unknown) => {
      if (guardrail && error instanceof PiiModelPlanRequiredError) return piiNotPaidResultOf(error);
      throw error;
    });
    // Augmenting could turn the skip into a failure, which blocks a guardrail's traffic.
    if (result.status === "skipped") return result;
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
    evaluatorId,
    piiDatedAt,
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
  } & Omit<DatedCheck, "projectId">): Promise<SingleEvaluationResult> {
    const text = piiEvaluationTextOf(data);
    if (!text) return PII_EVALUATION_EMPTY_RESULT;
    const { entities, minThreshold } = piiEvaluationSettingsOf(settings);
    const startedAt = performance.now();
    const asked = await this.deps.privacy
      .evaluatePiiOnModel({
        projectId,
        text,
        entities,
        minThreshold,
        requestKey: idempotencyKey,
        guardrail,
        signal,
        ...(onlineEvaluation ? { onlineEvaluation } : {}),
      })
      .catch((error: unknown) => {
        if (error instanceof PiiModelPlanRequiredError) return error;
        throw error;
      });
    const simple = piiSimpleCheckScopeOf(asked);
    const result =
      simple === "any_check" ||
      (simple === "existing_check" &&
        (await this.#isExisting({ projectId, evaluatorId, piiDatedAt })))
        ? await this.#checkSimply({
            projectId,
            text,
            entities,
            guardrail,
            way: wayToPiiModelOf(asked),
          })
        : modelResultOf({ asked, minThreshold });
    this.deps.telemetry?.record({
      evaluatorType: PII_DETECTION_EVALUATOR,
      status: result.status,
      durationMs: performance.now() - startedAt,
    });
    return result;
  }

  async #checkSimply({
    projectId,
    text,
    entities,
    guardrail,
    way,
  }: {
    projectId: string;
    text: string;
    entities: string[];
    guardrail: boolean;
    way: WayToPiiModel;
  }): Promise<SingleEvaluationResult> {
    const answer = await this.deps.privacy.evaluatePiiLocally({
      projectId,
      text,
      entities,
      guardrail,
    });
    return piiEvaluationResultOfLocalAnswer({ answer, entities, guardrail, way });
  }

  /** Whether the check is older than its price; one that cannot be read keeps being checked. */
  async #isExisting({ projectId, evaluatorId, piiDatedAt }: DatedCheck): Promise<boolean> {
    try {
      if (piiDatedAt !== undefined) return isBeforePiiChecksPayer({ at: piiDatedAt });
      if (evaluatorId) {
        return await this.deps.evaluators.detectedPiiBeforePayer({ projectId, evaluatorId });
      }
      return await this.deps.privacy.ranPiiChecksBeforePayer({ projectId });
    } catch (error) {
      logger.warn(
        { projectId, reason: error instanceof Error ? error.name : "unknown" },
        "could not read whether a PII check is older than its price; the simple check answers it",
      );
      return true;
    }
  }
}

/** The model's own answer; a refusal by plan is thrown, as the model's door threw it. */
function modelResultOf({
  asked,
  minThreshold,
}: {
  asked: PiiEvaluationOnModel | PiiModelPlanRequiredError;
  minThreshold: number;
}): SingleEvaluationResult {
  if (asked instanceof PiiModelPlanRequiredError) throw asked;
  return piiEvaluationResultOfAnswer({ answer: asked, minThreshold });
}
