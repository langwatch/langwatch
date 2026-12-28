import { convertTo } from "@langwatch/dataset-contract";
import {
  EvaluatorExecutionError,
  EvaluatorInputTooLargeError,
  EvaluatorMissingFieldError,
  type GuardrailCheckDirection,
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
import { missingRequiredFieldsOf } from "../../../rules/evaluation-required-fields.rules.ts";
import { toLangevalsContexts } from "../../../rules/langevals-contexts.rules.ts";
import type { EvaluationExecutionMetricsService } from "./evaluation-execution-metrics.service.ts";
import type { EvaluationLangevalsRunService } from "./evaluation-langevals-run.service.ts";

/** How long an exact check may run before the sandbox stops it. */
const TIMEOUT_MS = 30_000;
/** A guardrail's, under the 12 s the gateway gives the whole check. */
const GUARDRAIL_TIMEOUT_MS = 10_000;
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
  isGuardrail: boolean;
  /** A queued online evaluation, which nobody waits for. */
  isQueued?: boolean | undefined;
  /** The part of a call a gateway guardrail reads. */
  guardrailDirection?: GuardrailCheckDirection | undefined;
};

/** The texts and the lists of texts a check may read, each by its field's name. */
type ExactCheckFields = Record<string, string | string[]>;

type EvaluationExactCheckDeps = Readonly<{
  evaluators: Pick<EvaluatorApi, "executeNative" | "augmentResult">;
  langevalsRun: Pick<EvaluationLangevalsRunService, "run">;
  telemetry?: Pick<EvaluationExecutionMetricsService, "record"> | undefined;
  logger?: Pick<Logger, "info">;
}>;

/**
 * The exact checks, guardrails included, by the evaluator module: in its process, or as code
 * (ADR-287). langevals answers a streamed chunk that needs the sandbox, and a server that cannot
 * run the program. Any other failure is thrown or is the result (ADR-282).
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
    const { evaluatorType, data, settings, droppedCategories } = run;
    const fields = fieldsOf(run);
    if (evaluatorType === "langevals/valid_format" && !fields.output) {
      return { status: "skipped", details: "Output is empty" };
    }
    const result = await this.#runOnCodeEngine({ run, fields });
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
    fields,
  }: {
    run: ExactCheckRunParams;
    fields: ExactCheckFields;
  }): Promise<SingleEvaluationResult> {
    const { evaluatorType, projectId, settings, isGuardrail, guardrailDirection } = run;
    // The gateway waits 50 ms for a chunk, less than a Python process takes to start.
    const isDirectOnly = guardrailDirection === "stream_chunk";
    const timeoutMs = isGuardrail ? GUARDRAIL_TIMEOUT_MS : TIMEOUT_MS;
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
        data: fields,
        exactCheck: {
          projectId,
          settings,
          timeoutMs,
          isGuardrail,
          isDirectOnly,
          isBackground: run.isQueued,
          signal: run.signal,
        },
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
    run: { isGuardrail: _isGuardrail, isQueued: _isQueued, guardrailDirection: _direction, ...run },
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
const LIST_FIELDS = ["contexts", "expected_contexts"] as const;

/**
 * The fields as langevals is sent them. A required one with no value is refused, as langevals
 * refused it: two missing texts would be equal. An empty text or list is a value.
 */
function fieldsOf({
  data,
  evaluator,
}: Pick<ExactCheckRunParams, "data" | "evaluator">): ExactCheckFields {
  const texts = TEXT_FIELDS.map((field) => [field, convertTo(data[field], "string")] as const);
  const lists = LIST_FIELDS.filter((field) => evaluator.requiredFields.includes(field)).map(
    (field) => [field, toLangevalsContexts(data[field])] as const,
  );
  const { requiredFields } = evaluator;
  const [missing] = missingRequiredFieldsOf({ requiredFields, data });
  if (missing) throw new EvaluatorMissingFieldError(missing, evaluator.name);
  return Object.fromEntries([
    ...texts.map(([field, value]) => [field, value ?? ""]),
    ...lists.map(([field, value]) => [field, value ?? []]),
  ]);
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
