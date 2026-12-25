import { formatDatasetByteLimit, formatDatasetRowLimit } from "@langwatch/dataset-contract";
import { HandledError, NotFoundError, remediation } from "@langwatch/handled-error";

export class ExperimentNotFoundError extends NotFoundError {
  declare readonly code: "experiment_not_found";

  constructor(id: string, options: { reasons?: readonly Error[] } = {}) {
    super(
      "experiment_not_found",
      { resource: "Experiment", id: id },
      {
        meta: { experimentId: id },
        ...options,
      },
    );
    this.name = "ExperimentNotFoundError";
  }
}

export class ExperimentDspyStepNotFoundError extends NotFoundError {
  declare readonly code: "dspy_step_not_found";

  constructor(stepId: string, options: { reasons?: readonly Error[] } = {}) {
    super(
      "dspy_step_not_found",
      { resource: "DSPy step", id: stepId },
      {
        meta: { stepId },
        ...options,
      },
    );
    this.name = "ExperimentDspyStepNotFoundError";
  }
}

export class ExperimentRunNotFoundError extends NotFoundError {
  declare readonly code: "run_not_found";

  constructor(runId: string, options: { reasons?: readonly Error[] } = {}) {
    super(
      "run_not_found",
      { resource: "Run", id: runId },
      {
        meta: { runId },
        ...options,
      },
    );
    this.name = "ExperimentRunNotFoundError";
  }
}

export class ExperimentWorkbenchUnauthorizedError extends HandledError {
  declare readonly code: "unauthorized";

  constructor() {
    super("unauthorized", "You must be logged in to access this endpoint.", {
      httpStatus: 401,
      fault: "customer",
    });
    this.name = "ExperimentWorkbenchUnauthorizedError";
  }
}

export class ExperimentWorkbenchForbiddenError extends HandledError {
  declare readonly code: "forbidden";

  constructor() {
    super("forbidden", "You do not have permission to access this endpoint.", {
      httpStatus: 403,
      fault: "customer",
    });
    this.name = "ExperimentWorkbenchForbiddenError";
  }
}

export class ExperimentRunLoopUnavailableError extends HandledError {
  declare readonly code: "service_unavailable";

  /** `process` names the process that composed no loop, as the retired refusal did. */
  constructor({ capability, process }: { capability: string; process?: string }) {
    super("service_unavailable", `This deployment has no ${capability}.`, {
      httpStatus: 503,
      fault: "platform",
      meta: { ...(process === undefined ? {} : { process }), capability },
    });
    this.name = "ExperimentRunLoopUnavailableError";
  }
}

export class InvalidExperimentConfigurationError extends HandledError {
  declare readonly code: "invalid_experiment_configuration";

  constructor(slug: string) {
    super(
      "invalid_experiment_configuration",
      "This experiment's saved configuration could not be read.",
      { httpStatus: 400, fault: "platform", meta: { slug } },
    );
    this.name = "InvalidExperimentConfigurationError";
  }
}

export class ExperimentTypeMismatchError extends HandledError {
  declare readonly code: "experiment_type_mismatch";

  constructor() {
    super("experiment_type_mismatch", "This experiment is not an evaluation workbench", {
      httpStatus: 400,
      fault: "customer",
    });
    this.name = "ExperimentTypeMismatchError";
  }
}

export class ExperimentResultFeedbackNotFoundError extends NotFoundError {
  declare readonly code: "result_feedback_not_found";

  constructor(id: string) {
    super("result_feedback_not_found", { resource: "Feedback", id }, { meta: { feedbackId: id } });
    this.name = "ExperimentResultFeedbackNotFoundError";
  }
}

/** The run has not stored this output yet, or the result expired. Worth asking again shortly. */
export class ExperimentResultNotStoredError extends HandledError {
  declare readonly code: "experiment_result_not_stored";

  constructor({ runId, rowIndex }: { runId: string; rowIndex: number }) {
    super("experiment_result_not_stored", "This output is not stored yet", {
      httpStatus: 409,
      fault: "customer",
      retryable: true,
      meta: { runId, rowIndex },
    });
    this.name = "ExperimentResultNotStoredError";
  }
}

