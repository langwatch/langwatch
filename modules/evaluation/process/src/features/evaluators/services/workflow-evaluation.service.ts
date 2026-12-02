import {
  singleEvaluationResultSchema,
  type SingleEvaluationResult,
} from "@langwatch/evaluator-contract";
import type { ExecutionStatus, WorkflowApi } from "@langwatch/workflow-contract";
import { z } from "zod";

import {
  WORKFLOW_INVALID_RESULTS_DETAILS,
  workflowErrorResultDetailsOf,
  workflowFailureDetailsOf,
} from "../../../rules/workflow-evaluation-error.rules.ts";

const workflowExecutionResponseSchema = z.object({
  result: z.record(z.string(), z.unknown()).nullable().optional(),
  status: z.enum(["idle", "waiting", "running", "success", "error", "skipped"]),
});

function errorOutcome(
  details: string,
  status: ExecutionStatus = "error",
): {
  result: SingleEvaluationResult;
  status: ExecutionStatus;
} {
  return {
    status,
    result: singleEvaluationResultSchema.parse({
      status: "error",
      // No message and no stack off a caught error: this result is served back
      // to the browser, and a Node stack carries absolute server paths.
      details,
      error_type: "WORKFLOW_ERROR",
      traceback: [],
    }),
  };
}

/** Runs an evaluator workflow through WorkflowApi and answers Evaluation's result contract. */
export class WorkflowEvaluationService {
  static create(workflows: Pick<WorkflowApi, "run">): WorkflowEvaluationService {
    return new WorkflowEvaluationService(workflows);
  }

  private readonly workflows: Pick<WorkflowApi, "run">;

  private constructor(workflows: Pick<WorkflowApi, "run">) {
    this.workflows = workflows;
  }

  async run(input: {
    workflowId: string;
    projectId: string;
    inputs: Record<string, unknown>;
    versionId?: string;
    causalityDepth?: number;
    parentTrace?: { traceId: string; parentSpanId: string };
  }): Promise<{ result: SingleEvaluationResult; status: ExecutionStatus }> {
    let response: unknown;
    try {
      response = await this.workflows.run({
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
      });
    } catch (error) {
      return errorOutcome(workflowFailureDetailsOf(error));
    }

    return this.normalize(response);
  }

  private normalize(value: unknown): {
    result: SingleEvaluationResult;
    status: ExecutionStatus;
  } {
    const parsedResponse = workflowExecutionResponseSchema.safeParse(value);
    if (!parsedResponse.success || !parsedResponse.data.result) {
      return errorOutcome(WORKFLOW_INVALID_RESULTS_DETAILS);
    }

    const { result, status } = parsedResponse.data;
    const score = result.score;
    const passed = result.passed;
    const normalized: Record<string, unknown> = {
      ...result,
      ...(typeof score === "number" || typeof score === "string"
        ? { score: Number.parseFloat(String(score)) || 0 }
        : {}),
      ...(typeof passed === "boolean" || typeof passed === "string"
        ? { passed: passed === true || passed === "true" }
        : {}),
    };

    if (status === "success") {
      const processed = singleEvaluationResultSchema.safeParse({
        ...normalized,
        status: "processed",
      });
      if (!processed.success) {
        return errorOutcome(WORKFLOW_INVALID_RESULTS_DETAILS);
      }

      return { status, result: processed.data };
    }

    const errored = singleEvaluationResultSchema.safeParse({
      status: "error",
      details: workflowErrorResultDetailsOf(normalized),
      error_type:
        typeof normalized.error_type === "string" ? normalized.error_type : "WORKFLOW_ERROR",
      traceback: Array.isArray(normalized.traceback)
        ? normalized.traceback.filter((entry): entry is string => typeof entry === "string")
        : [],
    });
    if (!errored.success) {
      return errorOutcome(WORKFLOW_INVALID_RESULTS_DETAILS, status);
    }

    return { status, result: errored.data };
  }
}
