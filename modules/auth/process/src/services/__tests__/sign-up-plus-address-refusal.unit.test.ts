/**
 * @vitest-environment node
 * The plus-address refusal reads like the throwaway one (ADR-221): its own handled error and
 * status, its own words in the presentation registry, and a sign-up refusal code the sign-in
 * screens answer with "Use a different email".
 * @see specs/auth/sign-up-plus-address.feature
 */
import { isSignUpRefusalCode, isStableAuthError } from "@langwatch/auth-contract";
import { explainHandledError } from "@langwatch/handled-error/presentation";
import { signUpRefusalFor } from "@langwatch/organization-contract";
import { describe, expect, it } from "vitest";

describe("the plus-address sign-up refusal", () => {
  /** @scenario "The refusal reads like the throwaway refusal" */
  it("is auth_sign_up_plus_address at 403, titled in the registry, and a sign-up refusal code", () => {
    const refusal = signUpRefusalFor({ reason: "plus_address" });

    expect(refusal).toMatchObject({ code: "auth_sign_up_plus_address", httpStatus: 403 });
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
    ).toBe("Please use your email address without the +tag");
    expect(isSignUpRefusalCode(refusal.code)).toBe(true);
    expect(isStableAuthError(refusal.code)).toBe(true);
  });
});
