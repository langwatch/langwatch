import { HandledError } from "@langwatch/handled-error";

/** The scope a rule was aimed at is not there to hang a rule on. */
export class ScopeTargetNotFoundError extends HandledError {
  declare readonly code: "data_privacy_scope_target_not_found";

  constructor(message = "That privacy scope no longer exists.") {
    super("data_privacy_scope_target_not_found", message, { httpStatus: 404 });
    this.name = "ScopeTargetNotFoundError";
  }
}

/** The scope exists, but under a different organization than the project. */
export class ScopeOutsideOrganizationError extends HandledError {
  declare readonly code: "data_privacy_scope_outside_organization";

  constructor() {
    super(
      "data_privacy_scope_outside_organization",
      "That privacy scope belongs to a different organization than this project.",
      { httpStatus: 400 },
    );
    this.name = "ScopeOutsideOrganizationError";
  }
}

/** The caller may not write a rule at the tier they aimed at. */
export class ScopeWriteForbiddenError extends HandledError {
  declare readonly code: "data_privacy_scope_write_forbidden";

  constructor(
    readonly scopeType: string,
    readonly requiredPermission: string,
  ) {
    super(
      "data_privacy_scope_write_forbidden",
      `Changing data privacy at this ${scopeType.toLowerCase()} needs ${requiredPermission}.`,
      { httpStatus: 403, meta: { scopeType, requiredPermission } },
    );
    this.name = "ScopeWriteForbiddenError";
  }
}

/** ADR-208: a rule save adds an API key, which needs organization:manage; the rest may stay. */
export class ApiKeyAddForbiddenError extends HandledError {
  declare readonly code: "data_privacy_api_key_add_forbidden";

  constructor() {
    super(
      "data_privacy_api_key_add_forbidden",
      "Only an organization admin can add an API key to the restricted content audience.",
      { httpStatus: 403, meta: { requiredPermission: "organization:manage" } },
    );
    this.name = "ApiKeyAddForbiddenError";
  }
}

/**
 * The rule the caller sent is not a configuration this feature can store.
 * `meta.reason` names the offending pattern, which is the only part the reader
 * can act on — the wire message is the code.
 */
export class InvalidDataPrivacyConfigError extends HandledError {
  declare readonly code: "data_privacy_config_invalid";

  constructor(message: string) {
    super("data_privacy_config_invalid", message, {
      httpStatus: 400,
      meta: { reason: message },
    });
    this.name = "InvalidDataPrivacyConfigError";
  }
}

/**
 * The scope picker offers departments, but a rule cannot be hung on one: this
 * build has no department owner to resolve the rule's organization through.
 * The caller can act — every other tier still takes the same rule.
 */
export class DepartmentScopeOwnershipUnavailableError extends HandledError {
  declare readonly code: "data_privacy_department_scope_unavailable";

  constructor() {
    super(
      "data_privacy_department_scope_unavailable",
      "Data privacy rules cannot be set on a department.",
      { httpStatus: 400 },
    );
    this.name = "DepartmentScopeOwnershipUnavailableError";
  }
}

/** What each refusal of the redact API says, by why the model is not there for the project. */
const PII_REDACTION_MODEL_NOT_AVAILABLE_MESSAGES = {
  not_enabled:
    "The PII redaction model is not turned on for this organization. Contact us to turn it on.",
  not_accepted:
    "An organization admin has to accept the PII redaction model's price first: pick Strict in Settings, Data Privacy.",
  not_licensed: "On a self-hosted install the PII redaction model needs an Enterprise license.",
} as const;

export type PiiRedactionModelNotAvailableReason =
  keyof typeof PII_REDACTION_MODEL_NOT_AVAILABLE_MESSAGES;

/** The redact API runs only on the PII redaction model: it never answers from another detector. */
export class PiiRedactionModelNotAvailableError extends HandledError {
  declare readonly code: "pii_redaction_model_not_available";

  constructor(readonly reason: PiiRedactionModelNotAvailableReason) {
    super("pii_redaction_model_not_available", PII_REDACTION_MODEL_NOT_AVAILABLE_MESSAGES[reason], {
      httpStatus: 403,
      fault: "customer",
      meta: { reason },
    });
    this.name = "PiiRedactionModelNotAvailableError";
  }
}

/** The model timed out, was throttled or failed; nothing was billed and a retry may pass. */
export class PiiRedactionModelUnavailableError extends HandledError {
  declare readonly code: "pii_redaction_model_unavailable";

  constructor() {
    super(
      "pii_redaction_model_unavailable",
      "The PII redaction model could not be reached or did not answer in time. The request was not billed; try again.",
      { httpStatus: 503 },
    );
    this.name = "PiiRedactionModelUnavailableError";
  }
}

/** A redact request over the item or character limit, refused before anything is sent. */
export class PiiRedactRequestTooLargeError extends HandledError {
  declare readonly code: "pii_redaction_request_too_large";

  constructor({ kind, limit }: { kind: "characters" | "items" | "placeholders"; limit: number }) {
    super(
      "pii_redaction_request_too_large",
      kind === "placeholders"
        ? `A placeholder type has no number left past ${limit}. Start a new mapping.`
        : `One redact request takes at most ${limit} ${kind}. Split it into smaller requests.`,
      { httpStatus: 400, fault: "customer", meta: { kind, limit } },
    );
    this.name = "PiiRedactRequestTooLargeError";
  }
}

/** A string holding half of a UTF-16 surrogate pair, which no detector can read. */
export class PiiRedactInvalidTextError extends HandledError {
  declare readonly code: "pii_redaction_invalid_text";

  constructor() {
    super(
      "pii_redaction_invalid_text",
      "A text holds a lone UTF-16 surrogate, half of an emoji or other character. Send valid Unicode.",
      { httpStatus: 400, fault: "customer" },
    );
    this.name = "PiiRedactInvalidTextError";
  }
}

/** A Cloud organization on the Free plan: the redact API needs a paid plan, with no free list. */
export class PiiRedactionPaidPlanRequiredError extends HandledError {
  declare readonly code: "pii_redaction_paid_plan_required";

  constructor() {
    super(
      "pii_redaction_paid_plan_required",
      "The PII redaction API needs a paid plan. Upgrade your organization in Settings, Subscription to use it.",
      { httpStatus: 402, fault: "customer" },
    );
    this.name = "PiiRedactionPaidPlanRequiredError";
  }
}

/**
 * The model answered, but its findings could not be placed on the text as sent. The same text
 * fails the same way, so this is not retryable; nothing was billed.
 */
export class PiiRedactUnplaceableAnswerError extends HandledError {
  declare readonly code: "pii_redaction_unplaceable_answer";

  constructor() {
    super(
      "pii_redaction_unplaceable_answer",
      "The PII redaction model's answer for one of the texts could not be placed on it, so the request was refused and not billed. Sending the same text again fails the same way; contact support with the request time.",
      { httpStatus: 502 },
    );
    this.name = "PiiRedactUnplaceableAnswerError";
  }
}
