import { HandledError, remediation } from "@langwatch/handled-error";
import {
  IdentityCommandRefusedError,
  PasskeyCommandRefusedError,
} from "@langwatch/identity-contract";

import type { PasskeyAssertionRefusalReason } from "./passkey-assertion.ts";

export class AuthValidateRateLimitedError extends HandledError {
  declare readonly code: "auth_validate_rate_limited";

  constructor(input: { retryAfterSeconds?: number | undefined }) {
    super("auth_validate_rate_limited", "Too many token validation attempts from this address", {
      httpStatus: 429,
      retryable: true,
      fault: "customer",
      ...(input.retryAfterSeconds !== undefined
        ? { meta: { retryAfterSeconds: input.retryAfterSeconds } }
        : {}),
    });
    this.name = "AuthValidateRateLimitedError";
  }
}

export class AuthUnavailableError extends HandledError {
  declare readonly code: "service_unavailable";

  constructor(input: { capability: string; processName: string }) {
    super("service_unavailable", `${input.processName} composes no ${input.capability}.`, {
      httpStatus: 503,
      fault: "platform",
      meta: { capability: input.capability },
    });
    this.name = "AuthUnavailableError";
  }
}

/**
 * The door refuses a declaration that spends, mints a credential or sends to a URL while the
 * caller's account waits on sign-up review (ADR-223 decision 3); everything else stays open.
 * A self-hosted install reviews its own accounts, so there the contact is its administrator.
 */
export class AccountUnderReviewError extends HandledError {
  declare readonly code: "account_under_review";

  constructor({ selfHosted = false }: { selfHosted?: boolean | undefined } = {}) {
    const contact = selfHosted
      ? "Questions? Ask your administrator"
      : "Questions? Email support@langwatch.ai";
    const { tips = [] } = remediation("account_under_review");
    super(
      "account_under_review",
      `We're checking your account. This can take up to a day. You can look around and set things up in the meantime. ${contact}.`,
      {
        httpStatus: 403,
        fault: "customer",
        tips: [contact, ...tips],
        ...(selfHosted ? { meta: { deployment: "self_hosted" } } : {}),
      },
    );
    this.name = "AccountUnderReviewError";
  }
}

export class NoAddressToConfirmError extends HandledError {
  constructor() {
    super("auth_no_address_to_confirm", "This account has no email address to confirm.", {
      httpStatus: 400,
    });
    this.name = "NoAddressToConfirmError";
  }
}

/**
 * The door refuses a costly, credential-minting or outbound declaration until the address behind
 * the caller is confirmed (ADR-220); reading stays open, and the UI offers the resend.
 */
export class EmailConfirmationRequiredError extends HandledError {
  declare readonly code: "email_confirmation_required";

  constructor() {
    super("email_confirmation_required", "Confirm your email address to continue.", {
      httpStatus: 403,
      fault: "customer",
      ...remediation("email_confirmation_required"),
    });
    this.name = "EmailConfirmationRequiredError";
  }
}

/** No email provider is configured, so no confirmation link can be sent (ADR-117). */
export class EmailSendingUnavailableError extends HandledError {
  declare readonly code: "auth_email_sending_unavailable";

  constructor() {
    super(
      "auth_email_sending_unavailable",
      "This installation cannot send email, so the address cannot be confirmed.",
      { httpStatus: 400, fault: "customer" },
    );
    this.name = "EmailSendingUnavailableError";
  }
}

export class FrontDoorRateLimitedError extends HandledError {
  declare readonly code: "auth_rate_limited";

  /** `retryAfterSeconds` is what `auth_rate_limited`'s presentation entry
   *  reads to name the wait; without it the customer is told "a few minutes". */
  constructor(message: string, input: { retryAfterSeconds?: number | undefined } = {}) {
    super("auth_rate_limited", message, {
      httpStatus: 429,
      retryable: true,
      ...(input.retryAfterSeconds !== undefined
        ? { meta: { retryAfterSeconds: input.retryAfterSeconds } }
        : {}),
    });
    this.name = "FrontDoorRateLimitedError";
  }
}

/**
 * Named rather than silently refused: "nothing happened" and "that one is
 * yours" look identical on a list, and the second has an action attached to
 * it — sign out — that the first does not.
 */
export class SessionIsCurrentError extends HandledError {
  declare readonly code: "session_is_current";

  constructor() {
    super(
      "session_is_current",
      "Signing out of the browser you are reading this in is a different act; use the sign-out control.",
      { httpStatus: 400, fault: "customer" },
    );
    this.name = "SessionIsCurrentError";
  }
}

