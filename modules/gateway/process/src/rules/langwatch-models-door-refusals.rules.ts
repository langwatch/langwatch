/**
 * What the LangWatch models door answers when it refuses or a judge stops: the public wording, the
 * statuses it may use and the answers a charge without a verdict earns. Pure.
 * Specs: specs/ai-gateway/systemone-langwatch-models and decisions-endpoint (.feature).
 */
import { HandledError } from "@langwatch/handled-error";
import {
  type InstantEvalJudgeRefusalCode,
  InstantEvalJudgeStoppedError,
  type InstantEvalSkipReason,
} from "@langwatch/instant-eval-judge-contract";

/** The refusal statuses this door answers with; anything else a peer raises reads as 503. */
const LANGWATCH_MODELS_REFUSAL_STATUSES = [400, 402, 403, 404, 409, 413, 422, 429, 503] as const;
export type RefusalStatus = (typeof LANGWATCH_MODELS_REFUSAL_STATUSES)[number];

/** One door answer: the status, the JSON body and the headers the gateway relays. */
export type LangwatchModelsDoorAnswer =
  | Readonly<{
      status: 200;
      headers: Readonly<Record<string, string>>;
      body: Readonly<Record<string, unknown>>;
    }>
  | Readonly<{
      status: RefusalStatus;
      headers?: Readonly<Record<string, string>>;
      body: { error: { type: string; code: string; message: string }; usage?: SystemOneUsage };
    }>;

export type SystemOneUsage = Readonly<{
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
}>;

export type PublicRefusal = Readonly<{ status: RefusalStatus; code: string; message: string }>;

export const NOT_ANSWERED: PublicRefusal = {
  status: 503,
  code: "hosted_service_unavailable",
  message: "LangWatch models could not answer this call; nothing was charged",
};

/** The judge's refusals in LangWatch models' words: no backend or product name leaves the door. */
export const JUDGE_REFUSALS: Record<InstantEvalJudgeRefusalCode, PublicRefusal> = {
  instant_eval_project_unknown: {
    ...NOT_ANSWERED,
    message: "this project is not ready for LangWatch models yet; retry in a few minutes",
  },
  classifier_not_configured: { ...NOT_ANSWERED, message: "LangWatch models are not served here" },
  instant_eval_free_budget_exhausted: {
    status: 402,
    code: "budget_exceeded",
    message: "this organization has used its free LangWatch models allowance",
  },
};

/** A skip that charged nothing: a busy or oversized call says so, anything else may be retried. */
export function unchargedSkipRefusal(reason: InstantEvalSkipReason): PublicRefusal {
  if (reason === "classifier_rate_limited") {
    return { status: 429, code: "rate_limited", message: "LangWatch models are busy; retry soon" };
  }
  if (reason === "classifier_input_too_large") {
    return { status: 413, code: "payload_too_large", message: "the text is too long" };
  }
  return NOT_ANSWERED;
}

/** A call charged without an answer: 422, which clients do not retry on their own. */
export function incompleteAnswer(usage: SystemOneUsage): LangwatchModelsDoorAnswer {
  const code = "model_call_incomplete";
  const message = "LangWatch models could not finish this call; usage shows what it was charged";
  return { status: 422, body: { error: { type: code, code, message }, usage } };
}

export function publicRefusal({ status, code, message }: PublicRefusal): LangwatchModelsDoorAnswer {
  return refusal(status, code, message);
}

export function refusal(
  status: RefusalStatus,
  code: string,
  message: string,
): LangwatchModelsDoorAnswer {
  return { status, body: { error: { type: code, code, message } } };
}

function refusalStatusOf(status: number): RefusalStatus {
  const declared = LANGWATCH_MODELS_REFUSAL_STATUSES.find((candidate) => candidate === status);
  return declared ?? (status >= 500 ? 503 : 400);
}

/** A failure a peer raised on purpose keeps its own code; any other is not the door's to answer. */
export function handledAnswer(error: unknown): LangwatchModelsDoorAnswer {
  if (!HandledError.isHandled(error)) throw error;
  return refusal(refusalStatusOf(error.httpStatus), error.code, error.message);
}

/**
 * The judge stopped at the door's deadline: legs it paid for are named in usage, a stop that paid
 * nothing may be retried; any other failure is not the door's to answer.
 */
export function stoppedAnswer(error: unknown): LangwatchModelsDoorAnswer {
  if (error instanceof InstantEvalJudgeStoppedError && (error.priceUsd ?? 0) > 0) {
    const usage = {
      input_tokens: error.inputTokens,
      output_tokens: 0,
      cost_usd: error.priceUsd ?? 0,
    };
    return incompleteAnswer(usage);
  }
  if (error instanceof InstantEvalJudgeStoppedError || isStopSignal(error)) {
    return publicRefusal(NOT_ANSWERED);
  }
  throw error;
}

/** `AbortSignal.timeout` aborts with a TimeoutError, a plain abort with an AbortError. */
function isStopSignal(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}
