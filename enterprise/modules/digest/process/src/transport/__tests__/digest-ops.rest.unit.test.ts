// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * The owner-tests route as the digest module mounts it, behind the real ops operator key door
 * (`LANGWATCH_OPS_API_KEY`): no or a wrong key is 401, an unset one hides the route, the right one
 * answers. ADR-005.
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import { BearerIdentity, bindRestCredential, RestHost } from "@langwatch/api/rest";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { DataRetentionApi } from "@langwatch/data-retention-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import type { OpsApi } from "@langwatch/ops-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import type { ProjectApi } from "@langwatch/project-contract";
import { ScopedSecrets } from "@langwatch/secrets";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import type { UserApi, UserProfile } from "@langwatch/user-contract";
import { describe, expect, it } from "vitest";

import { DigestModule } from "../../app/digest.app.ts";
import { MemoryDigestMailChannel } from "../../channels/memory/memory.digest-mail.channel.ts";
import { MemoryDigestRepositories } from "../../repositories/memory/memory.digest.repositories.ts";
import { digestOpsRest } from "../digest-ops.rest.ts";

const OPS_API_KEY = "ops-operator-key";
const OWNER_EMAIL = "owner@example.test";
const PATH = "/api/digest/owner-tests";

const owner: UserProfile = {
  id: "user_owner",
  name: null,
  email: OWNER_EMAIL,
  emailVerified: true,
  image: null,
  pendingSsoSetup: false,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  lastLoginAt: null,
  deactivatedAt: null,
};

/** The real digest, its ops operator key set to `configured`; the owner is in no organization. */
async function mount({ configured }: { configured: string | undefined }) {
  const testsOf: string[] = [];
  const app = await DigestModule.create({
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
          findByEmail: async ({ email }) => (email === OWNER_EMAIL ? owner : null),
          findById: async ({ id }) => (id === owner.id ? owner : null),
        },
        "UserApi",
      ),
      entitlement: createApiFixture<EntitlementApi>({}, "EntitlementApi"),
      featureFlags: createApiFixture<FeatureFlagApi>({}, "FeatureFlagApi"),
      retention: createApiFixture<DataRetentionApi>({}, "DataRetentionApi"),
    },
    config: {
      publicBaseUrl: "https://app.example.test",
      opsApiKey: configured,
      ownerEmail: OWNER_EMAIL,
    },
    resources: { own: () => void 0, ownService: () => void 0 },
    secrets: new ScopedSecrets(async (_handle, build) => build(undefined)),
    repositories: MemoryDigestRepositories.create(),
    channels: { mail: MemoryDigestMailChannel.create() },
  });
  const closed = BearerIdentity.create({ name: "unbound", token: void 0 });
  const host = RestHost.create({
    authz: restTestAuthorization().forRequest(),
    identities: {
      project: closed,
      organization: closed,
      api_key: closed,
      instance_admin: closed,
      browser: closed,
    },
    bearers: () => closed,
    audit: { record: async () => {} },
  });
  host.mount(digestOpsRest.router(), () => app, {
    middlewareBindings: [bindRestCredential("internal_secret", () => app.operatorDoor)],
  });

  const post = (authorization?: string) =>
    host.app.request(PATH, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(authorization ? { authorization } : {}),
      },
      body: JSON.stringify({}),
    });
  return { post, testsOf };
}

describe("POST /api/digest/owner-tests", () => {
  describe("when the caller presents no key or a wrong one", () => {
    /** @scenario "The agent endpoint answers only the deployment's ops operator key" */
    it("answers 401 and sends nothing", async () => {
      const { post, testsOf } = await mount({ configured: OPS_API_KEY });

      expect((await post()).status).toBe(401);
      expect((await post("Bearer not-the-key")).status).toBe(401);
      expect(testsOf).toEqual([]);
    });
  });

  describe("when the deployment set no ops operator key", () => {
    /** @scenario "The agent endpoint answers only the deployment's ops operator key" */
    it("answers 404, as if the route were not there, to every caller", async () => {
      const { post, testsOf } = await mount({ configured: undefined });

      expect((await post(`Bearer ${OPS_API_KEY}`)).status).toBe(404);
      expect(testsOf).toEqual([]);
    });
  });

  describe("when the caller presents the ops operator key", () => {
    /** @scenario "The agent endpoint answers only the deployment's ops operator key" */
    it("answers 200 with the owner's tests", async () => {
      const { post, testsOf } = await mount({ configured: OPS_API_KEY });

      const response = await post(`Bearer ${OPS_API_KEY}`);

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ organizations: [] });
      expect(testsOf).toEqual([owner.id]);
    });
  });
});
