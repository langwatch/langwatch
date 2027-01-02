/**
 * Every key door hands its caller the key's owning user, and no actor for a key no person
 * owns (ARCHITECTURE §8).
 */
import type {
  ApiKey,
  ApiKeyTokenResolutionInput,
  OrganizationApiKeyResolution,
  ResolvedApiKeyCredential,
} from "@langwatch/api-key-contract";
import type { RestIdentity } from "@langwatch/api/hosting";
import { ForbiddenError } from "@langwatch/api/rest";
import { AuthzScopeNotFoundError, type AuthzApi } from "@langwatch/authz-contract";
import type { Plan } from "@langwatch/entitlement-contract";
import type { FeatureFlagApi } from "@langwatch/feature-flag-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { describe, expect, it, vi } from "vitest";

import { ApiDoorService, type ApiDoorPeers } from "../api-door.service.ts";

/** Every legacy key in this suite keeps full access; the default is legacy-project-key-scope's. */
const KEEPS_FULL_ACCESS = createApiFixture<FeatureFlagApi>({ isEnabled: async () => true });

const PROJECT = {
  id: "project-1",
  name: "Project",
  slug: "project",
  teamId: "team-1",
  organizationId: "org-1",
  isPersonal: false,
  ownerUserId: null,
  kind: "application",
};

function projectKey(
  apiKeyId: string,
  userId: string | null,
): Extract<ResolvedApiKeyCredential, { type: "apiKey" }> {
  return {
    type: "apiKey",
    apiKeyId,
    userId,
    organizationId: "org-1",
    ingestSourceType: null,
    ingestionTemplateId: null,
    project: PROJECT,
  };
}

function organizationKey(apiKeyId: string, userId: string | null): OrganizationApiKeyResolution {
  return { ok: true, resolved: { type: "apiKey-org", apiKeyId, userId, organizationId: "org-1" } };
}

const projectTokens = new Map<string, ResolvedApiKeyCredential>([
  ["sk-lw-owned", projectKey("key-owned", "user-1")],
  ["sk-lw-unowned", projectKey("key-unowned", null)],
  ["sk-lw-unattended-run", { ...projectKey("key-run", null), isUnattendedRunKey: true }],
  ["legacy-key", { type: "legacyProjectKey", project: PROJECT }],
  ["sk-lw-ingest", { ...projectKey("key-ingest", null), ingestSourceType: "openai" }],
]);
const organizationTokens = new Map<string, OrganizationApiKeyResolution>([
  ["sk-lw-org-owned", organizationKey("key-org-owned", "user-2")],
  ["sk-lw-org-unowned", organizationKey("key-org-unowned", null)],
]);

const refuseEverything = () => Promise.reject(new Error("an identified caller asks no permission"));
const peers: ApiDoorPeers = {
  sessions: { verifyBrowserSession: refuseEverything, resolveBrowserSession: refuseEverything },
  twoStep: { offersTwoStepVerification: () => false },
  identity: { getOrganizationMfaStanding: refuseEverything },
  apiKeys: {
    getOrgProjects: () => Promise.resolve([]),
    findById: refuseEverything,
    findResolvedToken: ({ token }: ApiKeyTokenResolutionInput) =>
      Promise.resolve(projectTokens.get(token) ?? null),
    resolveOrganizationToken: ({ token }) =>
      Promise.resolve(
        organizationTokens.get(token) ?? { ok: false, reason: "unusable_credential" },
      ),
    markUsed: () => {},
    recordLegacyKeyRefusal: async () => {},
  },
  featureFlags: KEEPS_FULL_ACCESS,
  cliProjects: {
    getCliAccessProject: ({ authorization }) =>
      authorization === "Bearer lw_at_bound"
        ? Promise.resolve({ userId: "user-3", organizationId: "org-1", project: PROJECT })
        : Promise.reject(new Error("a bearer bound to no project")),
  },
  authz: {
    hasApiKeyPermission: refuseEverything,
    hasProjectPermission: refuseEverything,
    getApiKeyProjectDecision: refuseEverything,
    listApiKeyBindings: refuseEverything,
    findClosedPersonalProjects: async () => new Set(),
    getDecision: refuseEverything,
    getProjectAnyDecision: refuseEverything,
    checkScopeLineage: refuseEverything,
    getSessionVersion: refuseEverything,
    getScope: refuseEverything,
    can: refuseEverything,
    authorize: refuseEverything,
    authorizeInternal: refuseEverything,
  },
  organizations: {
    getSettings: ({ organizationId }) =>
      Promise.resolve({
        id: organizationId,
        name: "Organization",
        slug: "organization",
        supportContact: null,
        presenceEnabled: false,
        traceSharingEnabled: false,
        primaryIntent: null,
        s3Endpoint: null,
        s3AccessKeyId: null,
        s3Bucket: null,
        directorySeat: "FULL" as const,
        createdAt: new Date(0),
        updatedAt: new Date(0),
      }),
    getOrganizationIdByTeamId: refuseEverything,
    findPersonalTeamOwners: refuseEverything,
    holdsConfirmedMember: refuseEverything,
    isUnderReview: refuseEverything,
    isOrganizationUnderReview: refuseEverything,
  },
  users: { findById: refuseEverything },
  mail: { getMailDelivery: refuseEverything },
  entitlements: { getActivePlan: refuseEverything },
  auditLog: { record: refuseEverything },
};

const { identities } = ApiDoorService.create(peers).door();

async function actorThrough(door: RestIdentity, headers: Record<string, string>) {
  if (!door.identify) throw new Error("every key door identifies a caller");
  const request = new Request("http://localhost/api/who", { headers });
  return (await door.identify({ request })).actor;
}

