/**
 * Who pays for a run on LangWatch's model on the hosted service: a paid plan, or else what billing
 * names as paying for a call to LangWatch models (ADR-252): credits or the monthly bill. Nobody,
 * or a balance billing could not read, never pays.
 * @see modules/instant-eval/specs/instant-eval-opt-in.feature
 */
import type { ModelCallPayer } from "@langwatch/enterprise-billing-contract";
import type { HandledError } from "@langwatch/handled-error";
import {
  InstantEvalClassifierNotConfiguredError,
  InstantEvalNotEnabledError,
  InstantEvalPaymentRequiredError,
} from "@langwatch/instant-eval-contract";

/** Whether `payer` pays for a call to LangWatch models; an unread balance is never free. */
export function isModelCallPaid(payer: ModelCallPayer): boolean {
  switch (payer) {
    case "credits":
    case "monthly_bill":
    case "licence":
      return true;
    case "none":
    case "unknown":
      return false;
  }
}

/**
 * The refusal a project that may not judge gets, a past run included: payment past the free
 * allowance, a released deployment with no judge (the operator's fix), or not released at all.
 */
export function instantEvalRefusalOf(facts: {
  isPaymentRequired: boolean;
  isReleased: boolean;
}): new () => HandledError {
  if (facts.isPaymentRequired) return InstantEvalPaymentRequiredError;
  if (facts.isReleased) return InstantEvalClassifierNotConfiguredError;
  return InstantEvalNotEnabledError;
}
