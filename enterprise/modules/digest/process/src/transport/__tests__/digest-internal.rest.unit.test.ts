// SPDX-License-Identifier: LicenseRef-LangWatch-Enterprise
/**
 * @vitest-environment node
 * The owner-tests route as the digest module mounts it, behind the real `DIGEST_AGENT_SECRET`
 * door: no or a wrong secret is 401, an unset one hides the route, the right one answers. ADR-005.
 */
import type { AnalyticsApi } from "@langwatch/analytics-contract";
import { BearerIdentity, bindRestCredential, RestHost } from "@langwatch/api/rest";
import type { AuthzApi } from "@langwatch/authz-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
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
import { digestInternalRest } from "../digest-internal.rest.ts";

const SECRET = "digest-agent-secret";
const OWNER_EMAIL = "owner@example.test";
const PATH = "/api/internal/digest/owner-tests";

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

/** The real digest, `DIGEST_AGENT_SECRET` set to `configured`; the owner is in no organization. */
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
    },
    config: { publicBaseUrl: "https://app.example.test", ownerEmail: OWNER_EMAIL },
    resources: { own: () => void 0, ownService: () => void 0 },
    secrets: new ScopedSecrets(async (handle, build) =>
      build(handle.id === DigestModule.secrets.agent.id ? configured : undefined),
    ),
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
  host.mount(digestInternalRest.router(), () => app, {
    middlewareBindings: [bindRestCredential("internal_secret", () => app.agentDoor)],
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

describe("POST /api/internal/digest/owner-tests", () => {
  describe("when the caller presents no secret or a wrong one", () => {
    /** @scenario "The agent endpoint answers only the deployment's agent secret" */
    it("answers 401 and sends nothing", async () => {
      const { post, testsOf } = await mount({ configured: SECRET });

      expect((await post()).status).toBe(401);
      expect((await post("Bearer not-the-secret")).status).toBe(401);
      expect(testsOf).toEqual([]);
    });
  });

  describe("when the deployment set no agent secret", () => {
    /** @scenario "The agent endpoint answers only the deployment's agent secret" */
    it("answers 404, as if the route were not there, to every caller", async () => {
      const { post, testsOf } = await mount({ configured: undefined });

      expect((await post(`Bearer ${SECRET}`)).status).toBe(404);
      expect(testsOf).toEqual([]);
    });
  });

  describe("when the caller presents the secret", () => {
    /** @scenario "The agent endpoint answers only the deployment's agent secret" */
    it("answers 200 with the owner's tests", async () => {
      const { post, testsOf } = await mount({ configured: SECRET });

      const response = await post(`Bearer ${SECRET}`);

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ organizations: [] });
      expect(testsOf).toEqual([owner.id]);
    });
  });
});