/**
 * How long a sender waits before it sends a batch again; the REST door renders it as
 * Retry-After.
 */
const RESULTS_NOT_SAVED_RETRY_AFTER_MS = 5_000;

/**
 * Part of an SDK's batch was not taken for saving. `saved` and `failed` count the batch's writes
 * (rows, evaluator results, the run's end and verdicts), for the SDK's log line.
 */
export class ExperimentResultsNotSavedError extends HandledError {
  declare readonly code: "experiment_results_not_saved";

  constructor({ saved, failed }: { saved: number; failed: number }) {
    super(
      "experiment_results_not_saved",
      `Some results of this batch were not saved (${failed} of ${saved + failed} writes failed). Send the same batch again: what was already saved is not stored or billed twice.`,
      {
        httpStatus: 503,
        fault: "platform",
        retryable: true,
        meta: { saved, failed, retryAfterMs: RESULTS_NOT_SAVED_RETRY_AFTER_MS },
        ...remediation("experiment_results_not_saved"),
      },
    );
    this.name = "ExperimentResultsNotSavedError";
  }
}

/** The stored output is not the one the person was looking at. */
export class ExperimentResultChangedError extends HandledError {
  declare readonly code: "experiment_result_changed";

  constructor({ runId, rowIndex }: { runId: string; rowIndex: number }) {
    super("experiment_result_changed", "This output changed since you loaded it", {
      httpStatus: 409,
      fault: "customer",
      meta: { runId, rowIndex },
    });
    this.name = "ExperimentResultChangedError";
  }
}

export class StaleWorkbenchStateError extends HandledError {
  declare readonly code: "experiment_stale_workbench_state";

  constructor({
    currentVersion,
    actorLabel,
    runId,
  }: {
    currentVersion: number;
    actorLabel?: string;
    runId?: string;
  }) {
    super("experiment_stale_workbench_state", "This evaluation changed since you loaded it", {
      httpStatus: 409,
      fault: "customer",
      meta: {
        currentVersion,
        ...(actorLabel !== undefined ? { actorLabel } : {}),
        ...(runId !== undefined ? { runId } : {}),
      },
    });
    this.name = "StaleWorkbenchStateError";
  }
}

export class WorkbenchMissingReferenceError extends HandledError {
  declare readonly code: "experiment_workbench_missing_reference";

  constructor({ refType, refId }: { refType: string; refId: string }) {
    super(
      "experiment_workbench_missing_reference",
      "This evaluation points at something that no longer exists",
      { httpStatus: 400, fault: "customer", meta: { refType, refId } },
    );
    this.name = "WorkbenchMissingReferenceError";
  }
}

export class InvalidWorkbenchStateError extends HandledError {
  declare readonly code: "experiment_invalid_workbench_state";

  constructor({ issues }: { issues: readonly { path: string; message: string }[] }) {
    super("experiment_invalid_workbench_state", "This evaluation's setup could not be saved", {
      httpStatus: 400,
      fault: "customer",
      meta: { issues },
    });
    this.name = "InvalidWorkbenchStateError";
  }
}

export class ExperimentVersionNotFoundError extends NotFoundError {
  declare readonly code: "experiment_version_not_found";

  constructor({ experimentId, version }: { experimentId: string; version: number }) {
    super(
      "experiment_version_not_found",
      { resource: "Experiment version", id: String(version) },
      {
        meta: { experimentId, version },
      },
    );
    this.name = "ExperimentVersionNotFoundError";
  }
}

/** The workflow an experiment writes its versions into is gone, or it never had one. */
export class ExperimentWorkflowNotFoundError extends NotFoundError {
  declare readonly code: "experiment_workflow_not_found";

  constructor(experimentId: string) {
    super(
      "experiment_workflow_not_found",
      { resource: "Experiment workflow", id: experimentId },
      {
        meta: { experimentId },
      },
    );
    this.name = "ExperimentWorkflowNotFoundError";
  }
}

/** The wizard has no stored setup, graph or evaluator yet, so there is no monitor to publish. */
export class ExperimentNotReadyForMonitorError extends HandledError {
  declare readonly code: "experiment_not_ready_for_monitor";

