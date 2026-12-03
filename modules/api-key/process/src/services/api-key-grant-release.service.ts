/** What a revoked key leaves behind in authz: its grants, then the custom roles only it held. */
import type { AuthzApi } from "@langwatch/authz-contract";
import { createLogger } from "@langwatch/observability";

import type { ApiKeyRow, StoredApiKey } from "../repositories/api-key.repository.ts";
import { ApiKeyGrantsService } from "./api-key-grants.service.ts";

const logger = createLogger("langwatch:api-key:grant-release");

type Grants = Pick<
  AuthzApi,
  "revokeBindingsWhere" | "deleteRole" | "listApiKeyBindings" | "listScopeBindings"
>;

export class ApiKeyGrantReleaseService {
  private readonly bindings: ApiKeyGrantsService;

  private constructor(private readonly grants: Grants) {
    this.bindings = ApiKeyGrantsService.create({ authz: grants });
  }

  static create({ grants }: { grants: Grants }): ApiKeyGrantReleaseService {
    return new ApiKeyGrantReleaseService(grants);
  }

  /**
   * Releases the grants of keys already revoked, one organization's read at a time. A failed read
   * or release is logged per key and the rest go on: the keys are refused either way. Answers how
   * many held grants and which keys failed; a dry run only counts them.
   */
  async releaseRevoked({
    keys,
    dryRun = false,
  }: {
    keys: readonly Pick<ApiKeyRow, "id" | "organizationId">[];
    dryRun?: boolean;
  }): Promise<{ holdingGrants: number; failedKeyIds: string[] }> {
    let holdingGrants = 0;
    const failedKeyIds: string[] = [];
    for (const organizationId of new Set(keys.map((key) => key.organizationId))) {
      const group = keys.filter((key) => key.organizationId === organizationId);
      let attached: Pick<StoredApiKey, "id" | "organizationId" | "grants">[];
      try {
        attached = await this.bindings.attach(group);
      } catch (err) {
        for (const key of group) {
          logger.error({ err, apiKeyId: key.id }, "a revoked key's grants could not be read");
          failedKeyIds.push(key.id);
        }
        continue;
      }
      const holding = attached.filter((key) => key.grants.length > 0);
      holdingGrants += holding.length;
      if (dryRun) continue;
      for (const key of holding) {
        try {
          // The delete is durable once sent. Waiting up to 10 s per role to read it back would
          // make a page of keys outlast the background step's deadline.
          await this.release({ key, callerUserId: null, awaitProjection: false });
        } catch (err) {
          logger.error({ err, apiKeyId: key.id }, "a revoked key's grants could not be released");
          failedKeyIds.push(key.id);
        }
      }
    }
    return { holdingGrants, failedKeyIds };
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
    const customRoleIds = [
      ...new Set(
        key.grants.flatMap((binding) => (binding.customRoleId ? [binding.customRoleId] : [])),
      ),
    ];
    // Roles before bindings: a failure part-way leaves a binding naming the role, so a retry that
    // reads the key's grants again finds the role too.
    for (const roleId of customRoleIds) {
      await this.grants.deleteRole({
        organizationId: key.organizationId,
        roleId,
        actor,
        awaitProjection,
      });
    }
    await this.grants.revokeBindingsWhere({
      organizationId: key.organizationId,
      where: { apiKeyId: key.id },
      actor,
      reason: "api key revoked",
    });
  }
}