describe("the key doors' actor", () => {
  describe("given a project key a person owns", () => {
    const headers = { authorization: "Bearer sk-lw-owned", "x-project-id": "project-1" };

    it("is that person on the project door", async () => {
      expect(await actorThrough(identities.project, headers)).toEqual({
        type: "user",
        id: "user-1",
      });
    });

    it("is that person on the key door", async () => {
      expect(await actorThrough(identities.api_key, headers)).toEqual({
        type: "user",
        id: "user-1",
      });
    });
  });

  describe("given a project key no person owns", () => {
    const headers = { authorization: "Bearer sk-lw-unowned", "x-project-id": "project-1" };

    it("is no one on the project door", async () => {
      expect(await actorThrough(identities.project, headers)).toBeNull();
    });

    it("is no one on the key door", async () => {
      expect(await actorThrough(identities.api_key, headers)).toBeNull();
    });
  });

  describe("given the key of a run nobody started", () => {
    /** @scenario "A run nobody started acts as the system actor at the door" */
    it("is the system acting for an unattended run on the project door", async () => {
      const headers = { authorization: "Bearer sk-lw-unattended-run", "x-project-id": "project-1" };

      expect(await actorThrough(identities.project, headers)).toEqual({
        type: "system",
        name: "unattendedRun",
      });
    });
  });

  describe("given a legacy project key", () => {
    it("is no one on the project door", async () => {
      expect(await actorThrough(identities.project, { "x-auth-token": "legacy-key" })).toBeNull();
    });
  });

  describe("given a key no person owns, whose review hold asks who made it", () => {
    const keyThrough = async (door: RestIdentity, headers: Record<string, string>) => {
      if (!door.identify) throw new Error("every key door identifies a caller");
      const request = new Request("http://localhost/api/who", { headers });
      return (await door.identify({ request })).ownerlessKeyId;
    };
    const unowned = { authorization: "Bearer sk-lw-unowned", "x-project-id": "project-1" };
    const owned = { authorization: "Bearer sk-lw-owned", "x-project-id": "project-1" };

    /** @scenario "A key made by a person who is held later is held with them" */
    it("names the key on every key door, and none for a person's or a project's own key", async () => {
      expect(await keyThrough(identities.project, unowned)).toBe("key-unowned");
      expect(await keyThrough(identities.api_key, unowned)).toBe("key-unowned");
      expect(
        await keyThrough(identities.organization, { authorization: "Bearer sk-lw-org-unowned" }),
      ).toBe("key-org-unowned");
      expect(await keyThrough(identities.project, owned)).toBeUndefined();
      expect(
        await keyThrough(identities.project, { "x-auth-token": "legacy-key" }),
      ).toBeUndefined();
    });
  });

  describe("given a CLI access token bound to a project", () => {
    const headers = { authorization: "Bearer lw_at_bound" };

    it("is the person on the project door", async () => {
      expect(await actorThrough(identities.project, headers)).toEqual({
        type: "user",
        id: "user-3",
      });
    });

    it("is the person on the key door, where each feature admits or refuses it", async () => {
      expect(await actorThrough(identities.api_key, headers)).toEqual({
        type: "user",
        id: "user-3",
      });
    });
  });

  describe("given an organization key", () => {
    it("is its owner on the organization door when a person owns it", async () => {
      expect(
        await actorThrough(identities.organization, { authorization: "Bearer sk-lw-org-owned" }),
      ).toEqual({ type: "user", id: "user-2" });
    });

    it("is no one on the organization door when no person owns it", async () => {
      expect(
        await actorThrough(identities.organization, { authorization: "Bearer sk-lw-org-unowned" }),
      ).toBeNull();
    });
  });
});

describe("the project door's admitted key kinds", () => {
  function authenticate(headers: Record<string, string>) {
    return identities.project.authenticate({
      request: new Request("http://localhost/api/agents/connect/register", { headers }),
      permission: "scenarios:manage",
      permissions: ["scenarios:manage"],
      keyKinds: ["api_key"],
    });
  }

  describe("given an ingestion key on a route admitting only API keys", () => {
    it("refuses key_type_not_allowed before its permission is asked", async () => {
      await expect(
        authenticate({ authorization: "Bearer sk-lw-ingest", "x-project-id": "project-1" }),
      ).rejects.toMatchObject({ code: "key_type_not_allowed", httpStatus: 403 });
    });
  });

  describe("given a person's CLI access token on a route admitting only API keys", () => {
    it("refuses key_type_not_allowed before its permission is asked", async () => {
      await expect(authenticate({ authorization: "Bearer lw_at_bound" })).rejects.toMatchObject({
        code: "key_type_not_allowed",
      });
    });
  });
});

