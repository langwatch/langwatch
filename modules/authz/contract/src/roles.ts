/**
 * Built-in roles declared as differences (viewer base, member = viewer +
 * additions, etc); parity-tested against legacy bags (ADR-092 §1).
 */
import {
  ALL_PERMISSIONS,
  type AuthzPermission,
  PERSONAL_PROJECTS_VIEW_PERMISSION,
  permissionSatisfiedBy,
} from "@langwatch/authorization";

import type { GrantScopeTier, TeamUserRole } from "./authz.ts";
import { bindingScopeCanGrantPermission } from "./scope.ts";

export type BuiltinRoleKey =
  | "admin"
  | "member"
  | "viewer"
  | "lite-member"
  | "demo-viewer"
  | "org-admin"
  | "org-member"
  | "platform-operator"
  | typeof BILLING_ROLE_KEY
  | typeof PROJECT_READER_ROLE_KEY;

/** The one role the PLATFORM tier accepts, granted to users only (ADR-092). */
export const PLATFORM_OPERATOR_ROLE_ID = "platform-operator" as const satisfies BuiltinRoleKey;

/**
 * The Billing role: a USER grant at ORGANIZATION scope for whoever pays. It takes no seat,
 * confers only its own bag and only on that scope (specs/licensing/billing-role.feature).
 */
export const BILLING_ROLE_KEY = "billing" as const;

/** What the Billing role carries; the matcher grants nothing else through it. */
export const BILLING_PERMISSIONS: readonly AuthzPermission[] = [
  "organization:view",
  "subscription:upgrade",
  "subscription:manage",
  "seatRequests:view",
  "seatRequests:manage",
  "members:view",
];

/** ADR-177: the role key a shared project-to-project grant carries. */
export const PROJECT_READER_ROLE_KEY = "project-reader" as const;

/**
 * ADR-177: everything a project-reader grant may do. An aggregate project reads its members'
 * traces, analytics and, since v4.15, the cost-gated analytics reads; whether a viewer sees cost
 * is still their own `cost:view`. The list is closed and the matcher test denies every other.
 */
export const PROJECT_READER_PERMISSIONS: readonly AuthzPermission[] = [
  "traces:view",
  "analytics:view",
  "cost:view",
];

const VIEWER: readonly AuthzPermission[] = [
  "project:view",
  "analytics:view",
  "traces:view",
  "annotations:view",
  "evaluations:view",
  "datasets:view",
  "workflows:view",
  "experiments:view",
  "prompts:view",
  "scenarios:view",
  "secrets:view",
  "team:view",
  "virtualKeys:view",
  "gatewayBudgets:view",
  "gatewayProviders:view",
  "routingPolicies:view",
  "gatewayGuardrails:view",
  "gatewayLogs:view",
  "gatewayUsage:view",
  "gatewayCacheRules:view",
  "gatewayA2aTargets:view",
];

const MEMBER_ADDITIONS: readonly AuthzPermission[] = [
  "project:create",
  "project:update",
  "analytics:manage",
  "cost:view",
  "traces:create",
  "traces:update",
  "traces:share",
  "annotations:manage",
  "evaluations:manage",
  "workflows:manage",
  "experiments:manage",
  "datasets:manage",
  "triggers:view",
  "triggers:manage",
  "prompts:manage",
  // A member deploys agents and evaluators as they tag prompts; a custom role can withhold it.
  "agents:deploy",
  "evaluators:deploy",
  "scenarios:manage",
  "secrets:manage",
  // Agent cache — a member runs agents, and an agent writes its own run state.
  "agentCache:view",
  "agentCache:manage",
  // LangWatch's own models through the gateway: a member's key may run them, a viewer's never.
  "models:call",
  "virtualKeys:create",
  "virtualKeys:update",
  "virtualKeys:rotate",
  // Langy — may run the assistant, not administer it.
  "langy:view",
  "langy:create",
  "langy:update",
  "langy:delete",
];

