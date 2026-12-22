import { HandledError } from "@langwatch/handled-error";

export class EvaluationRestExperimentNotFoundError extends HandledError {
  declare readonly code: "not_found";

  constructor(slug: string) {
    super("not_found", "Experiment not found", {
      httpStatus: 404,
      meta: { experimentSlug: slug },
    });
    this.name = "EvaluationRestExperimentNotFoundError";
  }
}

export class EvaluationNotFoundError extends Error {
  readonly code = "evaluation_not_found" as const;
  constructor(readonly evaluationId: string) {
    super(`Evaluation ${evaluationId} not found.`);
    this.name = "EvaluationNotFoundError";
  }
}

export class EvaluationTraceNotEvaluatableError extends Error {
  readonly code = "evaluation_trace_not_evaluatable" as const;
  constructor(readonly traceId: string) {
    super(`Trace ${traceId} cannot be evaluated.`);
    this.name = "EvaluationTraceNotEvaluatableError";
  }
}

/** One SDK batch of results is larger than the organization accepts in one request. */
export class EvaluationLogResultsTooLargeError extends HandledError {
  declare readonly code: "evaluation_log_results_too_large";

  constructor({ maxBytes }: { maxBytes: number }) {
    super(
      "evaluation_log_results_too_large",
      `The batch of results is larger than the ${Math.floor(maxBytes / (1024 * 1024))} MB one request carries. ` +
        "Send fewer results per request, and send images as links or dataset attachments instead of inline data.",
      { httpStatus: 413, fault: "customer", meta: { maxBytes } },
    );
    this.name = "EvaluationLogResultsTooLargeError";
  }
}

/**
 * The verdict was computed but could not be recorded (the event pipeline refused it, for
 * example while a deploy drains its queues). Retrying is safe and is what recovers it.
 * Spec: modules/evaluation/specs/evaluation-service.feature
 */
export class EvaluationReportUnavailableError extends HandledError {
  declare readonly code: "evaluation_report_unavailable";

  constructor() {
    super(
      "evaluation_report_unavailable",
      "The evaluation result could not be recorded. Retry the request.",
      { httpStatus: 503, fault: "platform", retryable: true },
    );
    this.name = "EvaluationReportUnavailableError";
  }
}

/** The online evaluations list or Results tab read while the editor flag is off (ADR-245). */
export class OnlineEvaluationsEditorNotEnabledError extends HandledError {
  declare readonly code: "online_evaluations_editor_not_enabled";

  constructor() {
    super(
      "online_evaluations_editor_not_enabled",
      "Online evaluation results are not enabled for this project.",
      { httpStatus: 403 },
    );
    this.name = "OnlineEvaluationsEditorNotEnabledError";
  }
}

/** Testing an unsaved online evaluation while the project does not have the editor (ADR-244). */
export class OnlineEvaluationTestUnavailableError extends HandledError {
  declare readonly code: "online_evaluation_test_unavailable";

  constructor() {
    super(
      "online_evaluation_test_unavailable",
      "Testing an online evaluation before saving it is not available for this project yet.",
      { httpStatus: 403, fault: "customer" },
    );
    this.name = "OnlineEvaluationTestUnavailableError";
  }
}

/** A backtest names a dataset the project does not have, or one that was archived. */
export class OnlineEvaluationBacktestDatasetNotFoundError extends HandledError {
  declare readonly code: "online_evaluation_backtest_dataset_not_found";

  constructor() {
    super("online_evaluation_backtest_dataset_not_found", "The dataset was not found.", {
      httpStatus: 404,
      fault: "customer",
    });
    this.name = "OnlineEvaluationBacktestDatasetNotFoundError";
  }
}

/** A backtest points a variable or the expected answer at a column the dataset does not have. */
export class OnlineEvaluationBacktestColumnMissingError extends HandledError {
  declare readonly code: "online_evaluation_backtest_column_missing";

  constructor(columns: readonly string[]) {
    super(
      "online_evaluation_backtest_column_missing",
      `The dataset has no column named ${columns.join(", ")}.`,
      { httpStatus: 422, fault: "customer" },
    );
    this.name = "OnlineEvaluationBacktestColumnMissingError";
  }
}

/** A topic clustering draft finds topics over a window, so it has no verdict per past trace. */
export class OnlineEvaluationBacktestTopicsUnsupportedError extends HandledError {
  declare readonly code: "online_evaluation_backtest_topics_unsupported";

  constructor() {
    super(
      "online_evaluation_backtest_topics_unsupported",
      "Topic clustering finds topics over a whole window, so it cannot be run on past traces one by one.",
      { httpStatus: 422, fault: "customer" },
    );
    this.name = "OnlineEvaluationBacktestTopicsUnsupportedError";
  }
}