/**
 * This address is locked out after repeated failures (GAC-09). The message
 * names neither whether the address has an account nor which half of the
 * credentials was right: either makes the screen an oracle.
 */
export class SignInLockedOutError extends HandledError {
  declare readonly code: "identity_sign_in_locked_out";

  constructor(detail: string) {
    super("identity_sign_in_locked_out", "identity_sign_in_locked_out", {
      httpStatus: 429,
      fault: "customer",
      retryable: true,
      reasons: [new Error(detail)],
    });
    this.name = "SignInLockedOutError";
  }
}

/**
 * A session-window save named a ceiling shorter than the idle timeout beside
 * it (GAC-10). Refused rather than accepted: a session that ends at the
 * ceiling before it could ever go idle makes the idle timeout unreachable.
 */
export class SessionMaxLifetimeTooShortError extends HandledError {
  declare readonly code: "identity_session_max_lifetime_too_short";

  constructor(detail: string) {
    super("identity_session_max_lifetime_too_short", "identity_session_max_lifetime_too_short", {
      httpStatus: 422,
      fault: "customer",
      reasons: [new Error(detail)],
    });
    this.name = "SessionMaxLifetimeTooShortError";
  }
}

/**
 * The body RFC 8628 device-grant clients parse from every refusal. `client` is set only on an
 * expired code a known app asked for, so the approval page can send the person back to it.
 */
export type CliDeviceFlowRefusal = Readonly<{
  error: string;
  error_description: string;
  client?: string;
}>;

/**
 * A device-grant refusal at the status the flow names, carrying the RFC 8628
 * body released CLI builds parse. The route's refusal renderer writes it as is.
 */
export class CliDeviceFlowRefusedError extends HandledError {
  declare readonly code: "cli_device_flow_refused";
  readonly refusal: CliDeviceFlowRefusal;

  constructor(input: { refusal: CliDeviceFlowRefusal; httpStatus: number }) {
    super("cli_device_flow_refused", input.refusal.error_description, {
      httpStatus: input.httpStatus,
      fault: input.httpStatus >= 500 ? "platform" : "customer",
      meta: { error: input.refusal.error },
    });
    this.name = "CliDeviceFlowRefusedError";
    this.refusal = input.refusal;
  }
}

/** No CLI session record at a key: never minted, expired, or already consumed. */
export class CliSessionRecordNotFoundError extends HandledError {
  declare readonly code: "cli_session_record_not_found";

  constructor() {
    super("cli_session_record_not_found", "This sign-in session no longer exists", {
      httpStatus: 404,
      fault: "customer",
    });
    this.name = "CliSessionRecordNotFoundError";
  }
}

/** The password re-proof turning two-step verification off did not match; the code was fine. */
export class TwoStepPasswordInvalidError extends HandledError {
  declare readonly code: "identity_mfa_password_invalid";

  constructor(detail: string) {
    super("identity_mfa_password_invalid", "identity_mfa_password_invalid", {
      httpStatus: 400,
      fault: "customer",
      reasons: [new Error(detail)],
    });
    this.name = "TwoStepPasswordInvalidError";
  }
}

/** Sign-up asked for a password account where the address's organization signs in through SSO. */
export class DirectRegistrationUnavailableError extends HandledError {
  declare readonly code: "auth_direct_registration_unavailable";

  constructor() {
    super("auth_direct_registration_unavailable", "auth_direct_registration_unavailable", {
      httpStatus: 400,
      fault: "customer",
    });
    this.name = "DirectRegistrationUnavailableError";
  }
}

/** A new address's sign-up came without a passed Turnstile challenge (ADR-211). */
export class SignUpChallengeFailedError extends HandledError {
  declare readonly code: "auth_sign_up_challenge_failed";

  constructor(input: { reason: "missing" | "failed" }) {
    super(
      "auth_sign_up_challenge_failed",
      input.reason === "missing"
        ? "The sign-up request carried no challenge token."
        : "The sign-up challenge did not pass.",
      { httpStatus: 403, fault: "customer", ...remediation("auth_sign_up_challenge_failed") },
    );
    this.name = "SignUpChallengeFailedError";
  }
}

/** Cloudflare could not check a sign-up's Turnstile token, so nothing is sent yet (ADR-211). */
export class SignUpChallengeUnavailableError extends HandledError {
  declare readonly code: "auth_sign_up_challenge_unavailable";

  constructor() {
    super(
      "auth_sign_up_challenge_unavailable",
      "Sign-up checking is briefly unavailable. Try again shortly.",
      {
        httpStatus: 503,
        fault: "provider",
        retryable: true,
        ...remediation("auth_sign_up_challenge_unavailable"),
      },
    );
    this.name = "SignUpChallengeUnavailableError";
  }
}

