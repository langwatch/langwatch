/**
 * @vitest-environment node
 * The Gmail-spelling refusal reads like the throwaway one (ADR-221 decision 10): its own handled
 * error and status, its own words in the presentation registry, and a sign-up refusal code the
 * sign-in screens answer with "Use a different email".
 * @see specs/auth/sign-up-gmail-alias.feature
 */
import { isSignUpRefusalCode, isStableAuthError } from "@langwatch/auth-contract";
import { explainHandledError } from "@langwatch/handled-error/presentation";
import { signUpRefusalFor } from "@langwatch/organization-contract";
import { describe, expect, it } from "vitest";

describe("the Gmail-spelling sign-up refusal", () => {
  /** @scenario "The Gmail refusal reads like the throwaway refusal" */
  it("is auth_sign_up_gmail_alias at 403, titled in the registry, and a sign-up refusal code", () => {
    const refusal = signUpRefusalFor({ reason: "gmail_alias" });

    expect(refusal).toMatchObject({ code: "auth_sign_up_gmail_alias", httpStatus: 403 });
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
    ).toBe("This Gmail address already has an account");
    expect(isSignUpRefusalCode(refusal.code)).toBe(true);
    expect(isStableAuthError(refusal.code)).toBe(true);
  });
});
