/**
 * Every refusal the staff access flow raises (ADR-202). A surface that is off, a request that is
 * not the caller's, and an unknown id all answer the same `not_found`, so none discloses anything.
 * The gate's refusals (revoked, expired, address, operator, spend) are `@langwatch/api`'s.
 */
import { HandledError, remediation } from "@langwatch/handled-error";

/** Hidden: the feature is off, the request is someone else's, or there is no such request. */
export class StaffAccessNotFoundError extends HandledError {
  declare readonly code: "not_found";

  constructor() {
    super("not_found", "Not found.", { httpStatus: 404, fault: "customer" });
    this.name = "StaffAccessNotFoundError";
  }
}

/** The bearer is no live requester key or ops token. */
export class StaffAccessCredentialRefusedError extends HandledError {
  declare readonly code: "invalid_credentials";

  constructor() {
    super("invalid_credentials", "This staff access credential is not valid.", {
      httpStatus: 401,
      fault: "customer",
    });
    this.name = "StaffAccessCredentialRefusedError";
  }
}

export class StaffAccessPasskeyRequiredError extends HandledError {
  declare readonly code: "passkey_required";

  constructor() {
    super("passkey_required", "Add a passkey to your account before enrolling an agent.", {
      httpStatus: 403,
      fault: "customer",
      ...remediation("passkey_required"),
    });
    this.name = "StaffAccessPasskeyRequiredError";
  }
}

export class StaffAccessOrganizationNameMismatchError extends HandledError {
  declare readonly code: "organization_name_mismatch";

  constructor() {
    super("organization_name_mismatch", "Type the organization's name exactly to approve.", {
      httpStatus: 400,
      fault: "customer",
      ...remediation("organization_name_mismatch"),
    });
    this.name = "StaffAccessOrganizationNameMismatchError";
  }
}

export class StaffAccessRequestExpiredError extends HandledError {
  declare readonly code: "request_expired";

  constructor() {
    super("request_expired", "This access request expired. Ask the agent to request again.", {
      httpStatus: 410,
      fault: "customer",
      ...remediation("request_expired"),
    });
    this.name = "StaffAccessRequestExpiredError";
  }
}

export class StaffAccessRequestNotPendingError extends HandledError {
  declare readonly code: "request_not_pending";

  constructor() {
    super("request_not_pending", "This access request was already decided.", {
      httpStatus: 409,
      fault: "customer",
      ...remediation("request_not_pending"),
    });
    this.name = "StaffAccessRequestNotPendingError";
  }
}

export class StaffAccessRequestNotApprovedError extends HandledError {
  declare readonly code: "request_not_approved";

  constructor() {
    super("request_not_approved", "This access request was not approved.", {
      httpStatus: 409,
      fault: "customer",
      ...remediation("request_not_approved"),
    });
    this.name = "StaffAccessRequestNotApprovedError";
  }
}

export class StaffAccessInvalidCodeVerifierError extends HandledError {
  declare readonly code: "invalid_code_verifier";

  constructor() {
    super("invalid_code_verifier", "The code verifier does not match this request.", {
      httpStatus: 400,
      fault: "customer",
      ...remediation("invalid_code_verifier"),
    });
    this.name = "StaffAccessInvalidCodeVerifierError";
  }
}

export class StaffAccessAlreadyRedeemedError extends HandledError {
  declare readonly code: "already_redeemed";

  constructor() {
    super("already_redeemed", "This access request was already redeemed.", {
      httpStatus: 409,
      fault: "customer",
      ...remediation("already_redeemed"),
    });
    this.name = "StaffAccessAlreadyRedeemedError";
  }
}

export class StaffAccessRateLimitedError extends HandledError {
  declare readonly code: "staff_access_rate_limited";

  constructor({ retryAfterMs }: { retryAfterMs: number }) {
    super("staff_access_rate_limited", "This agent made too many requests in the last hour.", {
      httpStatus: 429,
      fault: "customer",
      retryable: true,
      meta: { retryAfterMs },
      ...remediation("staff_access_rate_limited"),
    });
    this.name = "StaffAccessRateLimitedError";
  }
}

export class StaffAccessConfirmationMismatchError extends HandledError {
  declare readonly code: "staff_access_confirmation_mismatch";

  constructor() {
    super("staff_access_confirmation_mismatch", 'Type "revoke all" to revoke every session.', {
      httpStatus: 400,
      fault: "customer",
      ...remediation("staff_access_confirmation_mismatch"),
    });
    this.name = "StaffAccessConfirmationMismatchError";
  }
}

export class StaffAccessAlreadyEndedError extends HandledError {
  declare readonly code: "staff_access_already_ended";

  constructor() {
    super("staff_access_already_ended", "This staff access session already ended.", {
      httpStatus: 409,
      fault: "customer",
      ...remediation("staff_access_already_ended"),
    });
    this.name = "StaffAccessAlreadyEndedError";
  }
}

export class StaffAccessNotConfiguredError extends HandledError {
  declare readonly code: "staff_access_not_configured";