/**
 * A provider sign-in start, an invitation accepted or invitations sent without a passed
 * Turnstile check (ADR-211 v5).
 */
export class HumanCheckFailedError extends HandledError {
  declare readonly code: "auth_human_check_failed";

  constructor(input: { reason: "missing" | "failed" }) {
    super(
      "auth_human_check_failed",
      input.reason === "missing"
        ? "The request carried no human check token."
        : "The human check did not pass.",
      { httpStatus: 403, fault: "customer", ...remediation("auth_human_check_failed") },
    );
    this.name = "HumanCheckFailedError";
  }
}

/** Cloudflare could not check a Turnstile token, so the act it guards did not happen. */
export class HumanCheckUnavailableError extends HandledError {
  declare readonly code: "auth_human_check_unavailable";

  constructor() {
    super("auth_human_check_unavailable", "Checking is briefly unavailable. Try again shortly.", {
      httpStatus: 503,
      fault: "provider",
      retryable: true,
      ...remediation("auth_human_check_unavailable"),
    });
    this.name = "HumanCheckUnavailableError";
  }
}

/** A sign-up request arrived from a web address other than the installation's configured one. */
export class InvalidAuthOriginError extends HandledError {
  declare readonly code: "auth_invalid_origin";

  constructor() {
    super(
      "auth_invalid_origin",
      "This request came from a different web address than the one this installation is set up for.",
      { httpStatus: 403, fault: "customer" },
    );
    this.name = "InvalidAuthOriginError";
  }
}

/** A credential sign-in that did not check out; a wrong password and an unheld address match. */
export class IdentitySignInRefusedError extends IdentityCommandRefusedError {
  declare readonly code: "identity_sign_in_refused";

  constructor(detail: string) {
    super("identity_sign_in_refused", "identity_sign_in_refused", {
      httpStatus: 401,
      fault: "customer",
      reasons: [new Error(detail)],
    });
    this.name = "IdentitySignInRefusedError";
  }
}

/** A correct password an operator marked as no longer trusted; choose a new one by reset link. */
export class IdentityPasswordResetRequiredError extends IdentityCommandRefusedError {
  declare readonly code: "identity_password_reset_required";

  constructor(detail: string) {
    super("identity_password_reset_required", "identity_password_reset_required", {
      httpStatus: 403,
      fault: "customer",
      reasons: [new Error(detail)],
      ...remediation("identity_password_reset_required"),
    });
    this.name = "IdentityPasswordResetRequiredError";
  }
}

/** A password the policy will not take; type a different one. */
export class IdentityPasswordRejectedError extends IdentityCommandRefusedError {
  declare readonly code: "identity_password_rejected";

  constructor(detail: string) {
    super("identity_password_rejected", "identity_password_rejected", {
      httpStatus: 400,
      fault: "customer",
      reasons: [new Error(detail)],
    });
    this.name = "IdentityPasswordRejectedError";
  }
}

/** A password-reset link that will not spend: expired, used or never issued, all alike. */
export class IdentityResetLinkInvalidError extends IdentityCommandRefusedError {
  declare readonly code: "identity_reset_link_invalid";

  constructor(detail: string) {
    super("identity_reset_link_invalid", "identity_reset_link_invalid", {
      httpStatus: 400,
      fault: "customer",
      reasons: [new Error(detail)],
    });
    this.name = "IdentityResetLinkInvalidError";
  }
}

/** The authenticator offered a passkey this account already holds; there is nothing to retry. */
export class IdentityPasskeyAlreadyRegisteredError extends PasskeyCommandRefusedError {
  declare readonly code: "identity_passkey_already_registered";

  constructor(detail: string) {
    super("identity_passkey_already_registered", "identity_passkey_already_registered", {
      httpStatus: 409,
      fault: "customer",
      reasons: [new Error(detail)],
    });
    this.name = "IdentityPasskeyAlreadyRegisteredError";
  }
}

/**
 * A passkey signature over one challenge did not prove the person: no such credential, another
 * person's credential, no user verification, or a signature that does not verify.
 */
export class PasskeyAssertionRefusedError extends HandledError {
  declare readonly code: "passkey_assertion_refused";

  constructor(input: { reason: PasskeyAssertionRefusalReason; detail?: string }) {
    super("passkey_assertion_refused", "passkey_assertion_refused", {
      httpStatus: 403,
      fault: "customer",
      meta: { reason: input.reason },
      ...remediation("passkey_assertion_refused"),
      ...(input.detail ? { reasons: [new Error(input.detail)] } : {}),
    });
    this.name = "PasskeyAssertionRefusedError";
  }
}