const ADMIN_ADDITIONS: readonly AuthzPermission[] = [
  // The audit log shows every member's actions, so it is an administrator's by default
  // (Alex, 2026-10-11).
  "auditLog:view",
  "project:delete",
  "project:manage",
  "team:manage",
  "virtualKeys:delete",
  "virtualKeys:manage",
  "virtualKeys:viewOtherPersonal",
  "gatewayBudgets:create",
  "gatewayBudgets:update",
  "gatewayBudgets:delete",
  "gatewayBudgets:manage",
  "gatewayProviders:update",
  "gatewayProviders:manage",
  "routingPolicies:manage",
  "gatewayGuardrails:attach",
  "gatewayGuardrails:detach",
  "gatewayGuardrails:manage",
  "gatewayCacheRules:create",
  "gatewayCacheRules:update",
  "gatewayCacheRules:delete",
  "gatewayCacheRules:manage",
  "gatewayA2aTargets:manage",
  "langy:manage",
  "featureFlags:manageExperiments",
  // The playground's completion route asks playground:view (Alex, 2026-10-06, Q97).
  "playground:view",
  // Project admins may braid out of their own project (Alex, 2026-10-21, ADR-201 §2).
  "braids:manage",
  // Archiving traces and filing GDPR erasure requests (ADR-217).
  "traces:delete",
];

/**
 * Lite member (legacy EXTERNAL org role): viewer-ish, minus every gateway
 * grant, plus cost reads and annotation create/update — leadership and support users can
 * comment but not configure. Mirrors EXTERNAL_MEMBER_PERMISSIONS.
 */
const LITE_MEMBER: readonly AuthzPermission[] = [
  "project:view",
  "analytics:view",
  // A Lite seat reads dashboards, and most of them chart cost.
  "cost:view",
  "traces:view",
  "annotations:view",
  "annotations:create",
  "annotations:update",
  "evaluations:view",
  "datasets:view",
  "workflows:view",
  "experiments:view",
  "prompts:view",
  "scenarios:view",
  "secrets:view",
  "team:view",
  // Reads who is in the organization, as every organization role does; changes nothing.
  "members:view",
];

/** Demo-project visitor: read-only product tour. Mirrors DEMO_VIEW_PERMISSIONS. */
const DEMO_VIEWER: readonly AuthzPermission[] = [
  "project:view",
  "analytics:view",
  "cost:view",
  "traces:view",
  "annotations:view",
  "datasets:view",
  "evaluations:view",
  "workflows:view",
  "experiments:view",
  "prompts:view",
  "scenarios:view",
  "playground:view",
];

const ORG_ADMIN: readonly AuthzPermission[] = [
  "organization:view",
  "organization:manage",
  "organization:delete",
  "governance:view",
  "governance:manage",
  "ingestionSources:view",
  "ingestionSources:create",
  "ingestionSources:update",
  "ingestionSources:delete",
  "ingestionSources:manage",
  "anomalyRules:view",
  "anomalyRules:create",
  "anomalyRules:update",
  "anomalyRules:delete",
  "anomalyRules:manage",
  "complianceExport:view",
  "activityMonitor:view",
  "aiTools:view",
  "aiTools:manage",
  "virtualKeys:manage",
  "virtualKeys:viewOtherPersonal",
  // Org admins run Langy at member level and administer its org surfaces.
  "langy:view",
  "langy:manage",
  "webhookEndpoints:view",
  "webhookEndpoints:manage",
  "gatewaySpend:view",
  "gatewaySpend:manage",
  "featureFlags:manageExperiments",
  // The organization's cost screen. Attached to ADMIN by default, same as
  // the rest of the governance family: an admin must be able to open the
  // screen before delegating it. authz/web derives built-in bags from this
  // one via `builtinRolePermissions`, so there is no mirror bag to keep in step.
  "governanceCost:view",
  // The organization administrator IS the IT administrator on self-hosted:
  // nobody else holds single sign-on and directory sync, and a fresh install
  // has no custom-role authoring surface to mint one. The licence gates
  // whether the capability exists; this only says who may use it (D05).
  "sso:view",
  "sso:manage",
  // The playground's completion route asks playground:view (Alex, 2026-10-06, Q97).
  "playground:view",
  "subscription:upgrade",
  "subscription:manage",
  "seatRequests:view",
  "seatRequests:manage",
  "members:view",
];