  constructor(experimentId: string) {
    super("experiment_not_ready_for_monitor", "Experiment is not ready to be saved as a monitor", {
      httpStatus: 400,
      fault: "customer",
      meta: { experimentId },
    });
    this.name = "ExperimentNotReadyForMonitorError";
  }
}

/** A lookup that named neither the experiment's id nor its slug. */
export class ExperimentIdOrSlugRequiredError extends HandledError {
  declare readonly code: "validation_error";

  constructor() {
    super("validation_error", "Either experimentId or experimentSlug must be provided", {
      httpStatus: 400,
      fault: "customer",
    });
    this.name = "ExperimentIdOrSlugRequiredError";
  }
}

/** The caller may not manage evaluations in a second project the declared check never covered. */
export class ExperimentPermissionDeniedError extends HandledError {
  declare readonly code: "permission_denied";

  constructor({ permission, message }: { permission: string; message: string }) {
    super("permission_denied", message, {
      httpStatus: 401,
      fault: "customer",
      meta: { permission },
    });
    this.name = "ExperimentPermissionDeniedError";
  }
}

const EVALUATION_INPUT_REFUSALS = {
  400: { code: "experiment_evaluation_input_invalid" },
  404: { code: "experiment_evaluation_reference_not_found" },
  422: { code: "experiment_evaluation_too_many_rows" },
} as const;

type EvaluationInputStatus = keyof typeof EVALUATION_INPUT_REFUSALS;

/** A workflow evaluation's rows, dataset or targets could not be loaded as sent. */
export class ExperimentEvaluationInputError extends HandledError {
  declare readonly code: (typeof EVALUATION_INPUT_REFUSALS)[EvaluationInputStatus]["code"];

  constructor({ status, reason }: { status: number; reason: string }) {
    const httpStatus: EvaluationInputStatus = status === 404 || status === 422 ? status : 400;
    super(EVALUATION_INPUT_REFUSALS[httpStatus].code, reason, {
      httpStatus,
      fault: "customer",
    });
    this.name = "ExperimentEvaluationInputError";
  }
}

/** A saved dataset has more rows than one run reads. */
export class ExperimentDatasetTooManyRowsError extends HandledError {
  declare readonly code: "experiment_dataset_too_many_rows";

  constructor({ rowCount, maxRows }: { rowCount: number; maxRows: number }) {
    super(
      "experiment_dataset_too_many_rows",
      `The dataset has ${formatDatasetRowLimit(rowCount)} rows; one run reads at most ${formatDatasetRowLimit(maxRows)}. ` +
        "Split the dataset, or run a selection of its rows from a smaller dataset.",
      { httpStatus: 422, fault: "customer", meta: { rowCount, maxRows } },
    );
    this.name = "ExperimentDatasetTooManyRowsError";
  }
}

/** A saved dataset's rows total more bytes than one run holds. */
export class ExperimentDatasetTooLargeToRunError extends HandledError {
  declare readonly code: "experiment_dataset_too_large_to_run";

  constructor({ maxBytes }: { maxBytes: number }) {
    super(
      "experiment_dataset_too_large_to_run",
      `The dataset's rows total more than the ${formatDatasetByteLimit(maxBytes)} one run reads. ` +
        "Store images and files as attachments in image or file columns instead of inline data, or split the dataset.",
      { httpStatus: 413, fault: "customer", meta: { maxBytes } },
    );
    this.name = "ExperimentDatasetTooLargeToRunError";
  }
}

/** The dataset's row count moved while the run was reading it, so the run would be short. */
export class ExperimentDatasetChangedDuringReadError extends HandledError {
  declare readonly code: "experiment_dataset_changed_during_read";

  constructor({ rowCount, rowsRead }: { rowCount: number; rowsRead: number }) {
    super(
      "experiment_dataset_changed_during_read",
      `The dataset changed while the run was reading it: ${formatDatasetRowLimit(rowsRead)} of ${formatDatasetRowLimit(rowCount)} rows were read. ` +
        "Start the run again once the dataset is no longer being edited.",
      { httpStatus: 409, fault: "customer", meta: { rowCount, rowsRead } },
    );
    this.name = "ExperimentDatasetChangedDuringReadError";
  }
}
