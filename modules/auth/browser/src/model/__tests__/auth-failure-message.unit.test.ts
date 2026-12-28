/**
 * @vitest-environment node
 * Error message copy for better-auth and platform failures; registry in front-door-error-copy.ts
 */
import { describe, expect, it } from "vitest";

import { authFailureMessage, ssoHandOffFailureMessage } from "../auth-failure-message.ts";
import { explainErrorCode } from "../error-presentation.ts";
import { frontDoorErrorCopy } from "../front-door-error-copy.ts";

/** The title the screens render for a code: the front door's own copy, else the shared registry. */
const registryCopy = (code: string): string => {
  const explanation = explainErrorCode({
    code,
    httpStatus: 500,
    meta: {},
    tips: [],
    traceId: undefined,
  });
  if (!explanation) throw new Error(`No registered copy for ${code}`);
  return explanation.title;
};

describe("authFailureMessage", () => {
  describe("when the response carries a platform error code", () => {
    /** @scenario "The sign-in screen renders a platform refusal from the registry" */
    it("renders the registry's copy for identity_email_in_use", () => {
      const message = authFailureMessage({
        code: "identity_email_in_use",
        message: "identity_email_in_use",
        status: 409,
      });

      expect(message).toContain(registryCopy("identity_email_in_use"));
      expect(message).not.toContain("identity_email_in_use");
      expect(message).not.toBe("Sign in did not go through. Please try again.");
    });

    it("renders the registry's copy for a 503 rather than the generic server-side line", () => {
      const message = authFailureMessage({
        code: "identity_engine_unavailable",
        message: "identity_engine_unavailable",
        status: 503,
      });

      expect(message).toContain(registryCopy("identity_engine_unavailable"));
      expect(message).not.toBe("Something went wrong on our side. Try again in a moment.");
    });

    it("reads an upper-cased code the same way, because the wire shape varies", () => {
      expect(authFailureMessage({ code: "IDENTITY_EMAIL_IN_USE", status: 409 })).toContain(
        registryCopy("identity_email_in_use"),
      );
    });
  });

  describe("when the response carries one of better-auth's own identifiers", () => {
    it("keeps this module's wording, which the registry has no entry for", () => {
      expect(authFailureMessage({ code: "INVALID_ORIGIN", status: 403 })).toBe(
        "LangWatch is set up for a different web address than the one you are using. Check the address and try again.",
      );
      expect(authFailureMessage({ code: "INVALID_EMAIL_OR_PASSWORD", status: 401 })).toBe(
        "Invalid email or password.",
      );
    });
  });

  describe("when the installation has stopped accepting attempts", () => {
    /** @scenario Too many attempts says to wait */
    it("tells the person to wait, whether the refusal came as a status or a code", () => {
      const byStatus = authFailureMessage({ message: "Too many requests", status: 429 });
      const byCode = authFailureMessage({ code: "TOO_MANY_ATTEMPTS" });

      expect(byStatus).toMatch(/wait/i);
      expect(byCode).toBe(byStatus);
      expect(byStatus).not.toContain("429");
      expect(byStatus).not.toContain("TOO_MANY");
    });
  });

  describe("when the installation is set up for another address", () => {
    /** @scenario An address mismatch says which thing to check */
    it("names the address as the thing to check, and never the code", () => {
      const message = authFailureMessage({
        code: "INVALID_ORIGIN",
        message: "Invalid origin",
        status: 403,
      });

      expect(message).toBe(
        "LangWatch is set up for a different web address than the one you are using. Check the address and try again.",
      );
      expect(message).not.toContain("INVALID_ORIGIN");
      expect(message).not.toMatch(/origin/i);
    });

    /** @scenario "A sign-up on a web address the installation is not set up for writes no account" */
    it("reads the same for the sign-up procedures' own refusal", () => {
      expect(authFailureMessage({ code: "auth_invalid_origin" })).toBe(
        authFailureMessage({ code: "INVALID_ORIGIN" }),
      );
    });
  });

  describe("when the installation restricts sign-up", () => {
    /** @scenario "A refused sign-up reads that sign-up is by invitation" */
    it("says sign-up is by invitation, and never that something broke", () => {
      const message = authFailureMessage({
        code: "auth_sign_up_restricted",
        message: "auth_sign_up_restricted",
        status: 403,
      });

      expect(registryCopy("auth_sign_up_restricted")).toBe(
        "Sign-up on this installation is by invitation",
      );
      expect(message).toContain("Sign-up on this installation is by invitation");
      expect(message).toMatch(/administrator to invite/);
      expect(message).not.toContain("auth_sign_up_restricted");
    });
  });

  describe("when a sign-up is refused for a disposable email address", () => {
    /** @scenario "The sign-up screen asks for a permanent email address" */
    it("asks for a permanent address, and never says something broke", () => {
      const message = authFailureMessage({
        code: "auth_sign_up_disposable_email",
        message: "auth_sign_up_disposable_email",
        status: 403,
      });

      expect(registryCopy("auth_sign_up_disposable_email")).toBe(
        "Please use a permanent email address",
      );
      expect(message).toContain("Please use a permanent email address");
      expect(message).not.toContain("auth_sign_up_disposable_email");
      expect(message).not.toBe("Sign in did not go through. Please try again.");
    });
  });

  describe("when a passkey sign-up is refused for an address that must use its organization's sign-in", () => {
    it("says an account cannot be created here, and never that the passkey failed", () => {
      expect(
        frontDoorErrorCopy({
          code: "auth_direct_registration_unavailable",
          httpStatus: 403,
          meta: {},
          tips: [],
          traceId: undefined,
        }),
      ).toEqual({
        title: "Accounts here are created by your identity provider",
        description:
          "Use the sign-in method your organization set up. Ask an administrator if you are not sure which one that is.",
      });
    });
  });

  describe("when nothing recognizable comes back", () => {
    /** @scenario An unexpected failure still says something honest */
    it("falls back rather than putting an identifier on screen", () => {
      const message = authFailureMessage({
        code: "SOME_NEW_CODE",
        message: "SOME_NEW_CODE",
        status: 400,
      });

      expect(message).toBe("Sign in did not go through. Please try again.");
      expect(message).not.toContain("SOME_NEW_CODE");
    });
  });
});

describe("ssoHandOffFailureMessage", () => {
  describe("when the identity provider's setup was refused", () => {
    it("points the person at their administrator instead of the server's technical reason", () => {
      expect(ssoHandOffFailureMessage({ code: "discovery_untrusted_origin", status: 400 })).toBe(
        "We couldn't start your organization's sign-in. Try again, or ask your administrator to check the single sign-on connection.",
      );
    });
  });

  describe("when the hand-off was rate limited", () => {
    it("tells the person to wait", () => {
      expect(ssoHandOffFailureMessage({ status: 429 })).toBe(
        "Too many attempts. Wait a minute and try again.",
      );
    });
  });

  describe("when a Claude start is refused because Claude is held back", () => {
    /** @scenario "With the flag off, a Claude sign-in or link started directly is refused" */
    it("says Claude is not available and points at another way in", () => {
      expect(ssoHandOffFailureMessage({ code: "CLAUDE_SIGN_IN_UNAVAILABLE", status: 403 })).toBe(
        "Sign in with Claude isn't available here. Sign in another way.",
      );
    });
  });
});