describe("a route asking several permissions (E2)", () => {
  function doorsHolding(held: readonly string[]) {
    const hasApiKeyPermission = vi.fn<AuthzApi["hasApiKeyPermission"]>(async ({ permission }) =>
      held.includes(permission),
    );
    const hasProjectPermission = vi.fn<AuthzApi["hasProjectPermission"]>(async ({ permission }) =>
      held.includes(permission),
    );
    const door = ApiDoorService.create({
      ...peers,
      authz: { ...peers.authz, hasApiKeyPermission, hasProjectPermission },
    }).door();

    return { identities: door.identities, hasApiKeyPermission, hasProjectPermission };
  }
  const asked = ["workflows:create", "evaluations:view"] as const;
  const keyRequest = () =>
    new Request("http://localhost/api/workflows/w/evaluate", {
      headers: { authorization: "Bearer sk-lw-owned", "x-project-id": "project-1" },
    });

  describe("given a project key holding every permission", () => {
    it("asks each in declared order and admits", async () => {
      const { identities, hasApiKeyPermission } = doorsHolding(asked);

      await identities.project.authenticate({
        request: keyRequest(),
        permission: asked[0],
        permissions: asked,
      });

      expect(hasApiKeyPermission.mock.calls.map(([input]) => input.permission)).toEqual(asked);
    });

    /** @scenario "PP61c Staying on a page is not a new look" */
    it("records no look when an open connection asks again", async () => {
      const { identities, hasApiKeyPermission } = doorsHolding(asked);

      await identities.project.authenticate({
        request: keyRequest(),
        permission: asked[0],
        permissions: asked,
        recheck: true,
      });

      expect(hasApiKeyPermission.mock.calls.map(([input]) => input)).toEqual(
        asked.map((permission) => expect.objectContaining({ permission, recordsLook: false })),
      );
    });
  });

  describe("given a project key missing the second", () => {
    it("refuses api_key_permission_denied naming that permission", async () => {
      const { identities } = doorsHolding(["workflows:create"]);

      await expect(
        identities.project.authenticate({
          request: keyRequest(),
          permission: asked[0],
          permissions: asked,
        }),
      ).rejects.toMatchObject({
        code: "api_key_permission_denied",
        httpStatus: 403,
        meta: { permission: "evaluations:view" },
      });
    });
  });

  describe("given a person's CLI access token missing the first", () => {
    it("refuses on the first and never asks the second", async () => {
      const { identities, hasProjectPermission } = doorsHolding(["evaluations:view"]);

      await expect(
        identities.project.authenticate({
          request: new Request("http://localhost/api/x", {
            headers: { authorization: "Bearer lw_at_bound" },
          }),
          permission: asked[0],
          permissions: asked,
        }),
      ).rejects.toMatchObject({
        code: "api_key_permission_denied",
        meta: { permission: "workflows:create" },
      });
      expect(hasProjectPermission).toHaveBeenCalledTimes(1);
    });
  });

  describe("given an API key no user owns, bound to the project, starting a workflow run", () => {
    /** @scenario An evaluation run is judged against an API key's own bindings */
    it("asks authz about the key at that project with no user", async () => {
      const { identities, hasApiKeyPermission } = doorsHolding(asked);

      await identities.project.authenticate({
        request: new Request("http://localhost/api/workflows/w/evaluate", {
          headers: { authorization: "Bearer sk-lw-unowned", "x-project-id": "project-1" },
        }),
        permission: asked[0],
        permissions: asked,
      });

      expect(hasApiKeyPermission).toHaveBeenCalledWith({
        apiKeyId: "key-unowned",
        userId: null,
        organizationId: "org-1",
        scope: { type: "project", id: "project-1", teamId: "team-1" },
        permission: "evaluations:view",
      });
    });
  });

  describe("given a person's project-bound access token starting a workflow run", () => {
    /** @scenario An evaluation run started with a project-bound access token is judged as its person */
    it("asks authz about that person at that project, and no key id", async () => {
      const { identities, hasApiKeyPermission, hasProjectPermission } = doorsHolding(asked);

      await identities.project.authenticate({
        request: new Request("http://localhost/api/workflows/w/evaluate", {
          headers: { authorization: "Bearer lw_at_bound" },
        }),
        permission: asked[0],
        permissions: asked,
      });

      expect(hasProjectPermission).toHaveBeenCalledWith({
        userId: "user-3",
        projectId: "project-1",
        permission: "evaluations:view",
      });
      expect(hasApiKeyPermission).not.toHaveBeenCalled();
    });
  });

  describe("given an organization key missing the second", () => {
    it("refuses insufficient_permissions naming that permission", async () => {
      const { identities } = doorsHolding(["gatewaySpend:view"]);

      await expect(
        identities.organization.authenticate({
          request: new Request("http://localhost/api/x", {
            headers: { authorization: "Bearer sk-lw-org-owned" },
          }),
          permission: "gatewaySpend:view",
          permissions: ["gatewaySpend:view", "gatewaySpend:manage"],
        }),
      ).rejects.toMatchObject({
        code: "insufficient_permissions",
        httpStatus: 403,
        meta: { permission: "gatewaySpend:manage" },
      });
    });
  });

  describe("given any API key missing the second on the key door", () => {
    it("refuses permission_denied", async () => {
      const { identities } = doorsHolding(["virtualKeys:view"]);

      await expect(
        identities.api_key.authenticate({
          request: keyRequest(),
          permission: "virtualKeys:view",
          permissions: ["virtualKeys:view", "virtualKeys:manage"],
        }),
      ).rejects.toMatchObject({ code: "permission_denied", httpStatus: 403 });
    });
  });
});

describe("the project door's route-scoped question (E3)", () => {
  async function authorizeAt(projectId: string, holds: boolean) {
    const hasApiKeyPermission = vi.fn<AuthzApi["hasApiKeyPermission"]>(async () => holds);
    const { identities } = ApiDoorService.create({
      ...peers,
      authz: { ...peers.authz, hasApiKeyPermission },
    }).door();
    const caller = await identities.project.identify!({
      request: new Request("http://localhost/api/x", {
        headers: { authorization: "Bearer sk-lw-owned", "x-project-id": "project-1" },
      }),
    });

    return identities.project.authorize!({
      caller,
      permission: "workflows:view",
      target: { tier: "project", id: projectId },
    });
  }

  describe("given the key's own project and a ceiling holding the permission", () => {
    it("permits", async () => {
      await expect(authorizeAt("project-1", true)).resolves.toMatchObject({ permitted: true });
    });
  });

  describe("given the key's own project and a ceiling without it", () => {
    it("does not permit", async () => {
      await expect(authorizeAt("project-1", false)).resolves.toMatchObject({ permitted: false });
    });
  });

  describe("given another project", () => {
    it("does not permit, whatever the ceiling holds", async () => {
      await expect(authorizeAt("project-9", true)).resolves.toMatchObject({ permitted: false });
    });
  });

  describe("given a caller the door never resolved", () => {
    it("throws rather than answering", async () => {
      expect(() =>
        identities.project.authorize!({
          caller: { actor: null, scope: { tier: "project", id: "project-1" } },
          permission: "workflows:view",
          target: { tier: "project", id: "project-1" },
        }),
      ).toThrow("did not resolve");
    });
  });
});

