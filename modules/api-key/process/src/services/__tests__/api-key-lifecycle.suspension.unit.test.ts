/**
 * @vitest-environment node
 * Suspending a person (ADR-209) revokes their own keys everywhere and every key of the
 * organizations only they belong to, forgets each cached answer, and changes nothing twice.
 */
import type { AuthzAccessBinding, AuthzApi } from "@langwatch/authz-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowEpochMs } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import type { ApiKeyRepository } from "../../repositories/api-key.repository.ts";
import { MemoryApiKeyDatabase } from "../../repositories/memory/memory.api-key.database.ts";
import { MemoryApiKeyRepository } from "../../repositories/memory/memory.api-key.repository.ts";
import { ApiKeyGrantPolicyService } from "../api-key-grant-policy.service.ts";
import { ApiKeyLifecycleService } from "../api-key-lifecycle.service.ts";
import { ApiKeyTokenService } from "../api-key-token.service.ts";
import type { ApiKeyDependencies, ApiKeyGrantId } from "../api-key.service.ts";

const SUSPENDED = "user_suspended";
const OTHER = "user_other";
const OWN_ORG = "org_own";
const SHARED_ORG = "org_shared";
const ELSEWHERE_ORG = "org_elsewhere";

function harness({ unreadableOrganizationId }: { unreadableOrganizationId?: string } = {}) {
  const repository = MemoryApiKeyRepository.create({ memory: MemoryApiKeyDatabase.create() });
  const forgotten: { lookupId: string; revoked: boolean }[] = [];
  const bindingsRevoked: { organizationId: string; apiKeyId: string | undefined }[] = [];
  const rolesDeleted: string[] = [];
  const authz = createApiFixture<AuthzApi>({
    listApiKeyBindings: async ({ organizationId, apiKeyIds }) => {
      if (organizationId === unreadableOrganizationId) throw new Error("authz unavailable");
      return apiKeyIds.map((apiKeyId): AuthzAccessBinding => ({
        id: `grant-${apiKeyId}`,
        organizationId,
        userId: null,
        groupId: null,
        apiKeyId,
        role: "CUSTOM",
        customRoleId: `role-${apiKeyId}`,
        scopeType: "ORGANIZATION",
        scopeId: organizationId,
        createdAt: new Date(0),
        user: null,
        group: null,
        apiKey: null,
        customRole: null,
      }));
    },
    revokeBindingsWhere: async ({ organizationId, where }) => {
      bindingsRevoked.push({ organizationId, apiKeyId: where.apiKeyId ?? void 0 });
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
      forget: async (input) => {
        forgotten.push(input);
      },
    },
  );
  const key = (
    name: string,
    organizationId: string,
    userId: string | null,
    { startsDisabled = false }: { startsDisabled?: boolean } = {},
  ) =>
    repository.create({
      name,
      description: null,
      lookupId: `lookup-${name}`,
      hashedSecret: "hashed",
      permissionMode: "all",
      userId,
      createdByUserId: userId,
      organizationId,
      expiresAt: null,
      ingestSourceType: null,
      ingestionTemplateId: null,
      startsDisabled,
      grants: [],
    });

  return { repository, lifecycle, key, forgotten, bindingsRevoked, rolesDeleted };
}

describe("ApiKeyLifecycleService.revokeForSuspension", () => {
  describe("given the person's keys, their sole-member organization's keys and someone else's", () => {
    async function seeded(options: Parameters<typeof harness>[0] = {}) {
      const h = harness(options);
      const keys = {
        ownInShared: await h.key("own-in-shared", SHARED_ORG, SUSPENDED),
        ownInOwn: await h.key("own-in-own", OWN_ORG, SUSPENDED),
        serviceInOwn: await h.key("service-in-own", OWN_ORG, null),
        otherInShared: await h.key("other-in-shared", SHARED_ORG, OTHER),
        otherElsewhere: await h.key("other-elsewhere", ELSEWHERE_ORG, OTHER),
      };
      return { ...h, keys };
    }

    describe("when the person is suspended", () => {
      /** @scenario "A suspension revokes the person's keys and their sole-member organizations' keys" */
      it("revokes their keys in every organization and every key of the organizations named, cause suspended", async () => {
        const { lifecycle, repository, keys } = await seeded();

        const answer = await lifecycle.revokeForSuspension({
          userId: SUSPENDED,
          organizationIds: [OWN_ORG],
        });

        expect(answer).toEqual({ revoked: 3 });
        for (const revoked of [keys.ownInShared, keys.ownInOwn, keys.serviceInOwn]) {
          const row = await repository.findById({ id: revoked.id });
          expect(row?.revokedAt).not.toBeNull();
          expect(row?.revocationCause).toBe("suspended");
        }
      });

      /** @scenario "A suspension revokes the person's keys and their sole-member organizations' keys" */
      it("leaves a key of another person in an organization not named untouched", async () => {
        const { lifecycle, repository, keys } = await seeded();

        await lifecycle.revokeForSuspension({ userId: SUSPENDED, organizationIds: [OWN_ORG] });

        for (const kept of [keys.otherInShared, keys.otherElsewhere]) {
          const row = await repository.findById({ id: kept.id });
          expect(row?.revokedAt).toBeNull();
          expect(row?.revocationCause).toBeNull();
        }
      });

      /** @scenario "A suspension revokes the person's keys and their sole-member organizations' keys" */
      it("forgets each revoked key's cached answer and releases its grants", async () => {
        const { lifecycle, keys, forgotten, bindingsRevoked, rolesDeleted } = await seeded();

        await lifecycle.revokeForSuspension({ userId: SUSPENDED, organizationIds: [OWN_ORG] });

        expect(forgotten).toEqual(
          expect.arrayContaining([
            { lookupId: "lookup-own-in-shared", revoked: true },
            { lookupId: "lookup-own-in-own", revoked: true },
            { lookupId: "lookup-service-in-own", revoked: true },
          ]),
        );
        expect(forgotten).toHaveLength(3);
        expect(bindingsRevoked).toEqual(
          expect.arrayContaining([
            { organizationId: SHARED_ORG, apiKeyId: keys.ownInShared.id },
            { organizationId: OWN_ORG, apiKeyId: keys.ownInOwn.id },
            { organizationId: OWN_ORG, apiKeyId: keys.serviceInOwn.id },
          ]),
        );
        expect(rolesDeleted).toHaveLength(3);
      });
    });

    describe("when one organization's grants cannot be read", () => {
      /** @scenario "A suspension revokes the person's keys and their sole-member organizations' keys" */
      it("still releases the keys of every other organization", async () => {
        const { lifecycle, keys, bindingsRevoked } = await seeded({
          unreadableOrganizationId: SHARED_ORG,
        });

        const answer = await lifecycle.revokeForSuspension({
          userId: SUSPENDED,
          organizationIds: [OWN_ORG],
        });

        expect(answer).toEqual({ revoked: 3 });
        expect(bindingsRevoked).toEqual([
          { organizationId: OWN_ORG, apiKeyId: keys.ownInOwn.id },
          { organizationId: OWN_ORG, apiKeyId: keys.serviceInOwn.id },
        ]);
      });
    });

    describe("when the suspension runs a second time", () => {
      /** @scenario "Revoking for a suspension twice changes nothing more" */
      it("answers 0 and forgets nothing more", async () => {
        const { lifecycle, forgotten } = await seeded();
        await lifecycle.revokeForSuspension({ userId: SUSPENDED, organizationIds: [OWN_ORG] });

        const again = await lifecycle.revokeForSuspension({
          userId: SUSPENDED,
          organizationIds: [OWN_ORG],
        });

        expect(again).toEqual({ revoked: 0 });
        expect(forgotten).toHaveLength(3);
      });
    });

    describe("when a key was already revoked for another cause", () => {
      /** @scenario "Revoking for a suspension twice changes nothing more" */
      it("keeps its first cause and does not count it", async () => {
        const { lifecycle, repository, keys } = await seeded();
        await repository.revoke({ id: keys.ownInOwn.id, organizationId: OWN_ORG, cause: "user" });

        const answer = await lifecycle.revokeForSuspension({
          userId: SUSPENDED,
          organizationIds: [OWN_ORG],
        });

        expect(answer).toEqual({ revoked: 2 });
        const row = await repository.findById({ id: keys.ownInOwn.id });
        expect(row?.revocationCause).toBe("user");
      });
    });
  });

  describe("given a key of the person's own organization written and waiting to be activated", () => {
    /** @scenario "A key being created as the suspension runs is never activated" */
    it("refuses its activation after the suspension, and does not count it", async () => {
      const { lifecycle, repository, key } = harness();
      const pending = await key("pending-in-own", OWN_ORG, null, { startsDisabled: true });

      const answer = await lifecycle.revokeForSuspension({
        userId: SUSPENDED,
        organizationIds: [OWN_ORG],
      });

      expect(answer).toEqual({ revoked: 0 });
      await expect(
        repository.activate({ id: pending.id, organizationId: pending.organizationId }),
      ).rejects.toMatchObject({
        code: "api_key_already_revoked",
      });
      const row = await repository.findById({ id: pending.id });
      expect(row?.revokedAt).not.toBeNull();
    });
  });
});

describe("given a key written to wait for its activation more than a day ago", () => {
  /** @scenario "A key left waiting longer than a day is never activated" */
  it("refuses its activation", async () => {
    const memory = MemoryApiKeyDatabase.create();
    const repository = MemoryApiKeyRepository.create({ memory });
    const pending = await repository.create({
      name: "stale",
      description: null,
      lookupId: "lookup-stale",
      hashedSecret: "hashed",
      permissionMode: "all",
      userId: null,
      createdByUserId: null,
      organizationId: OWN_ORG,
      expiresAt: null,
      ingestSourceType: null,
      ingestionTemplateId: null,
      startsDisabled: true,
      grants: [],
    });
    memory.replaceKey({ ...pending, revokedAt: new Date(Date.UTC(2020, 0, 1)) });

    await expect(
      repository.activate({ id: pending.id, organizationId: pending.organizationId }),
    ).rejects.toMatchObject({
      code: "api_key_already_revoked",
    });
  });

  /** @scenario "A key left waiting longer than a day is never activated" */
  it("is stamped by a suspension when it waited less than two days", async () => {
    const memory = MemoryApiKeyDatabase.create();
    const repository = MemoryApiKeyRepository.create({ memory });
    const pending = await repository.create({
      name: "waiting",
      description: null,
      lookupId: "lookup-waiting",
      hashedSecret: "hashed",
      permissionMode: "all",
      userId: SUSPENDED,
      createdByUserId: SUSPENDED,
      organizationId: OWN_ORG,
      expiresAt: null,
      ingestSourceType: null,
      ingestionTemplateId: null,
      startsDisabled: true,
      grants: [],
    });
    const waitedSince = new Date(nowEpochMs() - 36 * 60 * 60 * 1000);
    memory.replaceKey({ ...pending, revokedAt: waitedSince });

    await repository.revokeForSuspension({
      userId: SUSPENDED,
      organizationIds: [],
      cause: "suspended",
    });

    expect((await repository.findById({ id: pending.id }))?.revocationCause).toBe("suspended");
  });
});

describe("ApiKeyLifecycleService.revokeForSuspension in an organisation the person shares", () => {
  describe("when a service key descends from the person and another from someone else", () => {
    /** @scenario A suspension revokes the keys that descend from the person in every organisation */
    it("revokes the one that descends from the person, cause suspended, and keeps the other", async () => {
      const { repository, lifecycle } = harness();
      const serviceKey = (name: string, lineageUserId: string) =>
        repository.create({
          name,
          description: null,
          lookupId: `lookup-${name}`,
          hashedSecret: "hashed",
          permissionMode: "all",
          userId: null,
          createdByUserId: null,
          lineageUserId,
          organizationId: SHARED_ORG,
          expiresAt: null,
          ingestSourceType: null,
          ingestionTemplateId: null,
          startsDisabled: false,
          grants: [],
        });
      const descendsFromSuspended = await serviceKey("from-suspended", SUSPENDED);
      const descendsFromOther = await serviceKey("from-other", OTHER);

      const answer = await lifecycle.revokeForSuspension({
        userId: SUSPENDED,
        organizationIds: [OWN_ORG],
      });

      expect(answer).toEqual({ revoked: 1 });
      const revoked = await repository.findById({ id: descendsFromSuspended.id });
      expect(revoked?.revocationCause).toBe("suspended");
      expect((await repository.findById({ id: descendsFromOther.id }))?.revokedAt).toBeNull();
    });
  });
});
