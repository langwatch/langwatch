import { AuthzGrantNotConfirmedError } from "@langwatch/authz-contract";
import { evaluatorErrorTextOf, evaluatorFailureOf } from "@langwatch/evaluation-contract";
import {
  singleEvaluationResultSchema,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { OnlineEvaluationSpendReference } from "@langwatch/gateway-contract";
import type { ExecutionStatus, WorkflowApi } from "@langwatch/workflow-contract";
import { z } from "zod";

const workflowExecutionResponseSchema = z.object({
  result: z.record(z.string(), z.unknown()).nullable().optional(),
  status: z.enum(["idle", "waiting", "running", "success", "error", "skipped"]),
  error: z.unknown().optional(),
});

/** A workflow's own error answer as stored: its cause's plain sentence, else one plain line. */
function workflowErrorTextOf(message: string): string {
  return message.trim() ? evaluatorErrorTextOf(message) : "Workflow execution failed";
}

/** The message of a workflow's own error answer, a string or an object with a message. */
function workflowErrorMessageOf(error: unknown): string {
  if (typeof error === "string") return error;
  if (typeof error === "object" && error !== null && "message" in error) {
    return typeof error.message === "string" ? error.message : "";
  }
  return "";
}

/** A workflow's answer that did not succeed, as an error result naming its cause. */
function workflowErrorAnswerOf(response: z.infer<typeof workflowExecutionResponseSchema>): {
  result: SingleEvaluationResult;
  status: ExecutionStatus;
} {
  const result = response.result ?? {};
  return {
    status: response.status,
    result: singleEvaluationResultSchema.parse({
      status: "error",
      details: workflowErrorTextOf(
        typeof result.details === "string"
          ? result.details
          : workflowErrorMessageOf(response.error),
      ),
      error_type: typeof result.error_type === "string" ? result.error_type : "WORKFLOW_ERROR",
      traceback: Array.isArray(result.traceback)
        ? result.traceback.filter((entry): entry is string => typeof entry === "string")
        : [],
    }),
  };
}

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
          ...(input.waitForPendingGrant === false ? { waitForPendingGrant: false } : {}),
          ...(input.onlineEvaluation ? { onlineEvaluation: input.onlineEvaluation } : {}),
        },
      );

      return this.normalize(response);
    } catch (error) {
      // A pending run key is a wait, not a verdict, where the caller retries it itself.
      const pending = AuthzGrantNotConfirmedError.is(error) && error.retryable;
      if (pending && input.waitForPendingGrant === false) throw error;
      // Only the named cause leaves the caught error: this result is served back to the
      // browser, and its message or stack can carry absolute server paths.
      const failure = evaluatorFailureOf(error instanceof Error ? error.message : String(error));
      return {
        status: "error",
        result: singleEvaluationResultSchema.parse({
          status: "error",
          details: failure.cause === "evaluator_error" ? "Workflow execution failed" : failure.hint,
          error_type: "WORKFLOW_ERROR",
          traceback: [],
        }),
      };
    }
  }

  private normalize(value: unknown): {
    result: SingleEvaluationResult;
    status: ExecutionStatus;
  } {
    const response = workflowExecutionResponseSchema.parse(value);
    // A failed node answers with no result, so the error is read before a result is required.
    if (response.status !== "success") return workflowErrorAnswerOf(response);
    if (!response.result) {
      throw new Error("Workflow execution returned an invalid result.");
    }

    const score = response.result.score;
    const passed = response.result.passed;
    return {
      status: response.status,
      result: singleEvaluationResultSchema.parse({
        ...response.result,
        ...(typeof score === "number" || typeof score === "string"
          ? { score: Number.parseFloat(String(score)) || 0 }
          : {}),
        ...(typeof passed === "boolean" || typeof passed === "string"
          ? { passed: passed === true || passed === "true" }
          : {}),
        status: "processed",
      }),
    };
  }
}
