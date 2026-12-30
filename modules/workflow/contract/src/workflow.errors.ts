import { formatDatasetByteLimit } from "@langwatch/dataset-contract";
import { HandledError, remediation } from "@langwatch/handled-error";

export class WorkflowNotFoundError extends HandledError {
  declare readonly code: "workflow_not_found";
  constructor(
    readonly workflowId: string,
    readonly projectId?: string,
  ) {
    super("workflow_not_found", `Workflow ${workflowId} not found.`, {
      httpStatus: 404,
      fault: "customer",
      meta: {
        workflowId,
        ...(projectId === undefined ? {} : { projectId }),
      },
    });
    this.name = "WorkflowNotFoundError";
  }
}

export class WorkflowVersionNotFoundError extends Error {
  readonly code = "workflow_version_not_found" as const;
  constructor(readonly versionId: string) {
    super(`Workflow version ${versionId} not found.`);
    this.name = "WorkflowVersionNotFoundError";
  }
}

/** A commit asked for a version number this workflow already holds. */
export class WorkflowVersionTakenError extends HandledError {
  declare readonly code: "workflow_version_taken";

  constructor(input: { workflowId: string; version: string }) {
    super(
      "workflow_version_taken",
      `Workflow ${input.workflowId} already has a version ${input.version}. Commit with a version number it does not hold yet.`,
      { httpStatus: 409, fault: "customer", meta: { ...input } },
    );
    this.name = "WorkflowVersionTakenError";
  }
}

export class WorkflowNotPublishedError extends Error {
  readonly code = "workflow_not_published" as const;
  constructor(readonly workflowId: string) {
    super("Workflow not published.");
    this.name = "WorkflowNotPublishedError";
  }
}

export class WorkflowDslValidationError extends Error {
  readonly code = "workflow_dsl_invalid" as const;
  constructor(readonly issues: readonly unknown[]) {
    super("Workflow definition is invalid.");
    this.name = "WorkflowDslValidationError";
  }
}

export class WorkflowVersionRequiredError extends HandledError {
  declare readonly code: "workflow_version_required";

  constructor() {
    super("workflow_version_required", "This workflow has no committed version.", {
      httpStatus: 400,
      fault: "customer",
    });
    this.name = "WorkflowVersionRequiredError";
  }
}

/**
 * The execution engine rejected an otherwise valid Workflow dispatch. `meta` names what the
 * engine answered, read by the evaluator failure log lines.
 */
export class WorkflowExecutionFailedError extends HandledError {
  declare readonly code: "workflow_execution_failed";

  constructor(
    options: {
      reasons?: readonly Error[];
      meta?: {
        upstreamStatus?: number;
        errorType?: string;
        /** Of a run refused for its size, which a code evaluator names to its author. */
        bytes?: number;
        limitBytes?: number;
      };
    } = {},
  ) {
    super("workflow_execution_failed", "The workflow failed to run.", {
      httpStatus: 502,
      fault: "platform",
      ...options,
    });
    this.name = "WorkflowExecutionFailedError";
  }
}

/** This process was started with no execution engine, so nothing it is asked to run can run. */
export class WorkflowEngineNotConfiguredError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "WorkflowEngineNotConfiguredError";
  }
}

/** Whether a run threw because this server has no engine: it names none, or an unknown host. */
export function isWorkflowEngineMissing(error: unknown): boolean {
  if (error instanceof WorkflowEngineNotConfiguredError) return true;
  if (!(error instanceof Error) || error.message !== "fetch failed") return false;
  const { cause } = error;
  return cause instanceof Error && "code" in cause && cause.code === "ENOTFOUND";
}

/** The execution engine did not answer a synchronous dispatch before its deadline. */
export class WorkflowExecutionTimedOutError extends HandledError {
  declare readonly code: "workflow_execution_timed_out";

  constructor(options: { timeoutMs: number; reasons?: readonly Error[] }) {
    super("workflow_execution_timed_out", "The workflow did not finish in time.", {
      httpStatus: 504,
      fault: "platform",
      meta: { timeoutMs: options.timeoutMs },
      ...(options.reasons ? { reasons: options.reasons } : {}),
    });
    this.name = "WorkflowExecutionTimedOutError";
  }
}

/**
 * The workflow ran, but what it returned is larger than the engine can answer with in one
 * synchronous call (Lambda caps a response at 6 MB). The run's own output is the cause, so it is
 * the sender's to shrink, not an engine fault.
 */
export class WorkflowResultTooLargeError extends HandledError {
  declare readonly code: "workflow_result_too_large";

  constructor() {
    super(
      "workflow_result_too_large",
      "The workflow's result is too large to return. Make it return less data, for example fewer rows or shorter text.",
      { httpStatus: 422, fault: "customer", ...remediation("workflow_result_too_large") },
    );
    this.name = "WorkflowResultTooLargeError";
  }
}

/** The project's runner in a new network is still starting; the run did not begin. */
export class WorkflowRunnerStartingError extends HandledError {
  declare readonly code: "workflow_runner_starting";
  /** Read by the event outbox, so a queued job waits as long before its next try. */
  readonly retryAfterMs = WORKFLOW_RUNNER_STARTING_RETRY_AFTER_MS;

  constructor() {
    super(
      "workflow_runner_starting",
      "The workflow runner is still starting. Nothing ran yet; try again in a few minutes.",
      {
        httpStatus: 503,
        fault: "platform",
        retryable: true,
        meta: { retryAfterMs: WORKFLOW_RUNNER_STARTING_RETRY_AFTER_MS },
        ...remediation("workflow_runner_starting"),
      },
    );
    this.name = "WorkflowRunnerStartingError";
  }
}

