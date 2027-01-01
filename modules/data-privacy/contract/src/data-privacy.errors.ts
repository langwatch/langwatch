import { HandledError, remediation } from "@langwatch/handled-error";

import { PII_CHECK_REFUSAL_TEXTS, type PiiCheckRefusal } from "./data-privacy.pii-financing.ts";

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
      "That privacy scope belongs to a different organization.",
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

/** On Cloud, a rule save adds or changes `pii.readAround`, which only staff set (ADR-278). */
export class ReadAroundStaffOnlyError extends HandledError {
  declare readonly code: "data_privacy_read_around_staff_only";

  constructor() {
    super(
      "data_privacy_read_around_staff_only",
      "LangWatch sets the patterns deep detection reads around; a rule may keep them or drop them.",
      { httpStatus: 403 },
    );
    this.name = "ReadAroundStaffOnlyError";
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

/** A public PII call before any organization admin accepted the PII Redaction 1 price. */
export class PiiPriceNotAcceptedError extends HandledError {
  declare readonly code: "pii_price_not_accepted";

  constructor() {
    super(
      "pii_price_not_accepted",
      "An organization admin must accept the PII Redaction 1 price before PII calls run.",
      { httpStatus: 403 },
    );
    this.name = "PiiPriceNotAcceptedError";
  }
}

/** A public PII call nobody pays for once credits are released (ADR-250); nothing was charged. */
export class PiiCreditsRequiredError extends HandledError {
  declare readonly code: "pii_credits_required";

  constructor() {
    super(
      "pii_credits_required",
      "PII calls for this organization need prepaid credits; nothing was charged.",
      { httpStatus: 402 },
    );
    this.name = "PiiCreditsRequiredError";
  }
}

/**
 * A public PII call with no payer: LangWatch pays for the organization's traces only, or its plan
 * cannot be charged (pii-checks-need-a-payer.feature). `meta.reason` says which.
 */
export class PiiChecksNotPaidError extends HandledError {
  declare readonly code: "pii_checks_not_paid";

  constructor({ reason }: { reason: PiiCheckRefusal }) {
    super("pii_checks_not_paid", PII_CHECK_REFUSAL_TEXTS[reason], {
      httpStatus: 402,
      meta: { reason },
    });
    this.name = "PiiChecksNotPaidError";
  }
}

/** The price for PII checks is not accepted, which only an organization admin does, in the app. */
export class PiiChecksPriceAdminOnlyError extends HandledError {
  declare readonly code: "pii_checks_price_admin_only";

  constructor() {
    super(
      "pii_checks_price_admin_only",
      "The price of PII checks is not accepted yet. An organization admin accepts it in the app, where a PII check is switched on.",
      {
        httpStatus: 403,
        meta: { requiredPermission: "organization:manage" },
        ...remediation("pii_checks_price_admin_only"),
      },
    );
    this.name = "PiiChecksPriceAdminOnlyError";
  }
}

/** Whether the price for PII checks is accepted could not be read; nothing was changed. */
export class PiiCheckTermsUnreadError extends HandledError {
  declare readonly code: "pii_check_terms_unread";

  constructor({ cause }: { cause: unknown }) {
    super(
      "pii_check_terms_unread",
      "Whether the price of PII checks is accepted could not be read. Try again.",
      {
        httpStatus: 503,
        fault: "platform",
        retryable: true,
        reasons: cause instanceof Error ? [cause] : [],
      },
    );
    this.name = "PiiCheckTermsUnreadError";
  }
}

/** Staff cannot keep PII checks free once an organization admin accepted a price for them. */
export class PiiChecksPriceAlreadyAcceptedError extends HandledError {
  declare readonly code: "pii_checks_price_already_accepted";

  constructor() {
    super(
      "pii_checks_price_already_accepted",
      "An organization admin already accepted the price for PII checks; nothing was changed.",
      { httpStatus: 409 },
    );
    this.name = "PiiChecksPriceAlreadyAcceptedError";
  }
}

/**
 * An acceptance of the price that no bill could charge (pii-model-financing.feature). Nothing was
 * changed: LangWatch keeps paying, up to its monthly cap.
 */
export class PiiFinancingNotChargeableError extends HandledError {
  declare readonly code: "pii_financing_not_chargeable";

  constructor() {
    super(
      "pii_financing_not_chargeable",
      "PII redaction cannot be charged on this organization's plan yet; nothing was changed.",
      { httpStatus: 409, ...remediation("pii_financing_not_chargeable") },
    );
    this.name = "PiiFinancingNotChargeableError";
  }
}

/**
 * A PII change on an organization whose PII model LangWatch pays for, saved without an admin
 * accepting to pay for it from now on (pii-model-financing.feature). Nothing was changed.
 */
export class PiiFinancingAcceptanceRequiredError extends HandledError {
  declare readonly code: "pii_financing_acceptance_required";

  constructor() {
    super(
      "pii_financing_acceptance_required",
      "An organization admin must accept paying for PII redaction before these PII settings change.",
      { httpStatus: 409, ...remediation("pii_financing_acceptance_required") },
    );
    this.name = "PiiFinancingAcceptanceRequiredError";
  }
}

/**
 * A rule that starts hiding names or places on LangWatch Cloud before an organization admin
 * accepted the price (pii-names-need-price.feature). Nothing was changed.
 */
export class PiiNamesPriceNotAcceptedError extends HandledError {
  declare readonly code: "pii_names_price_not_accepted";

  constructor() {
    super(
      "pii_names_price_not_accepted",
      "Hiding names and places needs an accepted price. Ask an organization admin to accept it in Settings, Data privacy.",
      { httpStatus: 409, ...remediation("pii_names_price_not_accepted") },
    );
    this.name = "PiiNamesPriceNotAcceptedError";
  }
}

/**
 * The same write in an organization that cannot pay: no credits and no monthly bill, or a free plan
 * where the model is not offered. Existing rules are never refused, and nothing was changed.
 */
export class PiiNamesPaymentRequiredError extends HandledError {
  declare readonly code: "pii_names_payment_required";

  constructor({ reason }: { reason: "no_credits" | "free_plan" }) {
    super(
      "pii_names_payment_required",
      reason === "no_credits"
        ? "Hiding names and places needs credits or a paid plan. Ask an organization admin to add credits or upgrade in Settings, Plan & billing."
        : "Hiding names and places needs a paid plan. Ask an organization admin to upgrade in Settings, Plan & billing.",
      { httpStatus: 409, meta: { reason }, ...remediation("pii_names_payment_required") },
    );
    this.name = "PiiNamesPaymentRequiredError";
  }
}

/**
 * The same write self-hosted, where an Enterprise license takes the place of the price. Never
 * thrown while a rule of the organization hides names, and nothing was changed.
 */
export class PiiNamesLicenseRequiredError extends HandledError {
  declare readonly code: "pii_names_license_required";

  constructor() {
    super(
      "pii_names_license_required",
      "Hiding names and places needs an Enterprise license. The PII rule was not changed.",
      { httpStatus: 402, fault: "customer", ...remediation("pii_names_license_required") },
    );
    this.name = "PiiNamesLicenseRequiredError";
  }
}

/** The PII model gave no usable answer, failed or is off; nothing was charged, so a retry may. */
export class PiiModelUnansweredError extends HandledError {
  declare readonly code: "hosted_service_unavailable";

  constructor(
    message = "The PII model answered no redacted text; retry the call.",
    { retryable = false }: { retryable?: boolean } = {},
  ) {
    super("hosted_service_unavailable", message, {
      httpStatus: 503,
      fault: "provider",
      retryable,
    });
    this.name = "PiiModelUnansweredError";
  }
}

/**
 * The PII evaluator and guardrail run on the PII model (ADR-213), which needs a paid plan on
 * Cloud and the Enterprise licence self-hosted. The organization can act: upgrade.
 */
export class PiiModelPlanRequiredError extends HandledError {
  declare readonly code: "pii_model_plan_required";

  constructor({ selfHosted }: { selfHosted: boolean }) {
    super(
      "pii_model_plan_required",
      selfHosted
        ? "PII detection needs an Enterprise licence."
        : "PII detection needs a paid plan.",
      {
        httpStatus: 402,
        fault: "customer",
        meta: { selfHosted },
        ...remediation("pii_model_plan_required"),
      },
    );
    this.name = "PiiModelPlanRequiredError";
  }
}

/**
 * An evaluator, guardrail or API text over the PII model's limit (`PII_MODEL_MAX_TEXT_CHARACTERS`).
 * The caller can act: send a shorter text.
 */
export class PiiTextTooLongError extends HandledError {
  declare readonly code: "pii_text_too_long";

  constructor({ maxCharacters }: { maxCharacters: number }) {
    super(
      "pii_text_too_long",
      `PII detection takes at most ${maxCharacters.toLocaleString("en-US")} characters per text.`,
      { httpStatus: 413, fault: "customer", ...remediation("pii_text_too_long") },
    );
    this.name = "PiiTextTooLongError";
  }
}

/**
 * A model scope written to a rule whose own level is not Strict or Custom, to no rule, or to a
 * rule the project's policy never reads (a personal-only rule of a project that is not personal).
 */
export class PiiModelScopeNeedsStrictError extends HandledError {
  declare readonly code: "data_privacy_pii_model_scope_needs_strict";

  constructor({ scopeType, personalOnly }: { scopeType: string; personalOnly: boolean }) {
    super(
      "data_privacy_pii_model_scope_needs_strict",
      `The ${scopeType.toLowerCase()} rule sets no Strict or Custom PII level for this project.`,
      { httpStatus: 422, fault: "customer", meta: { scopeType, personalOnly } },
    );
    this.name = "PiiModelScopeNeedsStrictError";
  }
}
