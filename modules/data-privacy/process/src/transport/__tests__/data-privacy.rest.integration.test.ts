import type { ApiKey } from "@langwatch/api-key-contract";
/**
 * @vitest-environment node
 * `/api/data-privacy` on the real declaration over a real data privacy application, reached
 * through the operations-only proxy production uses, with an organization key door.
 * Spec: modules/data-privacy/specs/organization-restricted-default.feature
 */
import {
  canonicalErrorResponse,
  createRestRuntime,
  ForbiddenError,
  UnauthorizedError,
} from "@langwatch/api/rest";
import type { AuthzApi } from "@langwatch/authz-contract";
import { DataPrivacyApi, type DataPrivacyConfig } from "@langwatch/data-privacy-contract";
import type { EntitlementApi } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { TeamNotFoundError } from "@langwatch/organization-contract";
import { LocalFeatureApis } from "@langwatch/process";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { describe, expect, it } from "vitest";

import {
  createDataPrivacyTestApp,
  dataPrivacyTestPlacement,
} from "../../app/__tests__/data-privacy.fixture.ts";
import { MemoryDataPrivacyDirectoryRepository } from "../../repositories/memory/memory.data-privacy-directory.repository.ts";
import { dataPrivacyRest } from "../data-privacy.rest.ts";

const ORGANIZATION_ID = "organization-1";
const CREDENTIAL = "organization-credential";
const EVERY_PERMISSION = ["organization:manage", "team:manage", "project:manage", "project:view"];
/** The teams the key's organization holds, as the organization door reads them. */
const ORGANIZATION_TEAMS = new Set(["support", "platform"]);

const RESTRICT_TO_ADMINS = {
  categories: {
    input: { disposition: "restrict", audience: { admins: true } },
    output: { disposition: "restrict", audience: { admins: true } },
  },
};
const GRANT_TO_ALL_MEMBERS = {
  categories: {
    input: { disposition: "restrict", audience: { allMembers: true } },
    output: { disposition: "restrict", audience: { allMembers: true } },
  },
};

const RESTRICT_TO_ANALYSIS_AGENT: DataPrivacyConfig = {
  categories: {
    input: {
      disposition: "restrict",
      audience: { admins: true, apiKeyIds: ["analysis-agent"] },
    },
  },
};

/** A live organization key of the organization, as api-key lists it. */
function organizationKey(id: string): ApiKey {
  const at = new Date(0);
  return {
    id,
    name: id,
    description: null,
    organizationId: ORGANIZATION_ID,
    userId: null,
    createdByUserId: null,
    createdByDeviceLabel: null,
    lookupId: `lookup-${id}`,
    permissionMode: "all",
    expiresAt: null,
    revokedAt: null,
    lastUsedAt: null,
    ingestSourceType: null,
    ingestionTemplateId: null,
    createdAt: at,
    updatedAt: at,
    grants: [],
  };
}

