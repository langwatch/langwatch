/**
 * What the LangWatch models door answers when it refuses or a judge stops: the public wording, the
 * statuses it may use and the answers a charge without a verdict earns. Pure.
 * Specs: specs/ai-gateway/systemone-langwatch-models, decisions-endpoint, credits-required.
 */
import { type AppErrorCode, type GoErrorCode, HandledError } from "@langwatch/handled-error";
import {
  type InstantEvalJudgement,
  type InstantEvalJudgeRefusalCode,
  InstantEvalJudgeStoppedError,
  type InstantEvalSkipReason,
} from "@langwatch/instant-eval-judge-contract";

/** The refusal statuses this door answers with; anything else a peer raises reads as 503. */
const LANGWATCH_MODELS_REFUSAL_STATUSES = [400, 402, 403, 404, 409, 413, 422, 429, 503] as const;
export type RefusalStatus = (typeof LANGWATCH_MODELS_REFUSAL_STATUSES)[number];

/** For the Models Playground alone: the model refused the text. Never on the wire. */
type TextRefused = Readonly<{ isTextRefused?: true }>;

/** One door answer: the status, the JSON body and the headers the gateway relays. */
export type LangwatchModelsDoorAnswer = TextRefused &
  (
    | Readonly<{
        status: 200;
        headers: Readonly<Record<string, string>>;
        body: Readonly<Record<string, unknown>>;
      }>
    | Readonly<{
        status: RefusalStatus;
        headers?: Readonly<Record<string, string>>;
        body: { error: { type: string; code: string; message: string }; usage?: SystemOneUsage };
      }>
  );

export type SystemOneUsage = Readonly<{
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
}>;

/** A refusal names a code the gateway or the app already declares, with its customer copy. */
export type PublicRefusal = Readonly<{
  status: RefusalStatus;
  code: AppErrorCode | GoErrorCode;
  message: string;
}> &
  TextRefused;

export const NOT_ANSWERED: PublicRefusal = {
  status: 503,
  code: "hosted_service_unavailable",
  message: "LangWatch models could not answer this call; nothing was charged",
};

/** A model was given up on while it worked: what it cost may still be charged (ADR-190). */
export const NOT_ANSWERED_IN_TIME: PublicRefusal = {
  status: 503,
  code: "hosted_service_unavailable",
  message:
    "LangWatch models did not answer in time; the call may already have been charged, or may be in the next few minutes, and a retry is charged separately",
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
  instant_eval_hosted_disabled: {
    status: 403,
    code: "hosted_models_disabled",
    message:
      "LangWatch's hosted models are switched off for this organization; contact LangWatch, or use a model of your own. Nothing was charged",
  },
  instant_eval_hosted_classifier_only: {
    status: 403,
    code: "hosted_model_restricted",
    message:
      "this organization is kept on langwatch/instant-preview, which cannot answer this call; contact LangWatch, or use a model of your own. Nothing was charged",
  },
  instant_eval_hosted_unreadable: {
    ...NOT_ANSWERED,
    message:
      "LangWatch models could not read this organization's settings; nothing was charged, retry soon",
  },
};

/** Nobody pays for the call (ADR-252 decision 3): refused before the judge, nothing charged. */
export const CREDITS_REFUSALS: Record<"credits_required" | "credits_exhausted", PublicRefusal> = {
  credits_required: {
    status: 402,
    code: "credits_required",
    message:
      "LangWatch models calls are paid from prepaid credits; buy credits on Plan & billing to start. Nothing was charged",
  },
  credits_exhausted: {
    status: 402,
    code: "credits_exhausted",
    message:
      "This organization's prepaid credits are used up; buy more on Plan & billing (and check Auto top-up there if it is on) to continue. Nothing was charged",
  },
};

/** The balance could not be read: never free, never charged, so the caller retries. */
export const BALANCE_UNREAD: PublicRefusal = {
  ...NOT_ANSWERED,
  message:
    "LangWatch models could not read this organization's credit balance; nothing was charged, retry soon",
};

/** A model read the text and declined it: the same call gives the same, so 422 and no "retry". */
const MODEL_REFUSED: PublicRefusal = {
  status: 422,
  code: "model_call_incomplete",
  message:
    "LangWatch models gave no answer for this text: the model refused it. Nothing was charged; try another model",
  isTextRefused: true,
};

/**
 * A skip that charged nothing so far: a call that may still be charged says that first, a busy or
 * oversized one says so, anything else may be retried.
 */
