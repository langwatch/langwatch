/**
 * Which sign-up refusals auth records as its own blocked sign-ups (ADR-228). A throwaway or banned
 * domain is organization's `checkSignUp` refusal, recorded there. Spec: sign-up-cards.feature
 */
import {
  type BlockedSignUpReason,
  FrontDoorRateLimitedError,
  SignUpChallengeFailedError,
} from "@langwatch/auth-contract";

/** The abuse a sign-up refusal stands for; `not_abuse` for any other, or one auth does not own. */
export function blockedSignUpReasonOf(error: unknown): BlockedSignUpReason | "not_abuse" {
  if (error instanceof SignUpChallengeFailedError) return "challenge_failed";
  if (error instanceof FrontDoorRateLimitedError) return "address_rate_limited";
  return "not_abuse";
}
