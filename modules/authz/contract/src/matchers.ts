/**
 * Grant rules: does a binding/legacy row/resource grant carry the requested
 * permission? Walk decides which to consult and order (ADR-092 §2).
 */
import { PERSONAL_PROJECTS_VIEW_PERMISSION, permissionSatisfiedBy } from "@langwatch/authorization";

import type { AuthzScopeRef, CollectedBinding, CollectedGrants, ResourceGrant } from "./authz.ts";
import { BILLING_ROLE_KEY, builtinRoleGrants, PROJECT_READER_ROLE_KEY } from "./roles.ts";
import { audienceMatches, bindingScopeCanGrantPermission } from "./scope.ts";

export const BRAIDS_MANAGE_PERMISSION = "braids:manage";

/**
 * ADR-171: a Developer holds its personal team and nothing shared. An
 * ORGANIZATION-scoped binding reaches every project and a group binding
 * whatever the group maps to, so neither grants a Developer anything.
 */
function developerSeatExcludes({
  binding,
  grants,
}: {
  binding: Pick<CollectedBinding, "scopeType" | "viaGroupId">;
  grants: CollectedGrants;
}): boolean {
  if (grants.organizationRole !== "DEVELOPER") return false;
  return binding.scopeType === "ORGANIZATION" || Boolean(binding.viaGroupId);
}

/**
 * A Lite seat holds at most a Lite Member's permissions however the grant arrives (a direct
 * custom role too), and nothing organization-wide through a group. Read at every collect, so
 * the cap lifts once the person holds a full seat (seat-limit-at-provisioning.feature).
 */
function liteSeatWithholds({
  binding,
  grants,
  permission,
}: {
  binding: Pick<CollectedBinding, "scopeType" | "viaGroupId">;
  grants: Pick<CollectedGrants, "organizationRole">;
  permission: string;
}): boolean {
  if (grants.organizationRole !== "EXTERNAL") return false;
  if (binding.viaGroupId && binding.scopeType === "ORGANIZATION") return true;
  return !builtinRoleGrants({ role: "lite-member", permission });
}

/** Whether the seat holds this binding below the permissions it lists: shown as capped. */
export function seatCapsBinding({
  binding,
  organizationRole,
  permissions,
}: {
  binding: Pick<CollectedBinding, "scopeType" | "viaGroupId">;
  organizationRole: CollectedGrants["organizationRole"];
  permissions: readonly string[];
}): boolean {
  return permissions.some((permission) =>
    liteSeatWithholds({ binding, grants: { organizationRole }, permission }),
  );
}

/**
 * ADR-201 §2: a key never braids, at any tier, as no binding confers a platform permission; and
 * while the organisation keeps braids to its admins, only an organisation-wide binding does.
 */
function braidsWithheld({
  binding,
  grants,
  permission,
}: {
  binding: Pick<CollectedBinding, "scopeType">;
  grants: CollectedGrants;
  permission: string;
}): boolean {
  if (permission !== BRAIDS_MANAGE_PERMISSION) return false;
  if (grants.principal.type === "apiKey") return true;
  return grants.braidsOrganizationAdminsOnly === true && binding.scopeType !== "ORGANIZATION";
}

/** A custom role grants exactly its own permissions; an unknown or empty one grants nothing. */
function customRoleGrants({
  roleKey,
  grants,
  permission,
}: {
  roleKey: string;
  grants: CollectedGrants;
  permission: string;
}): boolean {
  const customRoleId = roleKey.slice("custom:".length);
  if (customRoleId.length === 0) return false;
  const customPermissions = grants.customRolePermissions.get(customRoleId);
  if (!customPermissions || customPermissions.length === 0) return false;
  return permissionSatisfiedBy({ granted: new Set(customPermissions), requested: permission });
}

/**
 * ADR-272: the right to look inside personal projects is given to a person by name. Only a custom
 * role held directly, on the whole organization, confers it: never Admin, a group or a key.
 */
function personalProjectsViewWithheld({
  binding,
  grants,
  permission,
}: {
  binding: Pick<CollectedBinding, "roleKey" | "scopeType" | "viaGroupId">;
  grants: CollectedGrants;
  permission: string;
}): boolean {
  if (permission !== PERSONAL_PROJECTS_VIEW_PERMISSION) return false;
  return (
    !binding.roleKey.startsWith("custom:") ||
    binding.scopeType !== "ORGANIZATION" ||
    Boolean(binding.viaGroupId) ||
    grants.principal.type !== "user"
  );
}

