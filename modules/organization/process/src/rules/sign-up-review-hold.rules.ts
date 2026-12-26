/**
 * What the review hold reports of a failure (ADR-223 decision 3): a store's own message, stack or
 * cause may carry a raw database error, so only its class goes on. Spec: sign-up-screening.feature
 */

/** The fixed line every review-hold failure is reported under. */
export const SIGN_UP_REVIEW_HOLD_FAILURE = "the sign-up review hold could not be answered";

/** A fresh error named after the failure's class, with the fixed line and no cause. */
export function reportableHoldFailureOf(failure: unknown): Error {
  const reportable = new Error(SIGN_UP_REVIEW_HOLD_FAILURE);
  reportable.name = failure instanceof Error ? failure.constructor.name : typeof failure;
  return reportable;
}
