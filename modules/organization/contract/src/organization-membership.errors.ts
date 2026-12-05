import { HandledError, NotFoundError, remediation } from "@langwatch/handled-error";

import type { SignUpRefusalReason } from "./organization.ts";

export class OrganizationNotFoundForTeamError extends NotFoundError {
  declare readonly code: "organization_not_found_for_team";

  constructor(teamId: string, options: { reasons?: readonly Error[] } = {}) {
    super(
      "organization_not_found_for_team",
      { resource: "Organization for team", id: teamId },
      {
        meta: { teamId },
        ...options,
      },
    );
    this.name = "OrganizationNotFoundForTeamError";
  }
}

/** No administrator exists to approve actions. */
export class NoAdminConfiguredError extends HandledError {
  declare readonly code: "no_admin_configured";

  constructor() {
    // No `meta`: nothing renders an organization id, and `meta` is a client
    // contract rather than a place to park context. The id belongs in the log
    // line at the throw site.
    super("no_admin_configured", "Organization has no administrator", {
      httpStatus: 412,
      fault: "platform",
    });
    this.name = "NoAdminConfiguredError";
  }
}

/** The user id is not a member of the caller's organization. */
export class MemberNotFoundError extends NotFoundError {
  declare readonly code: "member_not_found";

  constructor(userId: string) {
    super(
      "member_not_found",
      { resource: "Organization member", id: userId },
      {
        meta: { userId },
      },
    );
    this.name = "MemberNotFoundError";
  }
}

/**
 * An admin tried to disable their own membership. Refused so an organization
 * cannot lock itself out through its last acting administrator; disabling
 * anyone else remains a normal, reversible operation.
 */
export class CannotDisableSelfError extends HandledError {
  declare readonly code: "cannot_disable_self";

  constructor() {
    super("cannot_disable_self", "You cannot disable your own membership", {
      httpStatus: 400,
    });
    this.name = "CannotDisableSelfError";
  }
}

/**
 * Disabling this membership would leave the organization with no active
 * administrator able to sign in and undo it; the storage guard raises this
 * on every disable path, and it maps to a stable 400.
 */
export class CannotDisableLastAdminError extends HandledError {
  declare readonly code: "cannot_disable_last_admin";

  constructor() {
    super(
      "cannot_disable_last_admin",
      "Cannot disable the last active administrator of an organization",
      { httpStatus: 400 },
    );
    this.name = "CannotDisableLastAdminError";
  }
}

/**
 * Demoting this membership would leave the organization without an
 * administrator — the same lockout the disable guard refuses — on every
 * role-change path, mapped to a stable 400.
 */
export class CannotDemoteLastAdminError extends HandledError {
  declare readonly code: "cannot_demote_last_admin";

  constructor() {
    super("cannot_demote_last_admin", "Cannot demote the last administrator of an organization", {
      httpStatus: 400,
    });
    this.name = "CannotDemoteLastAdminError";
  }
}

/**
 * Removing this membership would leave the organization without an active
 * administrator — the same lockout the disable and demote guards refuse, and
 * the only irreversible one of the three — mapped to a stable 400.
 */
export class CannotRemoveLastAdminError extends HandledError {
  declare readonly code: "cannot_remove_last_admin";

  constructor() {
    super(
      "cannot_remove_last_admin",
      "Cannot remove the last active administrator of an organization",
      { httpStatus: 400 },
    );
    this.name = "CannotRemoveLastAdminError";
  }
}

/** The removal named the caller's own membership. Same guard as disabling. */
export class CannotRemoveSelfError extends HandledError {
  declare readonly code: "cannot_remove_self";

  constructor() {
    super("cannot_remove_self", "You cannot remove yourself from the organization", {
      httpStatus: 400,
    });
    this.name = "CannotRemoveSelfError";
  }
}

/** One seat payment waits per organization; another member's is still open. */
export class SeatPaymentWaitingError extends HandledError {
  declare readonly code: "seat_payment_waiting";

  constructor() {
    super("seat_payment_waiting", "Another seat is waiting on its payment", {
      httpStatus: 409,
      ...remediation("seat_payment_waiting"),
    });
    this.name = "SeatPaymentWaitingError";
  }
}

/** No member seats available: plan limit reached, not a billing issue. */
export class MemberSeatLimitReachedError extends HandledError {
  declare readonly code: "member_seat_limit_reached";

  constructor(
    options: {
      meta?: { limitType: string; current: number; max: number };
    } = {},
  ) {
    super("member_seat_limit_reached", "The plan's member seats are all in use", {
      httpStatus: 403,
      ...(options.meta ? { meta: options.meta } : {}),
    });
    this.name = "MemberSeatLimitReachedError";
  }
}

/** A failed payment is unpaid: no new member or seat until the card is updated. */
export class MemberAdditionsHeldForPaymentError extends HandledError {
  declare readonly code: "member_additions_held_for_payment";