/**
 * Every organization role, Lite and Developer included, through the organization floor: the
 * person with the card may be anyone. `members:view` reads the directory, never changes it.
 */
const ORG_MEMBER: readonly AuthzPermission[] = [
  "organization:view",
  "aiTools:view",
  "subscription:upgrade",
  "members:view",
];

/** What the platform-operator role carries; no other grant confers these. */
export const PLATFORM_OPERATOR_PERMISSIONS: readonly AuthzPermission[] = [
  "ops:view",
  "ops:manage",
  "opsRead:view",
  "opsCopy:create",
  "opsSuspend:create",
  "opsBanDomain:create",
  "opsFeatureFlag:update",
  "opsPlusDomain:manage",
];

const ROLE_PERMISSION_SETS: Record<BuiltinRoleKey, ReadonlySet<string>> = {
  viewer: new Set(VIEWER),
  member: new Set([...VIEWER, ...MEMBER_ADDITIONS]),
  admin: new Set([...VIEWER, ...MEMBER_ADDITIONS, ...ADMIN_ADDITIONS]),
  "lite-member": new Set(LITE_MEMBER),
  "demo-viewer": new Set(DEMO_VIEWER),
  "org-admin": new Set(ORG_ADMIN),
  "org-member": new Set(ORG_MEMBER),
  "platform-operator": new Set(PLATFORM_OPERATOR_PERMISSIONS),
  billing: new Set(BILLING_PERMISSIONS),
  "project-reader": new Set(PROJECT_READER_PERMISSIONS),
};

export function builtinRolePermissions(role: BuiltinRoleKey): ReadonlySet<string> {
  return ROLE_PERMISSION_SETS[role];
}

/** Hierarchy-aware grant test for a built-in role. */
export function builtinRoleGrants({
  role,
  permission,
}: {
  role: BuiltinRoleKey;
  permission: string;
}): boolean {
  return permissionSatisfiedBy({
    granted: ROLE_PERMISSION_SETS[role],
    requested: permission,
  });
}

/**
 * Legacy TeamUserRole / OrganizationUserRole → built-in role key. The
 * CUSTOM team role's *fallback* bag equals viewer: a non-empty custom
 * role's own permission list is authoritative, handled before this mapping.
 */
export function roleKeyForTeamRole(role: "ADMIN" | "MEMBER" | "VIEWER" | "CUSTOM"): BuiltinRoleKey {
  switch (role) {
    case "ADMIN":
      return "admin";
    case "MEMBER":
      return "member";
    case "VIEWER":
    case "CUSTOM":
      return "viewer";
  }
}

/** Admin on the organization confers everything but the right given by name alone (ADR-272). */
const ORGANIZATION_ADMIN_PERMISSIONS = ALL_PERMISSIONS.filter(
  (permission) => permission !== PERSONAL_PROJECTS_VIEW_PERMISSION,
);

/** What a binding confers, read the way the engine's matcher reads it. */
export function permissionsConferred({
  role,
  scopeType,
  customPermissions,
}: {
  role: TeamUserRole;
  scopeType: GrantScopeTier;
  customPermissions: readonly string[];
}): readonly string[] {
  return listedPermissions({ role, scopeType, customPermissions }).filter((permission) =>
    // The platform fence: no binding confers `ops:*`, whatever its role lists.
    bindingScopeCanGrantPermission({ scopeType: "ORGANIZATION", permission }),
  );
}

function listedPermissions({
  role,
  scopeType,
  customPermissions,
}: {
  role: TeamUserRole;
  scopeType: GrantScopeTier;
  customPermissions: readonly string[];
}): readonly string[] {
  if (role === "CUSTOM") return customPermissions;
  if (scopeType === "ORGANIZATION") {
    return role === "ADMIN"
      ? ORGANIZATION_ADMIN_PERMISSIONS
      : [...builtinRolePermissions("org-member")];
  }

  return [...builtinRolePermissions(roleKeyForTeamRole(role))];
}
