/**
 * @vitest-environment node
 * The hourly sweep revokes elapsed system keys and then does what a single revoke does after its
 * row: forgets the cached answer and releases the key's grants and custom role.
 */
import { LANGY_SESSION_API_KEY_NAME } from "@langwatch/api-key-contract";
import type { AuthzAccessBinding, AuthzApi } from "@langwatch/authz-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { type Instant, Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import type { ApiKeyRepository } from "../../repositories/api-key.repository.ts";
import { MemoryApiKeyDatabase } from "../../repositories/memory/memory.api-key.database.ts";
import { MemoryApiKeyRepository } from "../../repositories/memory/memory.api-key.repository.ts";
import { ApiKeyGrantPolicyService } from "../api-key-grant-policy.service.ts";
import { ApiKeyLifecycleService } from "../api-key-lifecycle.service.ts";
import { ApiKeyTokenService } from "../api-key-token.service.ts";
import type { ApiKeyDependencies, ApiKeyGrantId } from "../api-key.service.ts";

const ORGANIZATION = "org_acme";
const NOW = Temporal.Instant.from("2026-06-01T12:00:00.000Z");

function harness() {
  const repository = MemoryApiKeyRepository.create({ memory: MemoryApiKeyDatabase.create() });
  const forgotten: string[] = [];
  const bindingsRevoked: string[] = [];
  const rolesDeleted: string[] = [];
  const authz = createApiFixture<AuthzApi>({
    listApiKeyBindings: async ({ organizationId, apiKeyIds }) =>
      apiKeyIds.map((apiKeyId): AuthzAccessBinding => ({
        id: `grant-${apiKeyId}`,
        organizationId,
        userId: null,
        groupId: null,
        apiKeyId,
        role: "CUSTOM",
        customRoleId: `role-${apiKeyId}`,
        scopeType: "PROJECT",
        scopeId: "project_acme",
        createdAt: new Date(0),
        user: null,
        group: null,
        apiKey: null,
        customRole: null,
      })),
    revokeBindingsWhere: async ({ where }) => {
      bindingsRevoked.push(where.apiKeyId ?? "");
      return 1;
    },
    deleteRole: async ({ roleId }) => {
      rolesDeleted.push(roleId);
      return { deleted: true } as never;
    },
  });
  const dependencies: ApiKeyDependencies & { repository: ApiKeyRepository } = {
    authz,
    grants: authz,
    organizations: createApiFixture<OrganizationApi>(),
    projects: createApiFixture<ProjectApi>(),
    bindingIds: createApiFixture<ApiKeyGrantId>(),
    legacyGrants: { mint: () => void 0 },
    tokens: ApiKeyTokenService.create("test-pepper"),
    repository,
  };
  const lifecycle = ApiKeyLifecycleService.create(
    dependencies,
    ApiKeyGrantPolicyService.create(dependencies),
    {
      forget: async ({ lookupId }) => {
        forgotten.push(lookupId);
      },
    },
  );
  const sessionKey = (label: string, expiresAt: Instant) =>
    repository.create({
      name: LANGY_SESSION_API_KEY_NAME,
      description: null,
      lookupId: `lookup-${label}`,
      hashedSecret: "hashed",
      permissionMode: "restricted",
      userId: null,
      createdByUserId: null,
      organizationId: ORGANIZATION,
      expiresAt,
      ingestSourceType: null,
      ingestionTemplateId: null,
      isSystemManaged: true,
      startsDisabled: false,
      grants: [],
    });

  return { repository, lifecycle, sessionKey, forgotten, bindingsRevoked, rolesDeleted };
}

describe("ApiKeyLifecycleService.revokeExpiredByName", () => {
  describe("given an elapsed Langy session key and one still live", () => {
    async function seeded() {
      const h = harness();
      const elapsed = await h.sessionKey("elapsed", NOW.subtract({ hours: 1 }));
      const live = await h.sessionKey("live", NOW.add({ hours: 1 }));
      return { ...h, elapsed, live };
    }

    describe("when the hourly sweep runs", () => {
      /** @scenario The hourly sweep releases the grants of the Langy session keys it retires */
      it("revokes the elapsed key, forgets its answer and releases its grants and custom role", async () => {
        const { lifecycle, repository, elapsed, live, forgotten, bindingsRevoked, rolesDeleted } =
          await seeded();

        const count = await lifecycle.revokeExpiredByName({
          name: LANGY_SESSION_API_KEY_NAME,
          now: NOW,
        });

        expect(count).toBe(1);
        expect((await repository.findById({ id: elapsed.id }))?.revokedAt).not.toBeNull();
        expect((await repository.findById({ id: live.id }))?.revokedAt).toBeNull();
        expect(forgotten).toEqual(["lookup-elapsed"]);
        expect(bindingsRevoked).toEqual([elapsed.id]);
        expect(rolesDeleted).toEqual([`role-${elapsed.id}`]);
      });

      /** @scenario The hourly sweep releases the grants of the Langy session keys it retires */
      it("releases nothing more when it runs a second time", async () => {
        const { lifecycle, bindingsRevoked } = await seeded();
        await lifecycle.revokeExpiredByName({ name: LANGY_SESSION_API_KEY_NAME, now: NOW });

        const again = await lifecycle.revokeExpiredByName({
          name: LANGY_SESSION_API_KEY_NAME,
          now: NOW,
        });

        expect(again).toBe(0);
        expect(bindingsRevoked).toHaveLength(1);
      });
    });
  });
});
