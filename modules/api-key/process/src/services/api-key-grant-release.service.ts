/** What a revoked key leaves behind in authz: its grants, then the custom roles only it held. */
import type { AuthzApi } from "@langwatch/authz-contract";

import type { StoredApiKey } from "../repositories/api-key.repository.ts";

type Grants = Pick<AuthzApi, "revokeBindingsWhere" | "deleteRole">;

export class ApiKeyGrantReleaseService {
  private constructor(private readonly grants: Grants) {}

  static create({ grants }: { grants: Grants }): ApiKeyGrantReleaseService {
    return new ApiKeyGrantReleaseService(grants);
  }

  async release({
    key,
    callerUserId,
    awaitProjection,
  }: {
    key: Pick<StoredApiKey, "id" | "organizationId" | "grants">;
    callerUserId: string | null | undefined;
    awaitProjection?: boolean | undefined;
  }): Promise<void> {
    const actor = callerUserId
      ? { type: "user" as const, id: callerUserId }
      : { type: "system" as const, id: null };
    await this.grants.revokeBindingsWhere({
      organizationId: key.organizationId,
      where: { apiKeyId: key.id },
      actor,
      reason: "api key revoked",
    });
    const customRoleIds = [
      ...new Set(
        key.grants.flatMap((binding) => (binding.customRoleId ? [binding.customRoleId] : [])),
      ),
    ];
    for (const roleId of customRoleIds) {
      await this.grants.deleteRole({
        organizationId: key.organizationId,
        roleId,
        actor,
        awaitProjection,
      });
    }
  }
}