  constructor() {
    super(
      "staff_access_not_configured",
      "Staff access needs the public base URL to build its approval link.",
      { httpStatus: 503, fault: "platform", ...remediation("staff_access_not_configured") },
    );
    this.name = "StaffAccessNotConfiguredError";
  }
}

/** The function name is not in the registry; `meta.names` lists every one. */
export class StaffFunctionUnknownError extends HandledError {
  declare readonly code: "staff_function_unknown";

  constructor({ names, httpStatus = 404 }: { names: readonly string[]; httpStatus?: 404 | 422 }) {
    super("staff_function_unknown", "There is no ops function by that name.", {
      httpStatus,
      fault: "customer",
      meta: { names: [...names] },
      ...remediation("staff_function_unknown"),
    });
    this.name = "StaffFunctionUnknownError";
  }
}

/** The session's approval did not name this function. */
export class StaffFunctionNotApprovedError extends HandledError {
  declare readonly code: "staff_function_not_approved";

  constructor() {
    super("staff_function_not_approved", "This session was not approved for that function.", {
      httpStatus: 403,
      fault: "customer",
      ...remediation("staff_function_not_approved"),
    });
    this.name = "StaffFunctionNotApprovedError";
  }
}

/** A requested function does not fit the requested scopes. */
export class StaffFunctionScopeMismatchError extends HandledError {
  declare readonly code: "staff_function_scope_mismatch";

  constructor({ name }: { name: string }) {
    super("staff_function_scope_mismatch", "A requested function does not fit the scopes.", {
      httpStatus: 422,
      fault: "customer",
      meta: { name },
      ...remediation("staff_function_scope_mismatch"),
    });
    this.name = "StaffFunctionScopeMismatchError";
  }
}

/** The input does not match the function's schema or its range limit. */
export class StaffFunctionBadInputError extends HandledError {
  declare readonly code: "staff_function_bad_input";

  constructor({ issues }: { issues: readonly string[] }) {
    super("staff_function_bad_input", "The function input is not valid.", {
      httpStatus: 422,
      fault: "customer",
      meta: { issues: [...issues] },
      ...remediation("staff_function_bad_input"),
    });
    this.name = "StaffFunctionBadInputError";
  }
}

/** The TraceQL could not be read, or asks for what trace functions do not answer. */
export class StaffTraceQueryRefusedError extends HandledError {
  declare readonly code: "staff_trace_query_refused";

  constructor({ reason, position }: { reason: string; position?: number | undefined }) {
    const at = position === undefined ? "" : ` at character ${position + 1}`;
    super("staff_trace_query_refused", `The TraceQL query is refused${at}: ${reason}.`, {
      httpStatus: 422,
      fault: "customer",
      meta: { reason, ...(position === undefined ? {} : { position: position + 1 }) },
      ...remediation("staff_trace_query_refused"),
    });
    this.name = "StaffTraceQueryRefusedError";
  }
}

export class StaffTracesNotConfiguredError extends HandledError {
  declare readonly code: "staff_traces_not_configured";

  constructor() {
    super("staff_traces_not_configured", "Traces are not configured on this deployment.", {
      httpStatus: 503,
      fault: "platform",
      ...remediation("staff_traces_not_configured"),
    });
    this.name = "StaffTracesNotConfiguredError";
  }
}

/** Tempo serves ingestion too, so reads past the limit are refused rather than queued. */
export class StaffTraceBusyError extends HandledError {
  declare readonly code: "staff_trace_busy";

  constructor({ limit }: { limit: "session" | "process" }) {
    super("staff_trace_busy", "Another trace query is still running.", {
      httpStatus: 429,
      fault: "customer",
      meta: { limit },
      ...remediation("staff_trace_busy"),
    });
    this.name = "StaffTraceBusyError";
  }
}

export class StaffTraceTooLargeError extends HandledError {
  declare readonly code: "staff_trace_too_large";

  constructor({ maxBytes }: { maxBytes: number }) {
    super("staff_trace_too_large", "The trace store's answer is larger than one read takes.", {
      httpStatus: 422,
      fault: "customer",
      meta: { maxBytes },
      ...remediation("staff_trace_too_large"),
    });
    this.name = "StaffTraceTooLargeError";
  }
}

/** What kept the trace store from answering; its own words are never passed on. */
export type StaffTraceStoreFailure =
  | "timeout"
  | "unreachable"
  | "redirected"
  | "cancelled"
  | "unreadable"
  | "refused"
  | "failed";

export class StaffTraceStoreUnavailableError extends HandledError {
  declare readonly code: "staff_trace_store_unavailable";

  constructor({ reason }: { reason: StaffTraceStoreFailure }) {
    super("staff_trace_store_unavailable", "The trace store did not answer the read.", {
      httpStatus: 502,
      fault: "platform",
      meta: { reason },
      ...remediation("staff_trace_store_unavailable"),
    });
    this.name = "StaffTraceStoreUnavailableError";
  }
}

export class StaffFunctionBadCursorError extends HandledError {
  declare readonly code: "staff_function_bad_cursor";