/** The family over a whole application; `granted` is what the organization key holds. */
async function world({
  granted = EVERY_PERMISSION,
  projects = true,
  organizationKeys = [],
}: { granted?: readonly string[]; projects?: boolean; organizationKeys?: ApiKey[] } = {}) {
  const application = await createDataPrivacyTestApp({
    organizationKeys,
    directory: MemoryDataPrivacyDirectoryRepository.create({
      scopeOrganizationId: ORGANIZATION_ID,
      scopeOrganizations: { "rival-team": "organization-rival" },
    }),
    dependencies: {
      permissions: createApiFixture<AuthzApi>({
        checkScopeLineage: async () => ({ kind: "consistent" }),
        // Only the seeding organization admin asks this; the key's own writes pass `userId: null`.
        hasPermission: async () => true,
      }),
      featureFlags: createApiFixture<FeatureFlagApi>({ isEnabled: async () => false }),
      entitlements: createApiFixture<EntitlementApi>(),
    },
    placements: projects
      ? [
          dataPrivacyTestPlacement({ projectId: "helpdesk", teamId: "support" }),
          dataPrivacyTestPlacement({ projectId: "web-app", teamId: "platform" }),
        ]
      : [],
  });
  const apis = new LocalFeatureApis();
  apis.declare(DataPrivacyApi);
  apis.bind(DataPrivacyApi, application);
  apis.ready();

  const held = new Set(granted);
  const admit = (request: Request) => {
    if (request.headers.get("Authorization") !== `Bearer ${CREDENTIAL}`) {
      throw new UnauthorizedError("Invalid credential");
    }
    return { actor: null, scope: { tier: "organization", id: ORGANIZATION_ID } as const };
  };
  const runtime = createRestRuntime({
    audit: { record: async () => {} },
    authorization: restTestAuthorization(),
    identity: {
      identify: ({ request }) => admit(request),
      authenticate: ({ request, permission }) => {
        const caller = admit(request);
        if (!held.has(permission)) throw new ForbiddenError("Missing permission");
        return caller;
      },
      // As the organization door: a team outside the key's organization answers as missing.
      authorize: ({ permission, target }) => {
        if (target.tier === "team" && !ORGANIZATION_TEAMS.has(target.id)) {
          throw new TeamNotFoundError(target.id);
        }
        return { permitted: held.has(permission), organizationRole: null };
      },
    },
  });
  const hono = runtime.mount(dataPrivacyRest.router(), {
    app: () => apis.reference(DataPrivacyApi),
    onError: canonicalErrorResponse,
  });

  const send = async (path: string, init: { method?: string; body?: unknown } = {}) => {
    const response = await hono.fetch(
      new Request(`http://api.test/api/data-privacy${path}`, {
        method: init.method ?? "GET",
        headers: { Authorization: `Bearer ${CREDENTIAL}`, "Content-Type": "application/json" },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      }),
    );
    return { status: response.status, body: (await response.json()) as Record<string, any> };
  };
  const putRule = (
    scopeType: string,
    scopeId: string,
    config: unknown,
    extra: Record<string, unknown> = {},
  ) => send("/rules", { method: "PUT", body: { scope: { scopeType, scopeId }, config, ...extra } });

  return { send, putRule, application };
}