describe("the organization door's route-scoped question at a team (H4)", () => {
  const teamOrganizations = new Map([
    ["team-a", "org-1"],
    ["team-b", "org-1"],
    ["team-foreign", "org-9"],
  ]);

  async function authorizeAt(teamId: string, grantedOn: readonly string[]) {
    const hasApiKeyPermission = vi.fn<AuthzApi["hasApiKeyPermission"]>(async ({ scope }) =>
      grantedOn.includes(scope.id),
    );
    const getScope: AuthzApi["getScope"] = async (ids) => {
      const organizationId = ids.teamId ? teamOrganizations.get(ids.teamId) : undefined;
      if (!ids.teamId || !organizationId) throw new AuthzScopeNotFoundError(ids);
      return { type: "team", id: ids.teamId, organizationId };
    };
    const { identities } = ApiDoorService.create({
      ...peers,
      authz: { ...peers.authz, hasApiKeyPermission, getScope },
    }).door();
    const caller = await identities.organization.identify!({
      request: new Request("http://localhost/api/teams/x", {
        headers: { authorization: "Bearer sk-lw-org-owned" },
      }),
    });
    const answer = identities.organization.authorize!({
      caller,
      permission: "team:manage",
      target: { tier: "team", id: teamId },
    });

    return { answer: Promise.resolve(answer), hasApiKeyPermission };
  }

  describe("given a key whose grant reaches the team it names", () => {
    it("permits, asking authz about the key at that team of its own organization", async () => {
      const { answer, hasApiKeyPermission } = await authorizeAt("team-a", ["team-a"]);

      await expect(answer).resolves.toMatchObject({ permitted: true });
      expect(hasApiKeyPermission).toHaveBeenCalledWith({
        apiKeyId: "key-org-owned",
        userId: "user-2",
        organizationId: "org-1",
        scope: { type: "team", id: "team-a" },
        permission: "team:manage",
      });
    });
  });

  describe("given a key whose grant covers one team and not the one it names", () => {
    it("does not permit", async () => {
      const { answer } = await authorizeAt("team-b", ["team-a"]);

      await expect(answer).resolves.toMatchObject({ permitted: false });
    });
  });

  describe("given a team of another organization", () => {
    it("answers team_not_found and never asks the key's grants", async () => {
      const { answer, hasApiKeyPermission } = await authorizeAt("team-foreign", ["team-foreign"]);

      await expect(answer).rejects.toMatchObject({ code: "team_not_found", httpStatus: 404 });
      expect(hasApiKeyPermission).not.toHaveBeenCalled();
    });
  });

  describe("given a team that does not exist", () => {
    it("answers team_not_found", async () => {
      const { answer } = await authorizeAt("team-missing", ["team-missing"]);

      await expect(answer).rejects.toMatchObject({ code: "team_not_found", httpStatus: 404 });
    });
  });
});

describe("the organization door's question at its own organization", () => {
  async function authorizeAt(organizationId: string) {
    const hasApiKeyPermission = vi.fn<AuthzApi["hasApiKeyPermission"]>(async () => true);
    const { identities } = ApiDoorService.create({
      ...peers,
      authz: createApiFixture<ApiDoorPeers["authz"]>({ ...peers.authz, hasApiKeyPermission }),
    }).door();
    const caller = await identities.organization.identify!({
      request: new Request("http://localhost/api/data-privacy/rules", {
        headers: { authorization: "Bearer sk-lw-org-owned" },
      }),
    });
    const answer = identities.organization.authorize!({
      caller,
      permission: "organization:manage",
      target: { tier: "organization", id: organizationId },
    });

    return { answer: Promise.resolve(answer), hasApiKeyPermission };
  }

  /** @scenario "The organization key door answers a permission chosen at its own organization" */
  it("asks the key's grants at its organization and permits", async () => {
    const own = await authorizeAt("org-1");
    const foreign = await authorizeAt("org-9");

    await expect(own.answer).resolves.toMatchObject({ permitted: true });
    expect(own.hasApiKeyPermission).toHaveBeenCalledWith({
      apiKeyId: "key-org-owned",
      userId: "user-2",
      organizationId: "org-1",
      scope: { type: "org", id: "org-1" },
      permission: "organization:manage",
    });
    await expect(foreign.answer).resolves.toMatchObject({ permitted: false });
    expect(foreign.hasApiKeyPermission).not.toHaveBeenCalled();
  });
});

