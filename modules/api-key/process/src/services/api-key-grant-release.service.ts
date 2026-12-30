/** What a revoked key leaves behind in authz: its grants, then the custom roles only it held. */
import type { AuthzApi } from "@langwatch/authz-contract";
import { createLogger } from "@langwatch/observability";

import type { StoredApiKey } from "../repositories/api-key.repository.ts";

type Grants = Pick<AuthzApi, "revokeBindingsWhere" | "deleteRole">;
type KeyRef = Pick<StoredApiKey, "id" | "organizationId">;

const logger = createLogger("langwatch:api-key:grant-release");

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

  /** Releases each revoked key's grants, one organization's read at a time; a failure is logged. */
  async releaseEach({
    keys,
    attach,
  }: {
    keys: readonly KeyRef[];
    attach: (
      keys: readonly KeyRef[],
    ) => Promise<Pick<StoredApiKey, "id" | "organizationId" | "grants">[]>;
  }): Promise<void> {
    for (const organizationId of new Set(keys.map((key) => key.organizationId))) {
      const group = keys.filter((key) => key.organizationId === organizationId);
      const held = await attach(group).catch((err: unknown) => {
        for (const key of group) {
          logger.error({ err, apiKeyId: key.id }, "a revoked key's grants could not be read");
        }
        return [];
      });
      for (const key of held) {
        try {
          await this.release({ key, callerUserId: null });
        } catch (err) {
          logger.error({ err, apiKeyId: key.id }, "a revoked key's grants could not be released");
        }
      }
    }
  }
}