/** Billing holds only on the organization, for a user granted it directly, and only its bag. */
function billingBindingGrants({
  binding,
  grants,
  permission,
}: {
  binding: Pick<CollectedBinding, "scopeType" | "viaGroupId">;
  grants: CollectedGrants;
  permission: string;
}): boolean {
  return (
    binding.scopeType === "ORGANIZATION" &&
    !binding.viaGroupId &&
    grants.principal.type === "user" &&
    builtinRoleGrants({ role: BILLING_ROLE_KEY, permission })
  );
}

export function bindingGrants({
  binding,
  grants,
  permission,
}: {
  binding: Pick<CollectedBinding, "roleKey" | "scopeType" | "viaGroupId" | "conditioned">;
  grants: CollectedGrants;
  permission: string;
}): boolean {
  // ADR-201 v1.10: a conditioned grant narrows a proof, never answers yes/no.
  if (binding.conditioned !== undefined && binding.conditioned !== false) return false;
  // ADR-021 fence: a team/project binding never grants an org-exclusive
  // permission, even through a custom role that lists it.
  if (
    !bindingScopeCanGrantPermission({
      scopeType: binding.scopeType,
      permission,
    })
  ) {
    return false;
  }

  if (braidsWithheld({ binding, grants, permission })) return false;
  // Billing takes no seat, so neither seat cap reads it.
  if (binding.roleKey === BILLING_ROLE_KEY)
    return billingBindingGrants({ binding, grants, permission });

  if (developerSeatExcludes({ binding, grants })) return false;
  if (liteSeatWithholds({ binding, grants, permission })) return false;
  if (personalProjectsViewWithheld({ binding, grants, permission })) return false;

  const { roleKey } = binding;
  // A custom key is authoritative, including grants imported beside a legacy
  // built-in role. Missing or empty role facts never restore that old role.
  if (roleKey.startsWith("custom:")) return customRoleGrants({ roleKey, grants, permission });

  // ADR-177: a shared project-to-project read, placed on a PROJECT scope only.
  // No organisation role or EXTERNAL cap widens or narrows it: the principal
  // is a project, which has neither.
  if (roleKey === PROJECT_READER_ROLE_KEY) {
    return (
      binding.scopeType === "PROJECT" &&
      builtinRoleGrants({ role: PROJECT_READER_ROLE_KEY, permission })
    );
  }

  if (roleKey !== "admin" && roleKey !== "member" && roleKey !== "viewer") {
    return false;
  }

  if (binding.scopeType === "ORGANIZATION") {
    return organizationBindingGrants({ roleKey, grants, permission });
  }

  // EXTERNAL membership holds a built-in team/project grant as the lite-member bag.
  if (grants.organizationRole === "EXTERNAL") {
    return builtinRoleGrants({ role: "lite-member", permission });
  }

  return builtinRoleGrants({ role: roleKey, permission });
}

/**
 * Organization grants retain their existing scope-specific meaning:
 * admin covers everything but the right withheld above (ADR-272); member and viewer carry the
 * organization floor.
 */
function organizationBindingGrants({
  roleKey,
  grants,
  permission,
}: {
  roleKey: "admin" | "member" | "viewer";
  grants: CollectedGrants;
  permission: string;
}): boolean {
  if (grants.organizationRole === "EXTERNAL") return false;
  if (roleKey === "admin") return true;
  return builtinRoleGrants({ role: "org-member", permission });
}

/**
 * Resource grants with least-redacting audience win; only path for anonymous
 * principals (ADR-092 §8). Deterministic: not dependent on database row order.
 */
export function findResourceGrant({
  scope,
  resourceGrants,
  grants,
  permission,
}: {
  scope: Extract<AuthzScopeRef, { type: "resource" }>;
  resourceGrants: readonly ResourceGrant[];
  grants: CollectedGrants;
  permission: string;
}): ResourceGrant | undefined {
  const links = [{ kind: scope.kind, id: scope.id }, ...(scope.parents ?? [])];
  const matched = resourceGrants.filter(
    (grant) =>
      grant.projectId === scope.projectId &&
      links.some((link) => link.kind === grant.kind && link.id === grant.id) &&
      permissionSatisfiedBy({
        granted: new Set([grant.permission]),
        requested: permission,
      }) &&
      audienceMatches({ audience: grant.audience, grants }),
  );
  return matched.find((grant) => grant.audience.kind !== "anyone") ?? matched[0];
}