describe("the /api/data-privacy family", () => {
  describe("given an organization key holding organization:manage", () => {
    /** @scenario "An organization key sets the organization default and a team grant-back" */
    it("sets the organization default and a team grant-back that resolve per project", async () => {
      const { send, putRule } = await world();

      expect((await putRule("ORGANIZATION", ORGANIZATION_ID, RESTRICT_TO_ADMINS)).status).toBe(200);
      expect((await putRule("TEAM", "support", GRANT_TO_ALL_MEMBERS)).status).toBe(200);

      const listed = await send("/rules");
      expect(listed.status).toBe(200);
      expect(
        listed.body.rules.map((rule: { scopeType: string }) => rule.scopeType).toSorted(),
      ).toEqual(["ORGANIZATION", "TEAM"]);
      const helpdesk = await send("/projects/helpdesk/effective");
      const webApp = await send("/projects/web-app/effective");
      expect(helpdesk.body.categories.input).toMatchObject({
        disposition: "restrict",
        audience: { allMembers: true },
      });
      expect(webApp.body.categories.input).toMatchObject({
        disposition: "restrict",
        audience: { admins: true, allMembers: false },
      });
    });

    /** @scenario "An organization rule is put through the API before the organization has a project" */
    it("stores the organization rule while the organization has no project", async () => {
      const { putRule } = await world({ projects: false });

      const response = await putRule("ORGANIZATION", ORGANIZATION_ID, RESTRICT_TO_ADMINS);

      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({
        organizationId: ORGANIZATION_ID,
        scopeType: "ORGANIZATION",
        scopeId: ORGANIZATION_ID,
        personalOnly: false,
      });
    });

    /** @scenario "A rule aimed at another organization's team is refused through the API" */
    it("refuses a rule aimed at another organization's team as team not found", async () => {
      const { putRule, application } = await world();

      const response = await putRule("TEAM", "rival-team", RESTRICT_TO_ADMINS);

      expect(response.status).toBe(404);
      expect(response.body.code).toBe("team_not_found");
      await expect(
        application.listOrganizationRules({ organizationId: ORGANIZATION_ID }),
      ).resolves.toEqual([]);
    });

    /** @scenario "A rule aimed at a team that does not exist is refused through the API" */
    it("refuses a rule aimed at a missing team as team not found", async () => {
      const { putRule } = await world();

      const response = await putRule("TEAM", "no-such-team", RESTRICT_TO_ADMINS);

      expect(response.status).toBe(404);
      expect(response.body.code).toBe("team_not_found");
    });

    /** @scenario "A personal-only rule at a team or project is refused through the API" */
    it("refuses a personal-only rule at a team or a project and stores nothing", async () => {
      const { putRule, application } = await world();

      const team = await putRule("TEAM", "support", GRANT_TO_ALL_MEMBERS, { personalOnly: true });
      const project = await putRule("PROJECT", "helpdesk", GRANT_TO_ALL_MEMBERS, {
        personalOnly: true,
      });

      for (const response of [team, project]) {
        expect(response.status).toBe(422);
        expect(response.body.code).toBe("validation_error");
      }
      await expect(
        application.listOrganizationRules({ organizationId: ORGANIZATION_ID }),
      ).resolves.toEqual([]);
    });

    it("refuses personalOnly nested in the scope instead of beside it", async () => {
      const { send } = await world();

      const response = await send("/rules", {
        method: "PUT",
        body: {
          scope: { scopeType: "ORGANIZATION", scopeId: ORGANIZATION_ID, personalOnly: true },
          config: RESTRICT_TO_ADMINS,
        },
      });

      expect(response.status).toBe(422);
      expect(response.body.code).toBe("validation_error");
    });

    /** @scenario "An invalid rule is refused through the API" */
    it("refuses a disposition outside capture, restrict and drop", async () => {
      const { putRule } = await world();

      const response = await putRule("ORGANIZATION", ORGANIZATION_ID, {
        categories: { input: { disposition: "hide" } },
      });

      expect(response.status).toBe(422);
      expect(response.body.code).toBe("validation_error");
    });

    /** @scenario "An organization key cannot add an API key to an audience through the API" */
    it("refuses a rule that adds a live organization key and stores nothing", async () => {
      const { putRule, application } = await world({
        organizationKeys: [organizationKey("analysis-agent")],
      });

      const response = await putRule("ORGANIZATION", ORGANIZATION_ID, RESTRICT_TO_ANALYSIS_AGENT);

      expect(response.status).toBe(403);
      expect(response.body.code).toBe("data_privacy_api_key_add_forbidden");
      await expect(
        application.listOrganizationRules({ organizationId: ORGANIZATION_ID }),
      ).resolves.toEqual([]);
    });

    /** @scenario "An organization key keeps an API key the rule already names through the API" */
    it("saves a rule that keeps the API key an admin already named", async () => {
      const { putRule, application } = await world({
        organizationKeys: [organizationKey("analysis-agent")],
      });
      await application.setOrganizationScopeRule({
        organizationId: ORGANIZATION_ID,
        scope: { scopeType: "ORGANIZATION", scopeId: ORGANIZATION_ID },
        personalOnly: false,
        config: RESTRICT_TO_ANALYSIS_AGENT,
        userId: "organization-admin",
      });

      const response = await putRule("ORGANIZATION", ORGANIZATION_ID, {
        categories: {
          input: {
            disposition: "restrict",
            audience: { admins: true, allMembers: true, apiKeyIds: ["analysis-agent"] },
          },
        },
      });

      expect(response.status).toBe(200);
      expect(response.body.config.categories.input.audience).toMatchObject({
        allMembers: true,
        apiKeyIds: ["analysis-agent"],
      });
    });

    /** @scenario "An organization key removes the team grant-back" */
    it("removes the team grant-back so the organization rule applies again", async () => {
      const { send, putRule } = await world();
      await putRule("ORGANIZATION", ORGANIZATION_ID, RESTRICT_TO_ADMINS);
      await putRule("TEAM", "support", GRANT_TO_ALL_MEMBERS);

      const removed = await send("/rules", {
        method: "DELETE",
        body: { scope: { scopeType: "TEAM", scopeId: "support" } },
      });

      expect(removed).toEqual({ status: 200, body: { success: true } });
      const helpdesk = await send("/projects/helpdesk/effective");
      expect(helpdesk.body.categories.input.audience).toMatchObject({
        admins: true,
        allMembers: false,
      });
    });
  });

  describe("given an organization key that does not hold organization:manage", () => {
    /** @scenario "A key without organization:manage cannot put the organization rule" */
    it("refuses the organization rule as forbidden and stores nothing", async () => {
      const { putRule, application } = await world({ granted: ["team:manage", "project:view"] });

      const response = await putRule("ORGANIZATION", ORGANIZATION_ID, RESTRICT_TO_ADMINS);

      expect(response.status).toBe(403);
      await expect(
        application.listOrganizationRules({ organizationId: ORGANIZATION_ID }),
      ).resolves.toEqual([]);
    });
  });
});
