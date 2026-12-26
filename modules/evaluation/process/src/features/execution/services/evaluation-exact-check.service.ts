import { convertTo } from "@langwatch/dataset-contract";
import {
  EvaluatorExecutionError,
  EvaluatorInputTooLargeError,
  EvaluatorMissingFieldError,
} from "@langwatch/evaluation-contract";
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

import { throwIfCodeEngineBusy } from "../../../rules/evaluation-code-engine-busy.rules.ts";
import type { EvaluationExecutionMetricsService } from "./evaluation-execution-metrics.service.ts";
import type { EvaluationLangevalsRunService } from "./evaluation-langevals-run.service.ts";

/** How long an exact check may run before the sandbox stops it. */
const TIMEOUT_MS = 30_000;
/** What a synchronous caller is told to wait before asking an engine that is not up yet again. */
const NOT_UP_YET_RETRY_AFTER_MS = 5_000;
/** What an engine answers while it starts, and what AWS answers when it has no room for the run. */
const BUSY_STATUSES: ReadonlySet<number | undefined> = new Set([429, 503]);
const PAYLOAD_TOO_LARGE_STATUS = 413;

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
  /** A live agent waits on a guardrail, and a busy sandbox can answer later than it may. */
  isGuardrail: boolean;
  /** A queued online evaluation, which nobody waits for. */
  isQueued?: boolean | undefined;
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
    const texts = textsOf(run);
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
    const { evaluatorType, projectId, settings, signal, isQueued: isBackground } = run;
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
        exactCheck: { projectId, settings, timeoutMs: TIMEOUT_MS, signal, isBackground },
      });
      throwIfCodeEngineBusy({ result, evaluatorType });
      const isAnswer =
        result.status !== "error" || result.error_type !== EXACT_CHECK_ENGINE_UNAVAILABLE;
      if (isAnswer) record(result.status);
      return result;
    } catch (error) {
      const failure = failureOf({ error, evaluatorType });
      record(failure instanceof EvaluatorInputTooLargeError ? "skipped" : "error");
      throw failure;
    }
  }

  async #runOnLangevals({
    run: { isGuardrail: _isGuardrail, isQueued: _isQueued, ...run },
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

const TEXT_FIELDS = ["input", "output", "expected_output"] as const;

/**
 * The fields as the text langevals is sent. A required one with no value is refused, as langevals
 * refused it: two missing texts would be equal. An empty text is a value.
 */
function textsOf({
  data,
  evaluator,
}: Pick<ExactCheckRunParams, "data" | "evaluator">): Record<string, string> {
  return Object.fromEntries(
    TEXT_FIELDS.map((field) => {
      const text = convertTo(data[field], "string");
      if (text === undefined && evaluator.requiredFields.includes(field)) {
        throw new EvaluatorMissingFieldError(field, evaluator.name);
      }
      return [field, text ?? ""];
    }),
  );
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
  if (upstreamStatus === PAYLOAD_TOO_LARGE_STATUS) {
    const meta = { evaluatorType, httpStatus: upstreamStatus };
    return new EvaluatorInputTooLargeError({ meta, ...reasons });
  }
  const isUnreachable = error instanceof Error && error.message.includes("fetch failed");
  if (isUnreachable || BUSY_STATUSES.has(upstreamStatus)) {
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