/** How long a caller that retries waits before trying a starting runner again. */
export const WORKFLOW_RUNNER_STARTING_RETRY_AFTER_MS = 30_000;

/** By code, so it holds for an error that crossed a module boundary. */
export function isWorkflowRunnerStarting(error: unknown): boolean {
  return HandledError.isHandled(error) && error.code === "workflow_runner_starting";
}

/** A dispatched Studio LLM node must name its model. */
export class LlmModelNotSetError extends HandledError {
  declare readonly code: "llm_model_not_set";
  readonly cause = "LLM_MODEL_NOT_SET" as const;

  constructor(nodeName?: string) {
    const message = `LLM node ${
      nodeName ? `"${nodeName}" ` : ""
    }has no model selected. Open the node and choose a model.`;
    super("llm_model_not_set", message, {
      httpStatus: 422,
      fault: "customer",
    });
    this.name = "LlmModelNotSetError";
  }
}

/** A dispatched Studio LLM node names a provider the project has not set up or has switched off. */
export class WorkflowModelProviderUnavailableError extends HandledError {
  declare readonly code: "workflow_model_provider_unavailable";

  constructor({ provider, disabled }: { provider: string; disabled: boolean }) {
    const message = disabled
      ? `${provider} model provider is disabled, go to settings to enable it`
      : `Model provider not configured: ${provider}`;
    super("workflow_model_provider_unavailable", message, {
      httpStatus: 422,
      fault: "customer",
      meta: { provider, disabled },
    });
    this.name = "WorkflowModelProviderUnavailableError";
  }
}

/**
 * The caller may not act in a project the workflow's copy lineage reaches.
 * 401, not 403: the status this refusal has answered since shipping.
 */
export class WorkflowPermissionDeniedError extends HandledError {
  declare readonly code: "permission_denied";

  constructor({ permission, message }: { permission: string; message: string }) {
    super("permission_denied", message, {
      httpStatus: 401,
      fault: "customer",
      meta: { permission },
    });
    this.name = "WorkflowPermissionDeniedError";
  }
}

/** A Studio door reached with no signed-in caller. */
export class WorkflowCallerUnauthenticatedError extends HandledError {
  declare readonly code: "unauthorized";

  constructor() {
    super("unauthorized", "You must be logged in to access this endpoint.", {
      httpStatus: 401,
      fault: "customer",
    });
    this.name = "WorkflowCallerUnauthenticatedError";
  }
}

/** A Studio event the server cannot accept: not a valid event document, or an unknown type. */
export class WorkflowStudioEventInvalidError extends HandledError {
  declare readonly code: "validation_error";

  constructor(message = "Invalid body") {
    super("validation_error", message, { httpStatus: 400, fault: "customer" });
    this.name = "WorkflowStudioEventInvalidError";
  }
}

/** Optimization ran on DSPy, which the engine dropped; stop events still pass. */
export class WorkflowOptimizationRemovedError extends HandledError {
  declare readonly code: "workflow_optimization_removed";

  constructor() {
    super(
      "workflow_optimization_removed",
      "Optimization is no longer supported. The Optimize feature relied on DSPy, which has been removed.",
      { httpStatus: 410, fault: "customer" },
    );
    this.name = "WorkflowOptimizationRemovedError";
  }
}

/** The workflow was never copied from anywhere, so there is nothing to sync from. */
export class WorkflowNotACopyError extends HandledError {
  declare readonly code: "workflow_not_a_copy";

  constructor() {
    super("workflow_not_a_copy", "This workflow is not a copy and has no source to sync from", {
      httpStatus: 400,
      fault: "customer",
    });
    this.name = "WorkflowNotACopyError";
  }
}

export class WorkflowHasNoLatestVersionError extends HandledError {
  declare readonly code: "workflow_has_no_latest_version";

  constructor() {
    super("workflow_has_no_latest_version", "This workflow has no latest version to push", {
      httpStatus: 400,
      fault: "customer",
    });
    this.name = "WorkflowHasNoLatestVersionError";
  }
}

export class WorkflowHasNoCopiesError extends HandledError {
  declare readonly code: "workflow_has_no_copies";

  constructor() {
    super("workflow_has_no_copies", "This workflow has no copies to push to", {
      httpStatus: 400,
      fault: "customer",
    });
    this.name = "WorkflowHasNoCopiesError";
  }
}

export class WorkflowNoCopiesSelectedError extends HandledError {
  declare readonly code: "workflow_no_copies_selected";

  constructor() {
    super("workflow_no_copies_selected", "No valid copies selected to push to", {
      httpStatus: 400,
      fault: "customer",
    });
    this.name = "WorkflowNoCopiesSelectedError";
  }
}

/** A saved dataset's rows total more bytes than one Studio run reads. */
export class WorkflowDatasetTooLargeToRunError extends HandledError {
  declare readonly code: "workflow_dataset_too_large_to_run";

  constructor({ maxBytes, totalRows }: { maxBytes: number; totalRows: number }) {
    super(
      "workflow_dataset_too_large_to_run",
      `The dataset's rows total more than the ${formatDatasetByteLimit(maxBytes)} one run reads. ` +
        "Store images and files as attachments in image or file columns instead of inline data, or split the dataset.",
      { httpStatus: 413, fault: "customer", meta: { maxBytes, totalRows } },
    );
    this.name = "WorkflowDatasetTooLargeToRunError";
  }
}
