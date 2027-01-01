// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * The agent endpoint's owner tests through the real digest: only the configured owner is sent to,
 * an unset or unknown owner refuses, and past the hourly cap nothing is read. ADR-005.
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { OpsApi } from "@langwatch/ops-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import type { UserApi, UserProfile } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { MemoryDigestMailChannel } from "../../channels/memory/memory.digest-mail.channel.ts";
import { MemoryDigestRepositories } from "../../repositories/memory/memory.digest.repositories.ts";
import { OWNER_TESTS_LIMIT } from "../../services/digest-owner-tests.service.ts";
import { DigestModule } from "../digest.app.ts";

const OWNER_EMAIL = "owner@example.test";

function profile({ id, email }: { id: string; email: string }): UserProfile {
  const at = new Date(0);
  return {
    id,
    name: null,
    email,
    emailVerified: true,
    image: null,
    pendingSsoSetup: false,
    createdAt: at,
    updatedAt: at,
    lastLoginAt: null,
    deactivatedAt: null,
  };
}

const owner = profile({ id: "user_owner", email: OWNER_EMAIL });

/**
 * The real digest with no ops admission at all (any call to ops fails the test), recording which
 * address was looked up and whose tests were sent. The owner is a member of no organization.
 */
async function digestWithOwner({ ownerEmail }: { ownerEmail: string | undefined }) {
  const lookedUp: string[] = [];
  const testsOf: string[] = [];
  const digest = await DigestModule.create({
    dependencies: {
      analytics: createApiFixture<AnalyticsApi>({}, "AnalyticsApi"),
      authz: createApiFixture<AuthzApi>({}, "AuthzApi"),
      ops: createApiFixture<OpsApi>({}, "OpsApi"),
      organizations: createApiFixture<OrganizationApi>(
        {
          organizationIdsForMember: async ({ userId }) => {
            testsOf.push(userId);
            return [];
          },
        },
        "OrganizationApi",
      ),
      projects: createApiFixture<ProjectApi>({}, "ProjectApi"),
      users: createApiFixture<UserApi>(
        {
          findByEmail: async ({ email }) => {
            lookedUp.push(email);
            return email === OWNER_EMAIL ? owner : null;
          },
          findById: async ({ id }) => (id === owner.id ? owner : null),
        },
        "UserApi",
      ),
      entitlement: createApiFixture<EntitlementApi>({}, "EntitlementApi"),
      featureFlags: createApiFixture<FeatureFlagApi>({}, "FeatureFlagApi"),
      retention: createApiFixture<DataRetentionApi>({}, "DataRetentionApi"),
    },
    config: { publicBaseUrl: "https://app.example.test", opsApiKey: undefined, ownerEmail },
    resources: { own: () => void 0, ownService: () => void 0 },
    secrets: new ScopedSecrets(async (_handle, build) => build(undefined)),
    repositories: MemoryDigestRepositories.create(),
    channels: { mail: MemoryDigestMailChannel.create() },
  });

  return { digest, lookedUp, testsOf };
}

describe("the digest owner's agent tests", () => {
  describe("when no owner address is configured", () => {
    /** @scenario "The agent endpoint refuses when no owner is configured" */
    it("refuses with digest_owner_unavailable and looks no one up", async () => {
      const { digest, lookedUp, testsOf } = await digestWithOwner({ ownerEmail: undefined });

      await expect(digest.sendOwnerTests()).rejects.toMatchObject({
        code: "digest_owner_unavailable",
      });
      expect(lookedUp).toEqual([]);
      expect(testsOf).toEqual([]);
    });
  });

  describe("when no account holds the configured address", () => {
    /** @scenario "The agent endpoint refuses when no account holds the owner's address" */
    it("refuses with digest_owner_unavailable and sends no one's tests", async () => {
      const { digest, testsOf } = await digestWithOwner({ ownerEmail: "nobody@example.test" });

      await expect(digest.sendOwnerTests()).rejects.toMatchObject({
        code: "digest_owner_unavailable",
      });
      expect(testsOf).toEqual([]);
    });
  });

  describe("when the owner's account exists", () => {
    /** @scenario "The agent endpoint sends the configured owner their own tests" */
    it("sends the owner's own tests, without asking ops to admit anyone", async () => {
      const { digest, lookedUp, testsOf } = await digestWithOwner({ ownerEmail: OWNER_EMAIL });

      await expect(digest.sendOwnerTests()).resolves.toEqual({ organizations: [] });
      expect(lookedUp).toEqual([OWNER_EMAIL]);
      expect(testsOf).toEqual([owner.id]);
    });
  });

  describe("when the endpoint is called past its hourly cap", () => {
    /** @scenario "The agent endpoint is rate limited, and a refused call sends nothing" */
    it("refuses the call past the cap, sending nothing for it", async () => {
      const { digest, testsOf } = await digestWithOwner({ ownerEmail: OWNER_EMAIL });

      for (let call = 0; call < OWNER_TESTS_LIMIT; call += 1) await digest.sendOwnerTests();
      await expect(digest.sendOwnerTests()).rejects.toMatchObject({
        code: "digest_owner_tests_rate_limited",
      });
      expect(testsOf).toHaveLength(OWNER_TESTS_LIMIT);
    });
  });
});
