import type { AuthzPermission } from "@langwatch/authorization";

import type { CollectedGrants } from "./authz.ts";
import { bindingGrants } from "./matchers.ts";
import { bindingScopeCanGrantPermission } from "./scope.ts";

const RUNNING_PERMISSIONS = [
  "team:view",
  "team:manage",
  "project:update",
  "project:manage",
  "auditLog:view",
  "virtualKeys:view",
  "virtualKeys:viewOtherPersonal",
  "virtualKeys:rotate",
  "virtualKeys:delete",
  "virtualKeys:update",
  "gatewayBudgets:view",
  "gatewayBudgets:create",
  "gatewayBudgets:update",
  "gatewayBudgets:delete",
  "gatewayBudgets:manage",
  "gatewayUsage:view",
  "traces:create",
  "traces:delete",
] as const satisfies readonly AuthzPermission[];

/**
 * What a grant still confers on another person's personal project: running it, never reading it. A
 * route that asks one of these and answers with content must ask a content permission as well.
 */
export const PERSONAL_PROJECT_KEPT_PERMISSIONS: ReadonlySet<string> = new Set(RUNNING_PERMISSIONS);

/** Whether grants alone decide this permission on a personal project, whoever owns it. */
export function isKeptOnPersonalProject(permission: string): boolean {
  return PERSONAL_PROJECT_KEPT_PERMISSIONS.has(permission) || onlyOrganizationConfers(permission);
}

/** About the organization, not the workspace: no grant on the workspace could stand in for it. */
function onlyOrganizationConfers(permission: string): boolean {
  return !bindingScopeCanGrantPermission({ scopeType: "PROJECT", permission });
}

/** The Admin role, or `organization:manage` on the organization by any grant, group ones too. */
export function countsAsOrganizationAdmin(grants: CollectedGrants): boolean {
  if (grants.organizationRole === "ADMIN") return true;
  return grants.bindings.some(
    (binding) =>
      binding.scopeType === "ORGANIZATION" &&
      binding.scopeId === grants.organizationId &&
      bindingGrants({ binding, grants, permission: "organization:manage" }),
  );
}