describe("the plan questions (E6)", () => {
  const plan = (type: string, webhookEndpointsEnabled: boolean): Plan => ({
    planSource: "license",
    type,
    name: type,
    free: false,
    maxMembers: 10,
    maxMembersLite: 10,
    maxMembersDeveloper: 0,
    maxMessagesPerMonth: 10,
    canPublish: true,
    webhookEndpointsEnabled,
    prices: { USD: 0, EUR: 0 },
  });
  function entitlementsOn(active: Plan) {
    return ApiDoorService.create({
      ...peers,
      entitlements: { getActivePlan: async () => active },
    }).door().entitlements;
  }
  const organization = { tier: "organization", id: "org-1" } as const;

  describe("given webhook_endpoints asked of a plan with the webhook platform", () => {
    it("holds, whatever the tier", async () => {
      await expect(
        entitlementsOn(plan("LAUNCH", true)).holds({
          entitlement: "webhook_endpoints",
          scope: organization,
        }),
      ).resolves.toBe(true);
    });
  });

  describe("given webhook_endpoints asked of an enterprise plan without it", () => {
    it("does not hold", async () => {
      await expect(
        entitlementsOn(plan("ENTERPRISE", false)).holds({
          entitlement: "webhook_endpoints",
          scope: organization,
        }),
      ).resolves.toBe(false);
    });

    it("refuses 403 forbidden with main's billing events message", () => {
      const refusal = entitlementsOn(plan("ENTERPRISE", false)).refusal?.({
        entitlement: "webhook_endpoints",
        feature: undefined,
      });

      expect(refusal).toBeInstanceOf(ForbiddenError);
      expect(refusal).toMatchObject({
        status: 403,
        message:
          "The billing events API is an enterprise feature; this organization's plan does not include it.",
      });
    });
  });

  describe("given enterprise asked", () => {
    it("holds on the enterprise tier alone", async () => {
      await expect(
        entitlementsOn(plan("ENTERPRISE", false)).holds({
          entitlement: "enterprise",
          scope: organization,
        }),
      ).resolves.toBe(true);
      await expect(
        entitlementsOn(plan("LAUNCH", true)).holds({
          entitlement: "enterprise",
          scope: organization,
        }),
      ).resolves.toBe(false);
    });

    it("refuses as an enterprise plan requirement naming the feature", () => {
      const refusal = entitlementsOn(plan("LAUNCH", true)).refusal?.({
        entitlement: "enterprise",
        feature: "Audit log export",
      });

      expect(refusal).toMatchObject({ code: "enterprise_plan_required" });
    });
  });

  describe("given enterprise asked of a project", () => {
    function projectEntitlementsOn(active: Plan) {
      const asked: string[] = [];
      const getScope: AuthzApi["getScope"] = async (ids) => {
        if (ids.projectId === "project-1") {
          return { type: "project", id: "project-1", teamId: "team-1", organizationId: "org-1" };
        }
        throw new AuthzScopeNotFoundError(ids);
      };
      const entitlements = ApiDoorService.create({
        ...peers,
        authz: { ...peers.authz, getScope },
        entitlements: {
          getActivePlan: async ({ organizationId }) => {
            asked.push(organizationId);
            return active;
          },
        },
      }).door().entitlements;

      return { asked, entitlements };
    }

    /** @scenario "A project-scoped Enterprise gate below Enterprise answers 402 enterprise_plan_required" */
    it("reads the plan of the organization holding the project, refusing below Enterprise", async () => {
      const below = projectEntitlementsOn(plan("LAUNCH", true));

      await expect(
        below.entitlements.holds({
          entitlement: "enterprise",
          scope: { tier: "project", id: "project-1" },
        }),
      ).resolves.toBe(false);
      expect(below.asked).toEqual(["org-1"]);
      expect(
        below.entitlements.refusal?.({ entitlement: "enterprise", feature: "BRAIDS" }),
      ).toMatchObject({ code: "enterprise_plan_required" });
    });

    /** @scenario "A project-scoped Enterprise gate below Enterprise answers 402 enterprise_plan_required" */
    it("holds on an Enterprise organization, and not for a project authz cannot resolve", async () => {
      const enterprise = projectEntitlementsOn(plan("ENTERPRISE", false));

      await expect(
        enterprise.entitlements.holds({
          entitlement: "enterprise",
          scope: { tier: "project", id: "project-1" },
        }),
      ).resolves.toBe(true);
      await expect(
        enterprise.entitlements.holds({
          entitlement: "enterprise",
          scope: { tier: "project", id: "project-gone" },
        }),
      ).resolves.toBe(false);
      expect(enterprise.asked).toEqual(["org-1"]);
    });
  });
});

describe("the platform question", () => {
  function platformDoor(holds: boolean) {
    const can = vi.fn<AuthzApi["can"]>(async () => holds);
    const { authz } = ApiDoorService.create({ ...peers, authz: { ...peers.authz, can } }).door();

    return { authz, can };
  }

  describe("given an operator holding the platform grant", () => {
    it("asks authz for that person at the platform, and admits", async () => {
      const { authz, can } = platformDoor(true);

      await expect(
        authz.getPlatformDecision?.({ userId: "operator-1", permission: "ops:view" }),
      ).resolves.toEqual({ permitted: true });
      expect(can).toHaveBeenCalledWith({
        principal: { type: "user", id: "operator-1" },
        permission: "ops:view",
        scope: { type: "platform" },
      });
    });
  });

  describe("given a person without it", () => {
    it("answers not permitted", async () => {
      const { authz } = platformDoor(false);

      await expect(
        authz.getPlatformDecision?.({ userId: "user-1", permission: "ops:manage" }),
      ).resolves.toEqual({ permitted: false });
    });
  });
});

describe("the tRPC audit sink", () => {
  function auditedDoor() {
    const record = vi.fn<ApiDoorPeers["auditLog"]["record"]>(async () => ({
      id: "audit-1",
      occurredAt: 0,
    }));
    const getScope: AuthzApi["getScope"] = async (ids) => {
      if (ids.projectId === "project-1") {
        return { type: "project", id: "project-1", teamId: "team-1", organizationId: "org-1" };
      }
      if (ids.teamId === "team-1") return { type: "team", id: "team-1", organizationId: "org-1" };
      throw new AuthzScopeNotFoundError(ids);
    };
    const { audit } = ApiDoorService.create({
      ...peers,
      authz: { ...peers.authz, getScope },
      auditLog: { record },
    }).door();

    return { trpc: audit.trpc, record };
  }

  describe("given a project a row is audited against", () => {
    it("names the project's organization", async () => {
      const { trpc } = auditedDoor();

      await expect(trpc.organizationOf?.({ tier: "project", id: "project-1" })).resolves.toBe(
        "org-1",
      );
    });

    it("names no organization for a project it does not hold, rather than failing the call", async () => {
      const { trpc } = auditedDoor();

      await expect(trpc.organizationOf?.({ tier: "project", id: "project-gone" })).resolves.toBe(
        null,
      );
    });
  });

  describe("given a team a row is audited against", () => {
    it("names the team's organization", async () => {
      const { trpc } = auditedDoor();

      await expect(trpc.organizationOf?.({ tier: "team", id: "team-1" })).resolves.toBe("org-1");
    });
  });

  describe("given a row that names its target", () => {
    it("records the target and metadata beside the scope", async () => {
      const { trpc, record } = auditedDoor();

      await trpc.record({
        userId: "user-1",
        action: "instantEval.enable",
        organizationId: "org-1",
        projectId: "project-1",
        targetKind: "organization",
        targetId: "org-1",
        metadata: { impersonatorId: "admin-1" },
      });

      expect(record).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: "org-1",
          projectId: "project-1",
          targetKind: "organization",
          targetId: "org-1",
          metadata: { impersonatorId: "admin-1", channel: "app" },
        }),
      );
    });
  });

  describe("given a row that says where the call came from", () => {
    /** @scenario "A recorded mutation keeps where it came from and who really made it" */
    it("records the address, the user agent and the operator in their own columns", async () => {
      const { trpc, record } = auditedDoor();

      await trpc.record({
        userId: "user-1",
        action: "project.rename",
        actorUserId: "admin-1",
        ipAddress: "203.0.113.7",
        userAgent: "Mozilla/5.0 (audit test)",
      });

      expect(record).toHaveBeenCalledWith(
        expect.objectContaining({
          actorUserId: "admin-1",
          ipAddress: "203.0.113.7",
          userAgent: "Mozilla/5.0 (audit test)",
        }),
      );
    });
  });
});

