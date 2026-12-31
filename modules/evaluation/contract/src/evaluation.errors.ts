import {
  HandledError,
  type HandledErrorOptions,
  NotFoundError,
  remediation,
} from "@langwatch/handled-error";

import type { OnlineEvaluationBackfillRefusal } from "./online-evaluation-backfill.ts";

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

/**
 * A plain JSON evaluate call whose judge did not answer before the edge proxy would cut it.
 * `customer` because the fix is the caller's (an event stream), and so the copy is not masked.
 */
export class EvaluationResponseTimeoutError extends HandledError {
  declare readonly code: "evaluation_response_timeout";

  constructor({ waitedMs }: { waitedMs: number }) {
    super(
      "evaluation_response_timeout",
      `The judge did not finish within ${Math.round(waitedMs / 1000)} seconds, the longest a plain JSON request can stay open. ` +
        "The judge keeps going, and its result may still be recorded. To wait for the grade, send the header " +
        "`Accept: text/event-stream` (the LangWatch SDKs send it from Python langwatch 2.3.0 and TypeScript langwatch 3.3.0), " +
        "or grade the traces you already send with online evaluations.",
      {
        httpStatus: 504,
        fault: "customer",
        retryable: false,
        meta: { waitedMs },
        ...remediation("evaluation_response_timeout"),
      },
    );
    this.name = "EvaluationResponseTimeoutError";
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

/** A test over an API key whose evaluator can cost money, sent without the most it may spend. */
export class OnlineEvaluationTestLimitRequiredError extends HandledError {
  declare readonly code: "online_evaluation_test_limit_required";

  constructor() {
    super(
      "online_evaluation_test_limit_required",
      'Judging these rows can cost money. Send limitUsd with the most this request may spend in USD, for example "limitUsd": 0.5.',
      { httpStatus: 422, fault: "customer" },
    );
    this.name = "OnlineEvaluationTestLimitRequiredError";
  }
}

/** A spending limit below what one judge call is expected to cost: no row could be judged. */
export class OnlineEvaluationTestLimitTooLowError extends HandledError {
  declare readonly code: "online_evaluation_test_limit_too_low";

  constructor({ limitUsd, costPerCallUsd }: { limitUsd: number; costPerCallUsd: number }) {
    super(
      "online_evaluation_test_limit_too_low",
      `One judge call is expected to cost about ${usdText(costPerCallUsd)} USD, more than the limitUsd of ${usdText(limitUsd)}. Send a higher limitUsd.`,
      { httpStatus: 422, fault: "customer" },
    );
    this.name = "OnlineEvaluationTestLimitTooLowError";
  }
}

/** An amount in plain digits, which a small number's own text writes with an exponent. */
function usdText(amount: number): string {
  return new Intl.NumberFormat("en-US", {
    maximumSignificantDigits: 3,
    useGrouping: false,
  }).format(amount);
}

/** A budget of the organization, team or project that blocks spending and is spent. */
export class OnlineEvaluationTestBudgetSpentError extends HandledError {
  declare readonly code: "online_evaluation_test_budget_spent";

  constructor({ budgetName, resumesAt }: { budgetName: string; resumesAt: string | null }) {
    const next =
      resumesAt === null
        ? "Raise or reset the budget"
        : `Raise the budget, or wait until it resets at ${resumesAt}`;
    super(
      "online_evaluation_test_budget_spent",
      `The budget "${budgetName}" is spent, so nothing was judged. ${next}, then send the request again.`,
      { httpStatus: 402, fault: "customer" },
    );
    this.name = "OnlineEvaluationTestBudgetSpentError";
  }
}

/** A saved evaluation made before queries, tested without sending one. */
export class OnlineEvaluationTestQueryMissingError extends HandledError {
  declare readonly code: "online_evaluation_test_query_missing";

  constructor() {
    super(
      "online_evaluation_test_query_missing",
      "This online evaluation has no query yet. Send the query to test with it.",
      { httpStatus: 422, fault: "customer" },
    );
    this.name = "OnlineEvaluationTestQueryMissingError";
  }
}

/** An evaluation a backfill cannot count, or that is turned off (ADR-277). */
export class OnlineEvaluationBackfillRefusedError extends HandledError {
  declare readonly code: "online_evaluation_backfill_refused";

  constructor({ refusal }: { refusal: OnlineEvaluationBackfillRefusal }) {
    super("online_evaluation_backfill_refused", BACKFILL_REFUSALS[refusal], {
      httpStatus: 409,
      fault: "customer",
      meta: { refusal },
    });
    this.name = "OnlineEvaluationBackfillRefusedError";
  }
}

const BACKFILL_REFUSALS: Readonly<Record<OnlineEvaluationBackfillRefusal, string>> = {
  off: "Turn the evaluation on to backfill it.",
  not_on_arrival: "Only an evaluation that judges arriving traces can be backfilled.",
  no_query: "Only an evaluation with a query can be backfilled. Edit it to add one.",
  outdated_query: "The evaluation's query was saved by an earlier version. Save it again first.",
  batch_level: "A scheduled evaluation cannot be backfilled.",
  runs_after_another: "An evaluation that runs after another one cannot be backfilled.",
  pii_price_not_accepted:
    "PII detection can be backfilled once an organization admin accepted the price of PII checks.",
};

/** A start of a backfill whose evaluation is no longer the one its preview counted. */
export class OnlineEvaluationBackfillChangedError extends HandledError {
  declare readonly code: "online_evaluation_backfill_changed";

  constructor() {
    super(
      "online_evaluation_backfill_changed",
      "The evaluation changed after its traces were counted. Count them again, then start it.",
      { httpStatus: 409, fault: "customer" },
    );
    this.name = "OnlineEvaluationBackfillChangedError";
  }
}

/** Previews of a project's backfills asked more often than its traces can be counted. */
export class OnlineEvaluationBackfillPreviewBusyError extends HandledError {
  declare readonly code: "online_evaluation_backfill_preview_busy";

  constructor() {
    super(
      "online_evaluation_backfill_preview_busy",
      "The traces were counted many times in the last minute. Wait a minute, then count again.",
      { httpStatus: 429, fault: "customer", retryable: true },
    );
    this.name = "OnlineEvaluationBackfillPreviewBusyError";
  }
}

/** A second backfill of an evaluation while one runs. */
export class OnlineEvaluationBackfillRunningError extends HandledError {
  declare readonly code: "online_evaluation_backfill_running";

  constructor() {
    super(
      "online_evaluation_backfill_running",
      "A backfill of this evaluation is already running. Stop it or wait until it is done.",
      { httpStatus: 409, fault: "customer" },
    );
    this.name = "OnlineEvaluationBackfillRunningError";
  }
}

/** A backfill that pays a judge, started without the amount it stops at. */
export class OnlineEvaluationBackfillAmountRequiredError extends HandledError {
  declare readonly code: "online_evaluation_backfill_amount_required";

  constructor() {
    super("online_evaluation_backfill_amount_required", "Enter the most this backfill may spend.", {
      httpStatus: 422,
      fault: "customer",
    });
    this.name = "OnlineEvaluationBackfillAmountRequiredError";
  }
}

export class OnlineEvaluationBackfillNotFoundError extends HandledError {
  declare readonly code: "online_evaluation_backfill_not_found";

  constructor() {
    super("online_evaluation_backfill_not_found", "This backfill does not exist.", {
      httpStatus: 404,
      fault: "customer",
    });
    this.name = "OnlineEvaluationBackfillNotFoundError";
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

/** Topic clustering finds topics over a window: no verdict per past trace or dataset row. */
export class OnlineEvaluationBacktestTopicsUnsupportedError extends HandledError {
  declare readonly code: "online_evaluation_backtest_topics_unsupported";

  constructor() {
    super(
      "online_evaluation_backtest_topics_unsupported",
      "Topic clustering finds topics over a whole window, so it cannot be run on past traces or dataset rows one by one.",
      { httpStatus: 422, fault: "customer" },
    );
    this.name = "OnlineEvaluationBacktestTopicsUnsupportedError";
  }
}

export class EvaluationNotCorrectableError extends HandledError {
  declare readonly code: "evaluation_not_correctable";

  constructor(evaluationId: string) {
    super("evaluation_not_correctable", "This result has no answer to correct.", {
      httpStatus: 409,
      fault: "customer",
      meta: { evaluationId },
    });
    this.name = "EvaluationNotCorrectableError";
  }
}

/** The judged text is gone, too large to keep whole, or not the caller's to read. */
export class EvaluationExampleTextUnreadableError extends HandledError {
  declare readonly code: "evaluation_example_text_unreadable";

  constructor(evaluationId: string) {
    super(
      "evaluation_example_text_unreadable",
      "The text this result judged cannot be read in full.",
      {
        httpStatus: 409,
        fault: "customer",
        meta: { evaluationId },
      },
    );
    this.name = "EvaluationExampleTextUnreadableError";
  }
}

export class ReviewBatchNotFoundError extends HandledError {
  declare readonly code: "online_evaluation_review_batch_not_found";

  constructor(batchId: string) {
    super("online_evaluation_review_batch_not_found", "Review batch not found.", {
      httpStatus: 404,
      fault: "customer",
      meta: { batchId },
    });
    this.name = "ReviewBatchNotFoundError";
  }
}

export class ReviewBatchClosedError extends HandledError {
  declare readonly code: "online_evaluation_review_batch_closed";

  constructor(batchId: string) {
    super("online_evaluation_review_batch_closed", "This review batch is finished.", {
      httpStatus: 409,
      fault: "customer",
      meta: { batchId },
    });
    this.name = "ReviewBatchClosedError";
  }
}

/** Agreeing acts on the corrections the page showed, so other ones refuse it. */
export class ReviewCorrectionChangedError extends HandledError {
  declare readonly code: "online_evaluation_review_correction_changed";

  constructor(evaluationId: string) {
    super(
      "online_evaluation_review_correction_changed",
      "The corrections of this result are not the ones that were shown.",
      {
        httpStatus: 409,
        fault: "customer",
        meta: { evaluationId },
      },
    );
    this.name = "ReviewCorrectionChangedError";
  }
}

export class ReviewNoResultsError extends HandledError {
  declare readonly code: "online_evaluation_review_no_results";

  constructor(monitorId: string) {
    super(
      "online_evaluation_review_no_results",
      "There are no recent results of the current version to review.",
      {
        httpStatus: 409,
        fault: "customer",
        meta: { monitorId },
      },
    );
    this.name = "ReviewNoResultsError";
  }
}

/** `required` and `remaining` are what the page says is left before the batch can finish. */
export class ReviewBatchUnfinishedError extends HandledError {
  declare readonly code: "online_evaluation_review_unfinished";

  constructor({ required, remaining }: { required: number; remaining: number }) {
    super(
      "online_evaluation_review_unfinished",
      `Review ${remaining} more results before finishing the batch.`,
      {
        httpStatus: 409,
        fault: "customer",
        meta: { required, remaining },
      },
    );
    this.name = "ReviewBatchUnfinishedError";
  }
}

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
  /** What the run paid before it failed, for the caller's cost record. */
  spentUsd?: number | undefined;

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

/** What a failed run paid before it failed, such as the answered pass of a comparison. */
export function paidBeforeFailureOf(error: unknown): {
  cost?: { currency: string; amount: number };
} {
  if (!(error instanceof EvaluatorExecutionError) || !error.spentUsd) return {};
  return { cost: { currency: "USD", amount: error.spentUsd } };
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