export function unchargedSkipRefusal({
  reason,
  mayStillBeCharged,
}: {
  reason: InstantEvalSkipReason;
  mayStillBeCharged?: boolean | undefined;
}): PublicRefusal {
  if (mayStillBeCharged) return NOT_ANSWERED_IN_TIME;
  if (reason === "classifier_rate_limited") {
    return { status: 429, code: "rate_limited", message: "LangWatch models are busy; retry soon" };
  }
  if (reason === "classifier_input_too_large") {
    return { status: 413, code: "payload_too_large", message: "the text is too long" };
  }
  if (reason === "classifier_refused") return MODEL_REFUSED;
  return NOT_ANSWERED;
}

/** A call charged without an answer: 422, which clients do not retry on their own. */
export function incompleteAnswer({
  usage,
  mayStillBeCharged,
  isRefused = false,
}: {
  usage: SystemOneUsage;
  mayStillBeCharged?: boolean | undefined;
  /** The model answered that it will not judge this text. */
  isRefused?: boolean;
}): LangwatchModelsDoorAnswer {
  const code = "model_call_incomplete";
  const why = isRefused
    ? "LangWatch models gave no answer for this text: the model refused it, so try another model"
    : "LangWatch models could not finish this call";
  const message = mayStillBeCharged
    ? `${why}; usage shows what it was charged so far, and a model that did not answer in time may still be charged`
    : `${why}; usage shows what it was charged`;
  const body = { error: { type: code, code, message }, usage };
  return { status: 422, body, ...(isRefused ? { isTextRefused: true } : {}) };
}

/**
 * Every question of one plain Instant call refused. That call answers 200 and leaves the questions
 * without an answer, as it does for some of them; a routed call, which had more to ask, is a 422.
 */
export function isPlainCallRefused(
  judgement: Pick<InstantEvalJudgement, "skippedReason" | "routing">,
): boolean {
  return judgement.skippedReason === "classifier_refused" && judgement.routing === undefined;
}

/** A judgement without a verdict: what it was charged is named, or that nothing was. */
export function skippedAnswerOf({
  reason,
  mayStillBeCharged,
  usage,
}: {
  reason: InstantEvalSkipReason;
  mayStillBeCharged?: boolean | undefined;
  usage: SystemOneUsage;
}): LangwatchModelsDoorAnswer {
  if (usage.cost_usd <= 0)
    return publicRefusal(unchargedSkipRefusal({ reason, mayStillBeCharged }));
  return incompleteAnswer({
    usage,
    mayStillBeCharged,
    isRefused: reason === "classifier_refused",
  });
}

export function publicRefusal({
  status,
  code,
  message,
  isTextRefused,
}: PublicRefusal): LangwatchModelsDoorAnswer {
  return { ...refusal(status, code, message), ...(isTextRefused ? { isTextRefused } : {}) };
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
 * The judge stopped at the door's deadline: legs it paid for are named in usage, a send left open
 * may still be charged, a stop that sent nothing may be retried; any other failure is not the
 * door's to answer.
 */
export function stoppedAnswer(error: unknown): LangwatchModelsDoorAnswer {
  const mayStillBeCharged =
    error instanceof InstantEvalJudgeStoppedError ? error.mayStillBeCharged : undefined;
  if (error instanceof InstantEvalJudgeStoppedError && (error.priceUsd ?? 0) > 0) {
    const usage = {
      input_tokens: error.inputTokens,
      output_tokens: error.outputTokens,
      cost_usd: error.priceUsd ?? 0,
    };
    return incompleteAnswer({ usage, mayStillBeCharged });
  }
  if (mayStillBeCharged) return publicRefusal(NOT_ANSWERED_IN_TIME);
  if (error instanceof InstantEvalJudgeStoppedError || isStopSignal(error)) {
    return publicRefusal(NOT_ANSWERED);
  }
  throw error;
}

/** `AbortSignal.timeout` aborts with a TimeoutError, a plain abort with an AbortError. */
function isStopSignal(error: unknown): boolean {
  return error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError");
}

/** Release off: refused by name. Unread (late or failed): a retry, never a free call. */
export function unreleasedAnswer(released: false | undefined): LangwatchModelsDoorAnswer {
  if (released === false) {
    return refusal(400, "model_not_allowed", "LangWatch models are not on for this organisation");
  }
  return refusal(503, "hosted_service_unavailable", "LangWatch models could not be checked; retry");
}

/** A PII call's usage on the wire. */
export function usageWireOf(usage: { characters: number; costUsd: number }): {
  characters: number;
  cost_usd: number;
} {
  return { characters: usage.characters, cost_usd: usage.costUsd };
}
