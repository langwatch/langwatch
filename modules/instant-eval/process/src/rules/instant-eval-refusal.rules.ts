/**
 * Which refusal a project that may not judge gets.
 * @see modules/instant-eval/specs/instant-eval-opt-in.feature
 */
import type { HandledError } from "@langwatch/handled-error";
import {
  InstantEvalClassifierNotConfiguredError,
  InstantEvalNotEnabledError,
  InstantEvalPaymentRequiredError,
} from "@langwatch/instant-eval-contract";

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
