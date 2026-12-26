import { convertTo } from "@langwatch/dataset-contract";
import { EvaluatorExecutionError } from "@langwatch/evaluation-contract";
import {
  EXACT_CHECK_ENGINE_UNAVAILABLE,
  type EvaluatorApi,
  type EvaluatorDefinition,
  type EvaluatorTypes,
  type ExactCheckType,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { OnlineEvaluationSpendReference } from "@langwatch/gateway-contract";
import { createLogger, type Logger } from "@langwatch/observability";
import {
  WorkflowExecutionFailedError,
  WorkflowExecutionTimedOutError,
} from "@langwatch/workflow-contract";

import type { EvaluationExecutionMetricsService } from "./evaluation-execution-metrics.service.ts";
import type { EvaluationLangevalsRunService } from "./evaluation-langevals-run.service.ts";

/** How long an exact check may run before the sandbox stops it. */
const TIMEOUT_MS = 30_000;
/** What a synchronous caller is told to wait before asking an engine that is not up yet again. */
const NOT_UP_YET_RETRY_AFTER_MS = 5_000;

type ExactCheckRunParams = {
  evaluatorType: ExactCheckType;
  evaluator: EvaluatorDefinition<EvaluatorTypes>;
  projectId: string;
  data: Record<string, unknown>;
  settings: Record<string, unknown> | undefined;
  idempotencyKey: string | undefined;
  signal: AbortSignal | undefined;
  droppedCategories: string[];
  onlineEvaluation: OnlineEvaluationSpendReference | undefined;
  /** A live agent waits on a guardrail, and the sandbox's start time is not measured yet. */
  isGuardrail: boolean;
};

type EvaluationExactCheckDeps = Readonly<{
  evaluators: Pick<EvaluatorApi, "executeNative" | "augmentResult">;
  langevalsRun: Pick<EvaluationLangevalsRunService, "run">;
  telemetry?: Pick<EvaluationExecutionMetricsService, "record"> | undefined;
  logger?: Pick<Logger, "info">;
}>;

/**
 * The exact checks, on the code engine (ADR-287). langevals answers a guardrail, and a server that
 * cannot run the program; any other failure keeps the retry rules evaluations have.
 */
export class EvaluationExactCheckService {
  static create(deps: EvaluationExactCheckDeps): EvaluationExactCheckService {
    return new EvaluationExactCheckService(deps);
  }

  private readonly logger: Pick<Logger, "info">;

  private constructor(private readonly deps: EvaluationExactCheckDeps) {
    this.logger = deps.logger ?? createLogger("langwatch:evaluation:exact-check");
  }

  async run(run: ExactCheckRunParams): Promise<SingleEvaluationResult> {
    if (run.isGuardrail) return this.#runOnLangevals({ run, reason: "guardrail" });

    const { evaluatorType, data, settings, droppedCategories } = run;
    const texts = textsOf(data);
    if (evaluatorType === "langevals/valid_format" && !texts.output) {
      return { status: "skipped", details: "Output is empty" };
    }
    const result = await this.#runOnCodeEngine({ run, texts });
    if (result.status === "error" && result.error_type === EXACT_CHECK_ENGINE_UNAVAILABLE) {
      return this.#runOnLangevals({ run, reason: result.details });
    }
    this.#logAnswered({ run, engine: "code" });
    return this.deps.evaluators.augmentResult({
      evaluatorType,
      mappedData: data,
      settings,
      droppedCategories,
      result,
    });
  }

  async #runOnCodeEngine({
    run,
    texts,
  }: {
    run: ExactCheckRunParams;
    texts: Record<string, string>;
  }): Promise<SingleEvaluationResult> {
    const { evaluatorType, projectId, settings, signal } = run;
    const startedAt = performance.now();
    const record = (status: SingleEvaluationResult["status"]): void =>
      this.deps.telemetry?.record({
        evaluatorType,
        status,
        durationMs: performance.now() - startedAt,
      });
    try {
      const result = await this.deps.evaluators.executeNative({
        evaluatorType,
        data: texts,
        exactCheck: { projectId, settings, timeoutMs: TIMEOUT_MS, signal },
      });
      const isAnswer =
        result.status !== "error" || result.error_type !== EXACT_CHECK_ENGINE_UNAVAILABLE;
      if (isAnswer) record(result.status);
      return result;
    } catch (error) {
      record("error");
      throw failureOf({ error, evaluatorType });
    }
  }

  async #runOnLangevals({
    run: { isGuardrail: _isGuardrail, ...run },
    reason,
  }: {
    run: ExactCheckRunParams;
    reason: string;
  }): Promise<SingleEvaluationResult> {
    const result = await this.deps.langevalsRun.run(run);
    this.#logAnswered({ run, engine: "langevals", reason });
    return result;
  }

  #logAnswered({
    run: { projectId, evaluatorType },
    ...answered
  }: {
    run: Pick<ExactCheckRunParams, "projectId" | "evaluatorType">;
    engine: "code" | "langevals";
    reason?: string;
  }): void {
    this.logger.info({ projectId, evaluatorType, ...answered }, "exact check answered");
  }
}

/** The fields as the text langevals is sent, so the program reads what langevals would. */
function textsOf(data: Record<string, unknown>): Record<string, string> {
  return {
    input: convertTo(data.input, "string") ?? "",
    output: convertTo(data.output, "string") ?? "",
    expected_output: convertTo(data.expected_output, "string") ?? "",
  };
}

/** An engine failure as the error a langevals failure gives, retried by the same rules. */
function failureOf({ error, evaluatorType }: { error: unknown; evaluatorType: string }): unknown {
  const reasons = error instanceof Error ? { reasons: [error] } : {};
  if (error instanceof WorkflowExecutionTimedOutError) {
    const { timeoutMs } = error.meta;
    return new EvaluatorExecutionError(`Evaluator timed out after ${String(timeoutMs)}ms`, {
      meta: { evaluatorType, timeoutMs },
      ...reasons,
    });
  }
  const status = error instanceof WorkflowExecutionFailedError ? error.meta.upstreamStatus : null;
  const upstreamStatus = typeof status === "number" ? status : undefined;
  const isUnreachable = error instanceof Error && error.message.includes("fetch failed");
  if (isUnreachable || upstreamStatus === 503) {
    return new EvaluatorExecutionError("Evaluator cannot be reached", {
      meta: { evaluatorType, retryAfterMs: NOT_UP_YET_RETRY_AFTER_MS },
      httpStatus: 503,
      retryable: true,
      ...reasons,
    });
  }
  if (upstreamStatus === undefined) return error;
  return new EvaluatorExecutionError(`Evaluator failed: ${String(upstreamStatus)}`, {
    meta: { evaluatorType, httpStatus: upstreamStatus },
    ...reasons,
  });
}