describe("the REST audit sink", () => {
  function auditedDoor() {
    const record = vi.fn<ApiDoorPeers["auditLog"]["record"]>(async () => ({
      id: "audit-1",
      occurredAt: 0,
    }));
    const getScope: AuthzApi["getScope"] = async (ids) => {
      if (ids.projectId === "project-1") {
        return { type: "project", id: "project-1", teamId: "team-1", organizationId: "org-1" };
      }
      throw new AuthzScopeNotFoundError(ids);
    };
    const { audit } = ApiDoorService.create({
      ...peers,
      authz: { ...peers.authz, getScope },
      auditLog: { record },
    }).door();

    return { rest: audit.rest, record };
  }
  const row = {
    actorId: "user-1",
    action: "prompts.update",
    scope: { tier: "project", id: "project-1" },
    params: {},
    resultId: "prompt-1",
  } as const;

  describe("given a row whose scope came from the key, not the path", () => {
    it("names the project and the organization holding it", async () => {
      const { rest, record } = auditedDoor();

      await rest.record(row);

      expect(record).toHaveBeenCalledWith(
        expect.objectContaining({ organizationId: "org-1", projectId: "project-1" }),
      );
    });

    it("names the organization of an organization scope", async () => {
      const { rest, record } = auditedDoor();

      await rest.record({ ...row, scope: { tier: "organization", id: "org-2" } });

      expect(record).toHaveBeenCalledWith(expect.objectContaining({ organizationId: "org-2" }));
    });
  });

  describe("given a row that says where the call came from", () => {
    it("records the address, the user agent and the operator in their own columns", async () => {
      const { rest, record } = auditedDoor();

      await rest.record({
        ...row,
        impersonatorId: "admin-1",
        ipAddress: "203.0.113.7",
        userAgent: "Mozilla/5.0 (audit test)",
      });

      expect(record).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: "user-1",
          actorUserId: "admin-1",
          metadata: { channel: "api", impersonatorId: "admin-1" },
          ipAddress: "203.0.113.7",
          userAgent: "Mozilla/5.0 (audit test)",
        }),
      );
    });
  });

  describe("given a service key acting as nobody", () => {
    it("names the key as apikey:<id>", async () => {
      const { rest, record } = auditedDoor();

      await rest.record({ ...row, actorId: null, apiKeyId: "key-9" });

      const [entry] = record.mock.calls[0] ?? [];
      expect(entry).toMatchObject({ userId: "apikey:key-9", metadata: { channel: "api" } });
    });
  });

  describe("given a personal key", () => {
    it("names its person with the key beside them", async () => {
      const { rest, record } = auditedDoor();

      await rest.record({ ...row, apiKeyId: "key-9" });

      expect(record).toHaveBeenCalledWith(
        expect.objectContaining({
          userId: "user-1",
          metadata: { channel: "api", apiKeyId: "key-9" },
        }),
      );
    });
  });
});

describe("the door's organization of a scope", () => {
  const getScope: AuthzApi["getScope"] = async (ids) => {
    if (ids.projectId === "project-1") {
      return { type: "project", id: "project-1", teamId: "team-1", organizationId: "org-1" };
    }
    if (ids.teamId === "team-1") return { type: "team", id: "team-1", organizationId: "org-1" };
    throw new AuthzScopeNotFoundError(ids);
  };
  const { authz } = ApiDoorService.create({ ...peers, authz: { ...peers.authz, getScope } }).door();

  it("answers the organization holding a project", async () => {
    await expect(authz.organizationOf?.({ tier: "project", id: "project-1" })).resolves.toBe(
      "org-1",
    );
  });

  it("answers the organization holding a team", async () => {
    await expect(authz.organizationOf?.({ tier: "team", id: "team-1" })).resolves.toBe("org-1");
  });

  it("answers null for a scope authz does not know", async () => {
    await expect(authz.organizationOf?.({ tier: "project", id: "project-gone" })).resolves.toBe(
      null,
    );
  });
});

