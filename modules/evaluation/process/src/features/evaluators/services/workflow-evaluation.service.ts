import {
  singleEvaluationResultSchema,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { ExecutionStatus, WorkflowApi } from "@langwatch/workflow-contract";
import { z } from "zod";

import {
  EVALUATOR_ERROR_OTHER_CODE,
  evaluatorErrorCodeOf,
} from "../../../rules/evaluator-error-code.rules.ts";

const workflowExecutionResponseSchema = z.object({
  result: z.record(z.string(), z.unknown()).nullable().optional(),
  status: z.enum(["idle", "waiting", "running", "success", "error", "skipped"]),
});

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
        input.signal === undefined ? {} : { signal: input.signal },
      );

      return this.normalize(response);
    } catch (error) {
      // Preserve the closed-set error code without leaking raw exception text
      // or Node stacks (which may carry absolute server paths) to the browser.
      const rawMessage = error instanceof Error ? error.message : String(error ?? "");
      const classified = evaluatorErrorCodeOf(rawMessage);
      const details =
        classified !== EVALUATOR_ERROR_OTHER_CODE ? classified : "Workflow execution failed";
      return {
        status: "error",
        result: singleEvaluationResultSchema.parse({
          status: "error",
          details,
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
    if (!response.result) {
      throw new Error("Workflow execution returned an invalid result.");
    }

    const score = response.result.score;
    const passed = response.result.passed;
    const normalized: Record<string, unknown> = {
      ...response.result,
      ...(typeof score === "number" || typeof score === "string"
        ? { score: Number.parseFloat(String(score)) || 0 }
        : {}),
      ...(typeof passed === "boolean" || typeof passed === "string"
        ? { passed: passed === true || passed === "true" }
        : {}),
    };
    if (response.status === "success") {
      return {
        status: response.status,
        result: singleEvaluationResultSchema.parse({
          ...normalized,
          status: "processed",
        }),
      };
    }

    return {
      status: response.status,
      result: singleEvaluationResultSchema.parse({
        status: "error",
        details:
          typeof normalized.details === "string" ? normalized.details : "Workflow execution failed",
        error_type:
          typeof normalized.error_type === "string" ? normalized.error_type : "WORKFLOW_ERROR",
        traceback: Array.isArray(normalized.traceback)
          ? normalized.traceback.filter((entry): entry is string => typeof entry === "string")
          : [],
      }),
    };
  }
}