  constructor() {
    super("staff_function_bad_cursor", "The page cursor is not valid.", {
      httpStatus: 422,
      fault: "customer",
      ...remediation("staff_function_bad_cursor"),
    });
    this.name = "StaffFunctionBadCursorError";
  }
}

/** The project or record asked for is not in the approved organization. */
export class StaffFunctionNotFoundError extends HandledError {
  declare readonly code: "staff_function_not_found";

  constructor() {
    super("staff_function_not_found", "Not found in the approved organization.", {
      httpStatus: 404,
      fault: "customer",
      ...remediation("staff_function_not_found"),
    });
    this.name = "StaffFunctionNotFoundError";
  }
}

/** The source ops token of an organization copy is no session this server issued. */
export class StaffCopySourceInvalidError extends HandledError {
  declare readonly code: "staff_copy_source_invalid";

  constructor() {
    super("staff_copy_source_invalid", "The source session of this copy is not valid.", {
      httpStatus: 401,
      fault: "customer",
      ...remediation("staff_copy_source_invalid"),
    });
    this.name = "StaffCopySourceInvalidError";
  }
}

/** One side of a copy was not approved as that side: `copy:source` or `copy:target`. */
export class StaffCopyScopeMissingError extends HandledError {
  declare readonly code: "staff_copy_scope_missing";

  constructor({ side }: { side: "source" | "target" }) {
    super(
      "staff_copy_scope_missing",
      side === "source"
        ? "The source session was not approved as the source of a copy (copy:source)."
        : "The target session was not approved as the target of a copy (copy:target).",
      { httpStatus: 403, fault: "customer", ...remediation("staff_copy_scope_missing") },
    );
    this.name = "StaffCopyScopeMissingError";
  }
}

export class StaffCopySameOrganizationError extends HandledError {
  declare readonly code: "staff_copy_same_organization";

  constructor() {
    super("staff_copy_same_organization", "The source and target are the same organization.", {
      httpStatus: 400,
      fault: "customer",
      ...remediation("staff_copy_same_organization"),
    });
    this.name = "StaffCopySameOrganizationError";
  }
}

/** The two approvals belong to different agents or operators. */
export class StaffCopyApprovalsMismatchError extends HandledError {
  declare readonly code: "staff_copy_approvals_mismatch";

  constructor() {
    super(
      "staff_copy_approvals_mismatch",
      "Both approvals of a copy must come from the same agent and operator.",
      { httpStatus: 403, fault: "customer", ...remediation("staff_copy_approvals_mismatch") },
    );
    this.name = "StaffCopyApprovalsMismatchError";
  }
}

/** The source approval is not live in the target's window: expired, ended or revoked. */
export class StaffCopyWindowClosedError extends HandledError {
  declare readonly code: "staff_copy_window_closed";

  constructor() {
    super(
      "staff_copy_window_closed",
      "The source approval is no longer live; both approvals must be live at once.",
      { httpStatus: 403, fault: "customer", ...remediation("staff_copy_window_closed") },
    );
    this.name = "StaffCopyWindowClosedError";
  }
}

/** The two approvals do not name each other: each side signs the copy's other organization. */
export class StaffCopyDirectionMismatchError extends HandledError {
  declare readonly code: "staff_copy_direction_mismatch";

  constructor() {
    super(
      "staff_copy_direction_mismatch",
      "The source and target approvals do not name each other's organization.",
      { httpStatus: 403, fault: "customer", ...remediation("staff_copy_direction_mismatch") },
    );
    this.name = "StaffCopyDirectionMismatchError";
  }
}

/** A suspend approval's ops token names another person than the one its passkey signed. */
export class StaffSuspendSubjectMismatchError extends HandledError {
  declare readonly code: "staff_suspend_subject_mismatch";

  constructor() {
    super(
      "staff_suspend_subject_mismatch",
      "This approval suspends another account. Request a new approval naming this one.",
      { httpStatus: 403, fault: "customer", ...remediation("staff_suspend_subject_mismatch") },
    );
    this.name = "StaffSuspendSubjectMismatchError";
  }
}

/** A suspend request names an account with no email, which its approval could never confirm. */
export class StaffSuspendSubjectWithoutEmailError extends HandledError {
  declare readonly code: "staff_suspend_subject_without_email";

  constructor({ userId }: { userId: string }) {
    super(
      "staff_suspend_subject_without_email",
      `Account ${userId} has no email, so an approval cannot confirm it. Suspend it from Ops instead.`,
      { httpStatus: 422, fault: "customer", ...remediation("staff_suspend_subject_without_email") },
    );
    this.name = "StaffSuspendSubjectWithoutEmailError";
  }
}

/** The operator typed another email than the account a suspend request names. */
export class StaffAccessAccountEmailMismatchError extends HandledError {
  declare readonly code: "account_email_mismatch";

  constructor() {
    super("account_email_mismatch", "Type every account's email exactly to approve.", {
      httpStatus: 400,
      fault: "customer",
      ...remediation("account_email_mismatch"),
    });
    this.name = "StaffAccessAccountEmailMismatchError";
  }
}