  constructor() {
    super(
      "member_additions_held_for_payment",
      "A payment failed. Update the card on file to add members.",
      { httpStatus: 402, fault: "customer" },
    );
    this.name = "MemberAdditionsHeldForPaymentError";
  }
}

/** Another seat change on the organization held its seat lock for the whole wait. */
export class SeatChangeBusyError extends HandledError {
  declare readonly code: "seat_change_busy";

  constructor() {
    super("seat_change_busy", "Another seat change is in progress. Try again in a moment.", {
      httpStatus: 409,
      retryable: true,
    });
    this.name = "SeatChangeBusyError";
  }
}

/**
 * The requested organization slug is already claimed on this instance.
 * Deterministic 409 on the natural key, so provisioning tools can branch on
 * it (retry with another slug, or adopt the existing organization).
 */
export class OrganizationSlugTakenError extends HandledError {
  declare readonly code: "organization_slug_taken";

  constructor(slug: string) {
    super("organization_slug_taken", "An organization with this slug already exists", {
      httpStatus: 409,
      meta: { slug },
      ...remediation("organization_slug_taken"),
    });
    this.name = "OrganizationSlugTakenError";
  }
}

/**
 * The installation restricts who may create an account and this address is
 * not admitted. One code for both restrictions: the remedy is an invitation
 * either way. The rule that refused travels as the reason.
 */
export class SignUpRestrictedError extends HandledError {
  declare readonly code: "auth_sign_up_restricted";

  constructor(detail: string) {
    super("auth_sign_up_restricted", "Accounts on this installation are created by invitation.", {
      httpStatus: 403,
      fault: "customer",
      reasons: [new Error(detail)],
    });
    this.name = "SignUpRestrictedError";
  }
}

/**
 * The address is on a disposable (throwaway) email domain and the installation
 * refuses those for a new account. The answer depends on the domain alone.
 */
export class DisposableEmailRefusedError extends HandledError {
  declare readonly code: "auth_sign_up_disposable_email";

  constructor() {
    super("auth_sign_up_disposable_email", "Please use a permanent email address.", {
      httpStatus: 403,
      fault: "customer",
    });
    this.name = "DisposableEmailRefusedError";
  }
}

/**
 * A plus address (name+tag@domain) on a domain that does not allow plus-addressed sign-ups
 * (ADR-221). The answer depends on the domain alone, like a throwaway domain's.
 */
export class PlusAddressRefusedError extends HandledError {
  declare readonly code: "auth_sign_up_plus_address";

  constructor() {
    super("auth_sign_up_plus_address", "Please use your email address without the +tag.", {
      httpStatus: 403,
      fault: "customer",
    });
    this.name = "PlusAddressRefusedError";
  }
}

/**
 * A Gmail address whose mailbox an existing account already holds (ADR-221 decision 10): Gmail
 * ignores dots and case in the name and serves googlemail.com as gmail.com. Names no account.
 */
export class GmailAliasRefusedError extends HandledError {
  declare readonly code: "auth_sign_up_gmail_alias";

  constructor() {
    super(
      "auth_sign_up_gmail_alias",
      "This Gmail address already has an account. Sign in with the address you first used.",
      { httpStatus: 403, fault: "customer" },
    );
    this.name = "GmailAliasRefusedError";
  }
}

/** The handled refusal for a sign-up verdict that said no, chosen by its reason. */
export function signUpRefusalFor({
  reason,
}: {
  reason: SignUpRefusalReason;
}):
  | SignUpRestrictedError
  | DisposableEmailRefusedError
  | PlusAddressRefusedError
  | GmailAliasRefusedError {
  if (reason === "disposable_email") return new DisposableEmailRefusedError();
  if (reason === "plus_address") return new PlusAddressRefusedError();
  if (reason === "gmail_alias") return new GmailAliasRefusedError();
  return new SignUpRestrictedError(reason);
}

/**
 * The installation runs invite-only sign-up (`SIGN_UP_MODE=invite_only`), so a
 * member joins the organizations that invited them and only an instance
 * administrator founds a new one.
 */
export class OrganizationCreationRestrictedError extends HandledError {
  declare readonly code: "organization_creation_restricted";

  constructor() {
    super(
      "organization_creation_restricted",
      "Only an instance administrator can create an organization on this installation.",
      { httpStatus: 403, fault: "customer" },
    );
    this.name = "OrganizationCreationRestrictedError";
  }
}

/** Custom role is not assignable: belongs to another org or is built-in. */
export class CustomRoleNotAssignableError extends HandledError {
  declare readonly code: "custom_role_not_assignable";

  constructor(customRoleId: string) {
    super("custom_role_not_assignable", "That custom role cannot be assigned here", {
      httpStatus: 422,
      meta: { customRoleId },
    });
    this.name = "CustomRoleNotAssignableError";
  }
}