describe("the organization's second-factor gate (Q184)", () => {
  const getScope: AuthzApi["getScope"] = async (ids) => {
    if (ids.projectId === "project-1") {
      return { type: "project", id: "project-1", teamId: "team-1", organizationId: "org-1" };
    }
    if (ids.projectId === "project-own") {
      return { type: "project", id: "project-own", teamId: "team-own", organizationId: "org-1" };
    }
    throw new AuthzScopeNotFoundError(ids);
  };
  function gate({ offered, satisfied }: { offered: boolean; satisfied: boolean }) {
    const asked: { standings: unknown[]; personal: unknown[] } = { standings: [], personal: [] };
    const { authz } = ApiDoorService.create({
      ...peers,
      twoStep: { offersTwoStepVerification: () => offered },
      identity: {
        getOrganizationMfaStanding: async (input) => {
          asked.standings.push(input);
          return {
            organizationId: input.organizationId,
            organizationName: "Acme",
            required: true,
            satisfaction: satisfied
              ? { satisfied: true, by: "account_enrollment" }
              : { satisfied: false, by: "none" },
            holdsPasskey: false,
          };
        },
      },
      authz: { ...peers.authz, getScope },
      organizations: {
        ...peers.organizations,
        findPersonalTeamOwners: async (input) => {
          asked.personal.push(input);
          return input.teamIds
            .filter((teamId) => teamId === "team-own")
            .map((teamId) => ({ teamId, ownerUserId: "sam" }));
        },
      },
    }).door();
    if (!authz.assertSecondFactor) throw new Error("the door asks the second-factor gate");
    return { authz, asked };
  }
  const at = (tier: "organization" | "project" | "team", id: string) => ({
    userId: "sam",
    sessionId: "session-1",
    organizationId: "org-1",
    scope: { tier, id },
  });

  describe("given the deployment does not offer two-step verification", () => {
    it("admits without reading anything", async () => {
      const { authz, asked } = gate({ offered: false, satisfied: false });

      await expect(authz.assertSecondFactor?.(at("project", "project-1"))).resolves.toBeUndefined();
      expect(asked).toEqual({ standings: [], personal: [] });
    });
  });

  describe("given a member who can prove a second factor on this session", () => {
    it("admits after one standing read, asking no personal-workspace question", async () => {
      const { authz, asked } = gate({ offered: true, satisfied: true });

      await expect(authz.assertSecondFactor?.(at("project", "project-1"))).resolves.toBeUndefined();
      expect(asked.standings).toEqual([
        { userId: "sam", organizationId: "org-1", sessionId: "session-1" },
      ]);
      expect(asked.personal).toEqual([]);
    });
  });

  describe("given a member the organization holds at the gate", () => {
    it("refuses the organization's shared project with identity_mfa_enrollment_required", async () => {
      const { authz } = gate({ offered: true, satisfied: false });

      await expect(authz.assertSecondFactor?.(at("project", "project-1"))).rejects.toMatchObject({
        code: "identity_mfa_enrollment_required",
        httpStatus: 403,
      });
    });

    it("refuses the organization itself", async () => {
      const { authz, asked } = gate({ offered: true, satisfied: false });

      await expect(authz.assertSecondFactor?.(at("organization", "org-1"))).rejects.toMatchObject({
        code: "identity_mfa_enrollment_required",
      });
      expect(asked.personal).toEqual([]);
    });

    it("admits their own personal workspace's project", async () => {
      const { authz, asked } = gate({ offered: true, satisfied: false });

      await expect(
        authz.assertSecondFactor?.(at("project", "project-own")),
      ).resolves.toBeUndefined();
      expect(asked.personal).toEqual([{ organizationId: "org-1", teamIds: ["team-own"] }]);
    });

    it("admits their own personal team", async () => {
      const { authz } = gate({ offered: true, satisfied: false });

      await expect(authz.assertSecondFactor?.(at("team", "team-own"))).resolves.toBeUndefined();
    });
  });

  describe("given a batch over two projects of one organization", () => {
    /** @scenario "A batch over several projects of one organization reads the standing once" */
    it("reads the standing once and still applies the personal exemption per scope", async () => {
      const { authz, asked } = gate({ offered: true, satisfied: false });

      const [own, other] = await Promise.allSettled([
        authz.assertSecondFactor?.(at("project", "project-own")),
        authz.assertSecondFactor?.(at("project", "project-1")),
      ]);

      expect(asked.standings).toHaveLength(1);
      expect(own?.status).toBe("fulfilled");
      expect(other).toMatchObject({
        status: "rejected",
        reason: { code: "identity_mfa_enrollment_required" },
      });
    });

    it("keeps nothing once the read settles, so a later request reads afresh", async () => {
      const { authz, asked } = gate({ offered: true, satisfied: true });

      await authz.assertSecondFactor?.(at("project", "project-1"));
      await authz.assertSecondFactor?.(at("project", "project-1"));

      expect(asked.standings).toHaveLength(2);
    });
  });
});

