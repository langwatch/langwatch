/** Why a person's review of an evaluation result was refused (ADR-283). */
import { HandledError } from "@langwatch/handled-error";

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
