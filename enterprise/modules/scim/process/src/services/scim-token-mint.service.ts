import { ImpersonationCannotMintCredentialError } from "@langwatch/authorization";
// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * A SCIM token can push anyone into a directory group and so hand on that group's grants:
 * minting one is a grant door. The minter must hold everything an organization admin holds.
 */
import {
  BRAIDS_MANAGE_PERMISSION,
  GrantExceedsCallerPermissionsError,
  permissionsConferred,
  type AuthzApi,
} from "@langwatch/authz-contract";
import type { ScimTokenCaller } from "@langwatch/enterprise-scim-contract";

export class ScimTokenMintService {
  static create(authz: Pick<AuthzApi, "findPermissionsBeyondCaller">): ScimTokenMintService {
    return new ScimTokenMintService(authz);
  }

  private constructor(private readonly authz: Pick<AuthzApi, "findPermissionsBeyondCaller">) {}

  async assertMayMint({
    organizationId,
    by,
  }: {
    organizationId: string;
    by: ScimTokenCaller;
  }): Promise<void> {
    // An operator acting as a member holds no grant to issue credentials as them (F05).
    if (by.impersonatorId) {
      throw new ImpersonationCannotMintCredentialError();
    }
    const missing = await this.authz.findPermissionsBeyondCaller({
      organizationId,
      // The key a call arrived on bounds it, never its owner (as authz.module.ts rules).
      caller: by.apiKeyId ? { type: "apiKey", id: by.apiKeyId } : { type: "user", id: by.id },
      scope: { type: "organization", id: organizationId },
      // A SCIM token is a key and a key never braids (ADR-201 §2), so it confers no braids:manage.
      permissions: permissionsConferred({
        role: "ADMIN",
        scopeType: "ORGANIZATION",
        customPermissions: [],
      }).filter((permission) => permission !== BRAIDS_MANAGE_PERMISSION),
    });
    if (missing.length > 0) throw new GrantExceedsCallerPermissionsError(missing);
  }
}
