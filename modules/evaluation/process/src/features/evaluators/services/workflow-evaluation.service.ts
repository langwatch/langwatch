import { AuthzGrantNotConfirmedError } from "@langwatch/authz-contract";
import {
  evaluatorErrorTextOf,
  type EvaluatorFailureCause,
  WORKFLOW_CANNOT_RUN_TEXT,
} from "@langwatch/evaluation-contract";
import {
  codeUnavailabilityOf,
  EXACT_CHECK_UNAVAILABLE_TEXTS,
  singleEvaluationResultSchema,
  WORKFLOW_ERROR_TYPE,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { OnlineEvaluationSpendReference } from "@langwatch/gateway-contract";
import { HandledError } from "@langwatch/handled-error";
import {
  type ExecutionStatus,
  isWorkflowEngineMissing,
  type WorkflowApi,
} from "@langwatch/workflow-contract";
import { z } from "zod";

import {
  type CausedEvaluationResult,
  modelCallFailureOf,
} from "../../../rules/evaluation-failure-cause.rules.ts";

const workflowExecutionResponseSchema = z.object({
  result: z.record(z.string(), z.unknown()).nullable().optional(),
  status: z.enum(["idle", "waiting", "running", "success", "error", "skipped"]),
  error: z.unknown().optional(),
});

/** The message of a workflow's own error answer, a string or an object with a message. */
function workflowErrorMessageOf(error: unknown): string {
  if (typeof error === "string") return error;
  if (typeof error === "object" && error !== null && "message" in error) {
    return typeof error.message === "string" ? error.message : "";
  }
  return "";
}

/** The status a model node's provider answered; the engine sets none for a failure of its own. */
function readProviderStatus(error: unknown): { providerStatus?: number } {
  if (typeof error !== "object" || error === null || !("upstream_status" in error)) return {};
  return typeof error.upstream_status === "number" ? { providerStatus: error.upstream_status } : {};
}

/** The engine's code for a model node whose provider refused or failed the call. */
const MODEL_CALL_FAILED = "llm_error";

/** The engine's code for a node whose code got no turn, as too many code runs were in progress. */
const CODE_RUNNER_BUSY = "code_runner_busy";

/**
 * Why a node failed: a model call's error is the provider's, so its text names the cause. Code
 * that got no turn was busy. Any other node is the customer's own, whose message never decides one.
 */
function nodeFailureCauseOf(error: unknown): EvaluatorFailureCause {
  const type =
    typeof error === "object" && error !== null && "type" in error ? error.type : undefined;
  if (type === CODE_RUNNER_BUSY) return "evaluator_busy";
  return type === MODEL_CALL_FAILED
    ? modelCallFailureOf({
        message: workflowErrorMessageOf(error),
        ...readProviderStatus(error),
      }).cause
    : "evaluator_error";
}

/**
 * Why a run threw: the workflow's own errors come back as answers, so a throw is our side failing,
 * unless its caller stopped waiting or it refused something the customer set.
 */
function deriveThrownCause({
  error,
  signal,
}: {
  error: unknown;
  signal: AbortSignal | undefined;
}): EvaluatorFailureCause | undefined {
  if (signal?.aborted) return undefined;
  if (HandledError.isHandled(error) && error.fault === "customer") return undefined;
  return "evaluator_internal_error";
}

/** What a run that gives no message of its own reads as. */
const WORKFLOW_FAILED = "Workflow execution failed";

/** A run this server cannot do: it names what is missing, and a guardrail blocks (ADR-292). */
function cannotRunResultOf(details: string): {
  result: CausedEvaluationResult;
  status: ExecutionStatus;
} {
  const result: CausedEvaluationResult = {
    status: "error",
    details,
    error_type: WORKFLOW_ERROR_TYPE,
    traceback: [],
    reason: "evaluator_cannot_run",
  };
  return { status: "error", result };
}

/** Why the code of a node could not start on this server, or "started" for any other failure. */
function nodeUnavailabilityOf(error: unknown): ReturnType<typeof codeUnavailabilityOf> {
  const type =
    typeof error === "object" && error !== null && "type" in error ? error.type : undefined;
  if (typeof type !== "string") return "started";
  return codeUnavailabilityOf({ type, message: workflowErrorMessageOf(error) });
}

/** A workflow's answer that did not succeed, as an error result with its cause. */
function workflowErrorAnswerOf(response: z.infer<typeof workflowExecutionResponseSchema>): {
  result: CausedEvaluationResult;
  status: ExecutionStatus;
} {
  const unavailability = nodeUnavailabilityOf(response.error);
  if (unavailability !== "started") {
    return cannotRunResultOf(EXACT_CHECK_UNAVAILABLE_TEXTS[unavailability]);
  }
  const result = response.result ?? {};
  const own = typeof result.details === "string" ? result.details : undefined;
  const message = own ?? workflowErrorMessageOf(response.error);
  const cause = own === undefined ? nodeFailureCauseOf(response.error) : "evaluator_error";
  const errored = singleEvaluationResultSchema.parse({
    status: "error",
    details: message.trim() ? evaluatorErrorTextOf(message, { cause }) : WORKFLOW_FAILED,
    error_type: WORKFLOW_ERROR_TYPE,
    traceback: Array.isArray(result.traceback)
      ? result.traceback.filter((entry): entry is string => typeof entry === "string")
      : [],
  });
  return { status: response.status, result: { ...errored, reason: cause } };
}

/** A finished run whose answer is no verdict: the workflow's own output is what is wrong. */
const UNREADABLE_RESULT: CausedEvaluationResult = {
  status: "error",
  details: WORKFLOW_FAILED,
  error_type: WORKFLOW_ERROR_TYPE,
  traceback: [],
  reason: "evaluator_error",
};

/** Runs an evaluator workflow through WorkflowApi and answers Evaluation's result contract. */
export class WorkflowEvaluationService {
  static create(workflows: Pick<WorkflowApi, "run">): WorkflowEvaluationService {
    return new WorkflowEvaluationService(workflows);
  }

  private constructor(private readonly workflows: Pick<WorkflowApi, "run">) {}

  async run(input: {
    workflowId: string;
    projectId: string;
    inputs: Record<string, unknown>;
    versionId?: string;
    causalityDepth?: number;
    parentTrace?: { traceId: string; parentSpanId: string };
    /** Aborted before the run starts, the engine is never called; later, the engine call is. */
    signal?: AbortSignal | undefined;
    /** How long the caller waits for the answer; absent, as long as the engine call can take. */
    answerWithinMs?: number | undefined;
    /** False where the caller retries a pending run key itself: it is thrown, not waited for. */
    waitForPendingGrant?: boolean | undefined;
    /** The online evaluation the run's spend rows name (ADR-275). */
    onlineEvaluation?: OnlineEvaluationSpendReference | undefined;
  }): Promise<{ result: SingleEvaluationResult; status: ExecutionStatus }> {
    try {
      input.signal?.throwIfAborted();
      const response = await this.workflows.run(
        {
          workflowId: input.workflowId,
          projectId: input.projectId,
          inputs: input.inputs,
          versionId: input.versionId,
          // Without a parent link the engine cannot join the caller's trace: it
          // mints a fresh trace id and the evaluator's spans become a separate
          // evaluation-origin trace that flows back through the trace pipeline.
          // Emit spans only when they can land under the target trace.
          doNotTrace: input.parentTrace === undefined,
          runEvaluations: false,
          origin: "evaluation",
          causalityDepth: input.causalityDepth ?? 0,
          parentTrace: input.parentTrace,
        },
        {
          ...(input.signal === undefined ? {} : { signal: input.signal }),
          ...(input.answerWithinMs === undefined ? {} : { timeoutMs: input.answerWithinMs }),
          ...(input.waitForPendingGrant === false ? { waitForPendingGrant: false } : {}),
          ...(input.onlineEvaluation ? { onlineEvaluation: input.onlineEvaluation } : {}),
        },
      );

      return this.normalize(response);
    } catch (error) {
      // A pending run key is a wait, not a verdict, where the caller retries it itself.
      const pending = AuthzGrantNotConfirmedError.is(error) && error.retryable;
      if (pending && input.waitForPendingGrant === false) throw error;
      if (isWorkflowEngineMissing(error)) return cannotRunResultOf(WORKFLOW_CANNOT_RUN_TEXT);
      // Nothing of the caught error leaves: this result is served back to the browser, and its
      // message or stack can carry absolute server paths.
      const cause = deriveThrownCause({ error, signal: input.signal });
      const result: CausedEvaluationResult = {
        status: "error",
        details: WORKFLOW_FAILED,
        error_type: WORKFLOW_ERROR_TYPE,
        traceback: [],
        ...(cause ? { reason: cause } : {}),
      };
      return { status: "error", result };
    }
  }

  private normalize(value: unknown): {
    result: SingleEvaluationResult;
    status: ExecutionStatus;
  } {
    const response = workflowExecutionResponseSchema.parse(value);
    // A failed node answers with no result, so the error is read before a result is required.
    if (response.status !== "success") return workflowErrorAnswerOf(response);
    if (!response.result) return { status: "error", result: UNREADABLE_RESULT };

    const score = response.result.score;
    const passed = response.result.passed;
    const verdict = singleEvaluationResultSchema.safeParse({
      ...response.result,
      ...(typeof score === "number" || typeof score === "string"
        ? { score: Number.parseFloat(String(score)) || 0 }
        : {}),
      ...(typeof passed === "boolean" || typeof passed === "string"
        ? { passed: passed === true || passed === "true" }
        : {}),
      status: "processed",
    });
    return verdict.success
      ? { status: response.status, result: verdict.data }
      : { status: "error", result: UNREADABLE_RESULT };
  }
}