describe("the door's review hold (ADR-223 decision 3)", () => {
  function held(underReview: readonly string[], { selfHosted = false } = {}) {
    const asked: string[] = [];
    const { authz } = ApiDoorService.create({
      ...peers,
      selfHosted,
      organizations: {
        ...peers.organizations,
        isUnderReview: async ({ userId }) => {
          asked.push(userId);
          return underReview.includes(userId);
        },
        isOrganizationUnderReview: async ({ organizationId }) => {
          asked.push(organizationId);
          return underReview.includes(organizationId);
        },
      },
    }).door();
    return {
      assertReviewSettled: (input: Parameters<typeof authz.assertReviewSettled>[0]) =>
        authz.assertReviewSettled(input),
      asked,
    };
  }

  describe("given a person whose account waits on review", () => {
    /** @scenario "In enforce mode an account under review is refused the doors that spend, mint a credential or send to a URL" */
    it("refuses with account_under_review, asking organization by user id", async () => {
      const { assertReviewSettled, asked } = held(["user-unsure"]);

      await expect(assertReviewSettled({ userId: "user-unsure" })).rejects.toMatchObject({
        code: "account_under_review",
        httpStatus: 403,
        meta: expect.not.objectContaining({ deployment: "self_hosted" }),
      });
      expect(asked).toEqual(["user-unsure"]);
    });

    /** @scenario "In enforce mode an account under review is refused the doors that spend, mint a credential or send to a URL" */
    it("sends the person to their administrator on a self-hosted install", async () => {
      const { assertReviewSettled } = held(["user-unsure"], { selfHosted: true });

      await expect(assertReviewSettled({ userId: "user-unsure" })).rejects.toMatchObject({
        code: "account_under_review",
        meta: { deployment: "self_hosted" },
      });
    });
  });

  describe("given a person whose account does not wait on review", () => {
    it("admits", async () => {
      const { assertReviewSettled } = held(["user-unsure"]);

      await expect(assertReviewSettled({ userId: "user-allowed" })).resolves.toBeUndefined();
    });
  });

  describe("given a key with no person behind it, in an organization its founder holds", () => {
    /** @scenario "A key with no person behind it is held while the organization's founder waits on review" */
    it("refuses with account_under_review, asking organization by organization id", async () => {
      const { assertReviewSettled, asked } = held(["org-held"]);

      await expect(assertReviewSettled({ organizationId: "org-held" })).rejects.toMatchObject({
        code: "account_under_review",
        httpStatus: 403,
      });
      await expect(assertReviewSettled({ organizationId: "org-free" })).resolves.toBeUndefined();
      expect(asked).toEqual(["org-held", "org-free"]);
    });
  });

  describe("given a key with no person behind it that somebody made", () => {
    const madeBy = (findById: ApiDoorPeers["apiKeys"]["findById"]) => {
      const asked: (readonly string[] | undefined)[] = [];
      const { authz } = ApiDoorService.create({
        ...peers,
        apiKeys: { ...peers.apiKeys, findById },
        organizations: {
          ...peers.organizations,
          isOrganizationUnderReview: async ({ organizationId, keyPeople }) => {
            if (organizationId === "org-paying") return false;
            const people = await keyPeople?.();
            asked.push(people);
            return people?.includes("user-maker") === true;
          },
        },
      }).door();
      return { authz, asked };
    };

    /** @scenario "A key made by a person who is held later is held with them" */
    it("asks organization about the person who made it", async () => {
      const { authz, asked } = madeBy(async ({ id }) =>
        createApiFixture<ApiKey>({ id, createdByUserId: id === "key-1" ? "user-maker" : null }),
      );

      await expect(
        authz.assertReviewSettled({ organizationId: "org-1", apiKeyId: "key-1" }),
      ).rejects.toMatchObject({ code: "account_under_review" });
      await expect(
        authz.assertReviewSettled({ organizationId: "org-1", apiKeyId: "key-old" }),
      ).resolves.toBeUndefined();
      expect(asked).toEqual([["user-maker"], []]);
    });

    /** @scenario "A key made by a person who is held later is held with them" */
    it("asks about the person the key descends from as well as the one who made it", async () => {
      const { authz, asked } = madeBy(async ({ id }) =>
        createApiFixture<ApiKey>({
          id,
          userId: null,
          createdByUserId: "user-second",
          lineageUserId: "user-maker",
        }),
      );

      await expect(
        authz.assertReviewSettled({ organizationId: "org-1", apiKeyId: "key-1" }),
      ).rejects.toMatchObject({ code: "account_under_review" });
      expect(asked).toEqual([["user-second", "user-maker"]]);
    });

    /** @scenario "The people behind a key are read only where one of them could be held" */
    it("reads no key where organization can hold none, so an unreadable one refuses nothing", async () => {
      const findById = vi.fn(() => Promise.reject(new Error("the key store is down")));
      const { authz } = madeBy(findById);

      await expect(
        authz.assertReviewSettled({
          organizationId: "org-paying",
          apiKeyId: "key-1",
          failClosed: true,
        }),
      ).resolves.toBeUndefined();
      expect(findById).not.toHaveBeenCalled();
    });

    /** @scenario "A virtual key or a LangWatch API key is held at the LangWatch models with the people behind it" */
    it("asks about the people a route read from its signed key, reading no API key", async () => {
      const findById = vi.fn(async () => null);
      const { authz, asked } = madeBy(findById);

      await expect(
        authz.assertReviewSettled({
          organizationId: "org-1",
          keyPeople: async () => ["user-second", "user-maker"],
        }),
      ).rejects.toMatchObject({ code: "account_under_review" });
      expect(asked).toEqual([["user-second", "user-maker"]]);
      expect(findById).not.toHaveBeenCalled();
    });

    /** @scenario "A key's maker who cannot be read refuses a mint and lets spending through" */
    it("refuses a mint and answers for the founder alone when the maker cannot be read", async () => {
      const { authz, asked } = madeBy(() => Promise.reject(new Error("the key store is down")));
      const key = { organizationId: "org-1", apiKeyId: "key-1" };

      await expect(authz.assertReviewSettled({ ...key, failClosed: true })).rejects.toThrow(
        "the key store is down",
      );
      await expect(authz.assertReviewSettled(key)).resolves.toBeUndefined();
      expect(asked).toEqual([[]]);
    });
  });

  describe("given a declaration that mints a credential", () => {
    /** @scenario "A review read that fails holds a credential mint and lets spending and sending through" */
    it("asks organization to hold the caller should the review not be read; spending asks not to", async () => {
      const asked: unknown[] = [];
      const unread = async (input: { failClosed?: boolean }) => {
        asked.push(input);
        return input.failClosed === true;
      };
      const { authz } = ApiDoorService.create({
        ...peers,
        organizations: {
          ...peers.organizations,
          isUnderReview: unread,
          isOrganizationUnderReview: unread,
        },
      }).door();

      await expect(
        authz.assertReviewSettled({ userId: "user-1", failClosed: true }),
      ).rejects.toMatchObject({ code: "account_under_review" });
      await expect(authz.assertReviewSettled({ userId: "user-1" })).resolves.toBeUndefined();
      await expect(
        authz.assertReviewSettled({ organizationId: "org-1", failClosed: true }),
      ).rejects.toMatchObject({ code: "account_under_review" });
      expect(asked).toEqual([
        { userId: "user-1", failClosed: true, runsCode: false },
        { userId: "user-1", failClosed: false, runsCode: false },
        {
          organizationId: "org-1",
          keyPeople: expect.any(Function),
          failClosed: true,
          runsCode: false,
        },
      ]);
    });

    /** @scenario "Every door that reaches the workflow runner carries the runsCode mark" */
    it("asks organization with the runner gate for a declaration that runs code", async () => {
      const asked: unknown[] = [];
      const gated = async (input: { runsCode?: boolean }) => {
        asked.push(input);
        return input.runsCode === true;
      };
      const { authz } = ApiDoorService.create({
        ...peers,
        organizations: {
          ...peers.organizations,
          isUnderReview: gated,
          isOrganizationUnderReview: gated,
        },
      }).door();

      await expect(
        authz.assertReviewSettled({ userId: "user-1", runsCode: true }),
      ).rejects.toMatchObject({ code: "account_under_review" });
      await expect(
        authz.assertReviewSettled({ organizationId: "org-1", runsCode: true }),
      ).rejects.toMatchObject({ code: "account_under_review" });
      await expect(authz.assertReviewSettled({ userId: "user-1" })).resolves.toBeUndefined();
      expect(asked).toEqual([
        { userId: "user-1", failClosed: false, runsCode: true },
        {
          organizationId: "org-1",
          keyPeople: expect.any(Function),
          failClosed: false,
          runsCode: true,
        },
        { userId: "user-1", failClosed: false, runsCode: false },
      ]);
    });
  });
});
