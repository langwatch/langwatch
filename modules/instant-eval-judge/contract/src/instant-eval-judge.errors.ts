/**
 * What the Instant Evals judge refuses. It owns the classifier client and the $1 check (ADR-174
 * decision 13), so these live with it. No message names a provider, key, host or table.
 * @see dev/docs/best_practices/error-handling.md
 */

import { HandledError } from "@langwatch/handled-error";

/**
 * The classifier answered nothing for the whole query. `provider` fault: the
 * failing component is one we buy, and a page for it would reach the wrong
 * team. Some rows failing is not this — those are skipped cells.
 */
export class InstantEvalClassifierUnavailableError extends HandledError {
  declare readonly code: "instant_eval_classifier_unavailable";

  constructor(options: { reasons?: readonly Error[] } = {}) {
    super(
      "instant_eval_classifier_unavailable",
      "The query ran, but the judgements it asked for could not be made right now.",
      { httpStatus: 503, fault: "provider", ...options },
    );
    this.name = "InstantEvalClassifierUnavailableError";
  }
}

/**
 * The organization has spent its free Instant Evals allowance, or the monthly maximum set for it.
 * Refused before anything is judged, so the budget is a ceiling rather than a later bill.
 */
export class InstantEvalFreeBudgetExhaustedError extends HandledError {
  declare readonly code: "instant_eval_free_budget_exhausted";

  constructor({
    spentUsd,
    budgetUsd,
    isMonthly = false,
  }: {
    readonly spentUsd: number;
    readonly budgetUsd: number;
    /** The budget is a monthly maximum, which starts again on the 1st. */
    readonly isMonthly?: boolean;
  }) {
    super(
      "instant_eval_free_budget_exhausted",
      isMonthly
        ? `This organization has used its maximum of $${budgetUsd} of Instant Evals this month. It resets on the 1st of next month (UTC). To keep judging until then, pick another model for this judge or contact us.`
        : `This organization has used its $${budgetUsd} of free Instant Evals. To keep judging, pick another model for this judge or contact us to turn on usage billing.`,
      {
        httpStatus: 402,
        fault: "customer",
        meta: { spentUsd, budgetUsd, ...(isMonthly ? { isMonthly } : {}) },
      },
    );
    this.name = "InstantEvalFreeBudgetExhaustedError";
  }
}

/**
 * A judge call was paid but neither the queue nor the outbox took its priced fact under its one
 * request id, so it fails rather than report a cost the ledger never holds (ADR-174 decision 8).
 */
export class InstantEvalJudgeSpendNotRecordedError extends HandledError {
  declare readonly code: "instant_eval_spend_not_recorded";

  constructor(options: { reasons?: readonly Error[] } = {}) {
    super(
      "instant_eval_spend_not_recorded",
      "The judgement could not be recorded right now. Try again in a moment.",
      { httpStatus: 503, fault: "platform", retryable: true, ...options },
    );
    this.name = "InstantEvalJudgeSpendNotRecordedError";
  }
}

/**
 * The caller's stop, reaching a routed call after some of its legs were paid or sent. Named as an
 * abort so every caller still treats it as a stop; it carries what those legs spent, to be billed.
 */
export class InstantEvalJudgeStoppedError extends Error {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costNanoUsd: number;
  /** What the caller was charged for those legs, once the judge recorded them. */
  readonly priceUsd: number | undefined;
  /** A send was still open when the caller stopped, so what it cost may be charged later. */
  readonly mayStillBeCharged: true | undefined;

  constructor({
    inputTokens,
    outputTokens = 0,
    costNanoUsd,
    priceUsd,
    mayStillBeCharged,
    cause,
  }: {
    inputTokens: number;
    outputTokens?: number;
    costNanoUsd: number;
    priceUsd?: number;
    mayStillBeCharged?: true | undefined;
    cause: unknown;
  }) {
    super("The judgement was stopped by its caller after some of its calls were paid", { cause });
    this.name = "AbortError";
    this.inputTokens = inputTokens;
    this.outputTokens = outputTokens;
    this.costNanoUsd = costNanoUsd;
    this.priceUsd = priceUsd;
    this.mayStillBeCharged = mayStillBeCharged;
  }
}

/** Why the judge cannot use the gateway an operator asked for (ADR-190 decision 15). */
export type InstantEvalGatewayProblem =
  | "half_set"
  | "base_url_not_https"
  | "not_a_judging_host"
  | "key_not_structural"
  | "key_unreadable";

const GATEWAY_PROBLEM_WORDS: Readonly<Record<InstantEvalGatewayProblem, string>> = {
  half_set: "set both INSTANT_EVAL_GATEWAY_BASE_URL and INSTANT_EVAL_GATEWAY_API_KEY, or neither",
  base_url_not_https:
    "INSTANT_EVAL_GATEWAY_BASE_URL must be an https URL, or the virtual key would travel in clear",
  not_a_judging_host: "it is set on a host that does not run the judge; unset it there",
  key_not_structural:
    "the gateway shows the key as not found, revoked, or not minted with traceContent structural",
  key_unreadable: "the gateway key could not be read (an outage, not a bad key)",
};

/**
 * The gateway settings cannot be honoured. The judge logs it at error and keeps every gateway leg
 * shut, never calling providers directly; it never stops the app from starting (ADR-190
 * decision 15). The message never carries the key or the lookup's own error text.
 */
export class InstantEvalGatewayMisconfiguredError extends Error {
  readonly problem: InstantEvalGatewayProblem;

  constructor(problem: InstantEvalGatewayProblem) {
    super(`Instant Evals gateway: ${GATEWAY_PROBLEM_WORDS[problem]}`);
    this.name = "InstantEvalGatewayMisconfiguredError";
    this.problem = problem;
  }
}
