/**
 * @vitest-environment node
 * The taken-inbox refusal (ADR-221): its own handled error and status, its own words in the
 * presentation registry, and a sign-up refusal code the sign-in screens answer with "Use a
 * different email".
 * @see specs/auth/sign-up-one-account-per-inbox.feature
 */
import { isSignUpRefusalCode, isStableAuthError } from "@langwatch/auth-contract";
import { explainHandledError } from "@langwatch/handled-error/presentation";
import { signUpRefusalFor } from "@langwatch/organization-contract";
import { describe, expect, it } from "vitest";

describe("the taken-inbox sign-up refusal", () => {
  /** @scenario "The refusal says the inbox already has an account" */
  it("is auth_sign_up_inbox_taken at 403, titled in the registry, and a sign-up refusal code", () => {
    const refusal = signUpRefusalFor({ reason: "inbox_taken" });

    expect(refusal).toMatchObject({ code: "auth_sign_up_inbox_taken", httpStatus: 403 });
    expect(
      explainHandledError({
        code: refusal.code,
        meta: refusal.meta,
        httpStatus: refusal.httpStatus,
        fault: refusal.fault,
        retryable: refusal.retryable,
        tips: refusal.tips,
        docsUrl: refusal.docsUrl,
        traceId: refusal.traceId,
        reasons: [],
      }).title,
    ).toBe("This inbox already has an account");
    expect(isSignUpRefusalCode(refusal.code)).toBe(true);
    expect(isStableAuthError(refusal.code)).toBe(true);
  });
});
