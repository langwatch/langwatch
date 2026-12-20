import {
  HandledError,
  type HandledErrorOptions,
  NotFoundError,
  remediation,
} from "@langwatch/handled-error";

export class TraceNotEvaluatableError extends HandledError {
  declare readonly code: "trace_not_evaluatable";

  constructor(traceId: string, options: { reasons?: readonly Error[] } = {}) {
    super("trace_not_evaluatable", `Trace ${traceId} is not evaluatable`, {
      meta: { traceId },
      httpStatus: 422,
      ...remediation("trace_not_evaluatable"),
      ...options,
    });
    this.name = "TraceNotEvaluatableError";
  }
}

/**
 * Payload exceeded evaluator size limit (HTTP 413). Distinct from
 * {@link EvaluatorExecutionError} (fault is customer's) to allow actionable messages.
 */
export class EvaluatorInputTooLargeError extends HandledError {
  declare readonly code: "evaluator_input_too_large";

  constructor(options: HandledErrorOptions = {}) {
    super(
      "evaluator_input_too_large",
      "Evaluator input is too large, shorten the text sent to this evaluator",
      {
        httpStatus: 413,
        fault: "customer",
        ...remediation("evaluator_input_too_large"),
        ...options,
      },
    );
    this.name = "EvaluatorInputTooLargeError";
  }
}

export class EvaluatorExecutionError extends HandledError {
  declare readonly code: "evaluator_execution_error";

  /** `httpStatus` 503 with `retryable` marks an evaluator service that is not up yet. */
  constructor(message: string, options: HandledErrorOptions & { httpStatus?: number } = {}) {
    super("evaluator_execution_error", message, {
      httpStatus: 502,
      // The evaluator backend failed to run — an execution failure on our
      // side, not caller error.
      fault: "platform",
      ...remediation("evaluator_execution_error"),
      ...options,
    });
    this.name = "EvaluatorExecutionError";
  }
}

/**
 * Thrown when the request data is missing a field the evaluator's definition
 * marks as required (e.g. Pairwise Compare's candidate_a_id/candidate_b_id).
 * `meta` names the raw field so the client can show user-facing text, not the wire id.
 */
export class EvaluatorMissingFieldError extends HandledError {
  declare readonly code: "evaluator_missing_field";

  /** `onTrace`: the field is mapped but this trace has no value for it, so the trace is skipped. */
  constructor(
    field: string,
    evaluatorName: string,
    { onTrace = false, ...options }: { reasons?: readonly Error[]; onTrace?: boolean } = {},
  ) {
    const message = onTrace
      ? `This trace has no ${field.replace(/_/g, " ")}, so the evaluator skipped it`
      : `${field} is required for ${evaluatorName} evaluator`;
    super("evaluator_missing_field", message, {
      meta: { field, evaluatorName, ...(onTrace ? { onTrace } : {}) },
      // Matches the status this replaces (a missing request field is a
      // client Bad Request, not a semantic 422) — existing API consumers
      // of this legacy endpoint keep seeing the same status code.
      httpStatus: 400,
      ...remediation("evaluator_missing_field"),
      ...options,
    });
    this.name = "EvaluatorMissingFieldError";
  }
}

export class EvaluatorNotFoundError extends NotFoundError {
  declare readonly code: "evaluator_not_found";

  constructor(evaluatorType: string, options: { reasons?: readonly Error[] } = {}) {
    super(
      "evaluator_not_found",
      { resource: "Evaluator", id: evaluatorType },
      {
        meta: { evaluatorType },
        ...remediation("evaluator_not_found"),
        ...options,
      },
    );
    this.name = "EvaluatorNotFoundError";
  }
}
