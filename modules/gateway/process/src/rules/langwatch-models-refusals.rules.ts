/**
 * The refusals the LangWatch models door answers with, in LangWatch models' words: no backend or
 * product name leaves the door. Specs: specs/ai-gateway/credits-required.feature and its siblings.
 */
import type { AppErrorCode, GoErrorCode } from "@langwatch/handled-error";
import type {
  InstantEvalJudgeRefusalCode,
  InstantEvalSkipReason,
} from "@langwatch/instant-eval-judge-contract";

/** The refusal statuses this door answers with; anything else a peer raises reads as 503. */
export const LANGWATCH_MODELS_REFUSAL_STATUSES = [
  400, 402, 403, 404, 409, 413, 422, 429, 503,
] as const;
export type RefusalStatus = (typeof LANGWATCH_MODELS_REFUSAL_STATUSES)[number];

/** A refusal names a code the gateway or the app already declares, with its customer copy. */
export type PublicRefusal = Readonly<{
  status: RefusalStatus;
  code: AppErrorCode | GoErrorCode;
  message: string;
}>;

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
      "This organization's prepaid credits are used up; buy more on Plan & billing to continue. Nothing was charged",
  },
};

/** The balance could not be read: never free, never charged, so the caller retries. */
export const BALANCE_UNREAD: PublicRefusal = {
  ...NOT_ANSWERED,
  message:
    "LangWatch models could not read this organization's credit balance; nothing was charged, retry soon",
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
