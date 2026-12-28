import {
  scopeOrganizationId,
  type AuthzFindPermissionsBeyondCallerInput,
} from "@langwatch/authz-contract";

import { findPermissionsBeyondHeld } from "../rules/grant-escalation.rules.ts";
import type { AuthzService } from "./authz.service.ts";

type CallerHoldingsDeps = Pick<AuthzService, "getScope" | "effectivePermissions">;

/** What a caller lacks at a scope, which a grant or key they make may not carry. */
export class AuthzCallerHoldingsService {
  static create(deps: CallerHoldingsDeps): AuthzCallerHoldingsService {
    return new AuthzCallerHoldingsService(deps);
  }

  private constructor(private readonly deps: CallerHoldingsDeps) {}

  /**
   * What of these permissions the caller does not hold at the scope (inherited from above
   * included). A scope outside the organization holds nothing, so all of them come back.
   */
  async findPermissionsBeyondCaller({
    organizationId,
    caller,
    scope,
    permissions,
  }: AuthzFindPermissionsBeyondCallerInput): Promise<string[]> {
    if (permissions.length === 0) return [];
    const ref = await this.deps.getScope({
      ...(scope.type === "project" ? { projectId: scope.id } : {}),
      ...(scope.type === "team" ? { teamId: scope.id } : {}),
      ...(scope.type === "organization" ? { organizationId: scope.id } : {}),
    });
    if (scopeOrganizationId(ref) !== organizationId) return [...new Set(permissions)];
    const held = await this.deps.effectivePermissions({ principal: caller, scope: ref });

    return findPermissionsBeyondHeld({ requested: permissions, held });
  }
}
