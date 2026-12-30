/**
 * The access refusals: what a caller sees when a declared permission, a lite or disabled
 * membership, or an impersonated credential mint stops them. Authz raises most of them;
 * the framework raises the same classes, so there is one of each.
 */
import { HandledError, remediation } from "@langwatch/handled-error";

import type { AuthzDenialReason, OrganizationRole } from "./decision.ts";
import type { ScopeTier } from "./scope-tiers.ts";

/** The copy a denial carries: a capped seat is named, anything else names the scope. */
function permissionDeniedMessage({
  denialReason,
  scopeType,
}: {
  denialReason: AuthzDenialReason;
  scopeType: string;
}): string {
  if (denialReason === "lite-member-restricted") {
    return "This feature is not available for your account";
  }
  if (denialReason === "developer-restricted") return "This is outside your Developer seat";
  if (denialReason === "braids-kept-to-organisation-admins") {
    return "Your organisation keeps braids to its admins, so only they can create, change or remove them";
  }
  if (denialReason === "personal-project-private") return "This project is private";
  return `You do not have permission to access this ${scopeType}`;
}

/**
 * ADR-092 §2 — the one denial error. `denialReason` replaces the legacy
 * pattern of smuggling `organizationRole` out of permission checks so error
 * mappers could special-case lite members.
 */
export class PermissionDeniedError extends HandledError {
  constructor({
    permission,
    scope,
    denialReason,
    role,
  }: {
    permission: string;
    /**
     * The tier and id the check was refused at — a structural subset of authz's scope ref, so a
     * resolved scope ref passes straight in. Callers that only know the tier (a Hono route
     * holding a project id) do not have to invent the lineage a full scope ref carries.
     */
    scope: {
      type: Exclude<ScopeTier, "platform">;
      id: string;
    };
    denialReason: AuthzDenialReason;
    /** The caller's own organization role, so a client can name it; never another person's. */
    role?: OrganizationRole | null;
  }) {
    super("permission_denied", permissionDeniedMessage({ denialReason, scopeType: scope.type }), {
      httpStatus: 403,
      meta: {
        permission,
        scopeType: scope.type,
        denialReason,
        ...(role ? { role } : {}),
      },
    });
    this.name = "PermissionDeniedError";
  }

  get denialReason(): AuthzDenialReason {
    return this.meta.denialReason as AuthzDenialReason;
  }
}

/**
 * An operator acting as a member asked to mint or rotate a credential as them. No grant
 * allows it, so naming a permission to ask for would send them on an errand that cannot end.
 */
export class ImpersonationCannotMintCredentialError extends HandledError {
  declare readonly code: "impersonation_cannot_mint_credential";

  constructor() {
    super(
      "impersonation_cannot_mint_credential",
      "Keys cannot be created or rotated while impersonating.",
      {
        httpStatus: 403,
        fault: "customer",
        ...remediation("impersonation_cannot_mint_credential"),
      },
    );
    this.name = "ImpersonationCannotMintCredentialError";
  }
}

/** A named scope field had no usable id, so the client can correct its input. */
export class BlankScopeIdError extends HandledError {
  declare readonly code: "validation_error";

  constructor({ field }: { field: string }) {
    super("validation_error", "The request did not name a scope to act in.", {
      httpStatus: 400,
      fault: "customer",
      meta: { fieldErrors: { [field]: ["Required"] } },
    });
    this.name = "BlankScopeIdError";
  }
}

export class LiteMemberRestrictedError extends HandledError {
  declare readonly code: "lite_member_restricted";

  /** `permission` is the one refused, so a client offers a full seat only where one lifts it. */
  constructor(resource: string, permission?: string) {
    super("lite_member_restricted", "This feature is not available for your account", {
      meta: permission === undefined ? { resource } : { resource, permission },
      httpStatus: 401,
    });
    this.name = "LiteMemberRestrictedError";
  }
}

/**
 * A Developer seat (ADR-171) asked for something outside its personal project.
 * The seat is the reason, not a missing binding, so the way forward is another seat.
 */
export class DeveloperSeatRestrictedError extends HandledError {
  declare readonly code: "developer_seat_restricted";

  constructor(resource: string) {
    super("developer_seat_restricted", "This is outside your Developer seat", {
      meta: { resource },
      httpStatus: 401,
    });
    this.name = "DeveloperSeatRestrictedError";
  }
}

export class ProjectPermissionDeniedError extends HandledError {
  declare readonly code: "project_permission_denied";

  constructor(permission: string) {
    super("project_permission_denied", "You do not have permission to do this on this project", {
      meta: { permission },
      httpStatus: 403,
      fault: "customer",
    });
    this.name = "ProjectPermissionDeniedError";
  }
}

/**
 * The membership itself is switched off, so nothing in the organization is
 * reachable — distinct from a permission the caller merely lacks.
 */
export class MembershipDisabledError extends HandledError {
  declare readonly code: "membership_disabled";

  constructor() {
    super("membership_disabled", "Your access to this organization has been disabled", {
      httpStatus: 403,
      fault: "customer",
    });
    this.name = "MembershipDisabledError";
  }
}

/** A write was aimed at an aggregate project, which is read only (ADR-177 decision 8). */
export class AggregateProjectIsReadOnlyError extends HandledError {
  declare readonly code: "aggregate_project_is_read_only";

  constructor() {
    super(
      "aggregate_project_is_read_only",
      "This project reads traces from other projects, so no data can be added to it",
      { httpStatus: 403, fault: "customer" },
    );
    this.name = "AggregateProjectIsReadOnlyError";
  }
}
