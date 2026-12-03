/**
 * @vitest-environment node
 * `GET`/`POST /api/projects`: main's statuses and bodies over the real api-key app. Authz's grant
 * reach is the double's own ledger, so these prove what the route asks of authz, not its rules.
 * Spec: specs/projects/projects-management-door.feature
 */

import {
  bindMiddlewareContext,
  canonicalErrorResponse,
  createRestRuntime,
  ForbiddenError,
  UnauthorizedError,
} from "@langwatch/api/rest";
import {
  type AuthzAccessBinding,
  type AuthzApi,
  type AuthzStanding,
  permissionsConferred,
} from "@langwatch/authz-contract";
import type { OrganizationApi } from "@langwatch/organization-contract";
import { LocalFeatureApis } from "@langwatch/process";
import {
  PersonalWorkspaceBoundaryError,
  ProjectSlugConflictError,
  TeamNotInOrganizationError,
  type Project,
  type ProjectApi,
  type ProjectWithTeam,
} from "@langwatch/project-contract";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { MemorySharedCredentialStore } from "@langwatch/secrets/shared-credential";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { Temporal } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { ApiKeyModule } from "../../app/api-key.app.ts";
import { MemoryApiKeyChannels } from "../../channels/memory/memory.api-key.channels.ts";
import { MemoryApiKeyAnswerCacheRepository } from "../../repositories/memory/memory.api-key-answer-cache.repository.ts";
import { MemoryApiKeyDatabase } from "../../repositories/memory/memory.api-key.database.ts";
import { MemoryApiKeyRepository } from "../../repositories/memory/memory.api-key.repository.ts";
import { MemorySigningKeyUsageRepository } from "../../repositories/memory/memory.signing-key-usage.repository.ts";
import { MemorySigningKeyRepository } from "../../repositories/memory/memory.signing-key.repository.ts";
import { ApiKeyTokenService } from "../../services/api-key-token.service.ts";
import { apiKeyProjectsRest, ApiKeyProjectsDoorApi } from "../api-key-projects.rest.ts";
import { apiKeyRestCredential } from "../api-key.rest.ts";

const ORGANIZATION_ID = "organization-1";
const USER_ID = "user-1";
const CREDENTIAL = "organization-credential";
const NOW = new Date("2026-08-24T00:00:00.000Z");
const JOINED = Temporal.Instant.from("2026-08-24T00:00:00Z");

const EVERY_PERMISSION = ["project:create", "project:view"] as const;

type Grant = Pick<AuthzAccessBinding, "role" | "scopeType" | "scopeId">;

const ORGANIZATION_ADMIN: Grant = {
  role: "ADMIN",
  scopeType: "ORGANIZATION",
  scopeId: ORGANIZATION_ID,
};

function project(overrides: Partial<Project> = {}): Project {
  return {
    id: "project_1",
    name: "My Test Project",
    slug: "my-test-project",
    apiKey: "sk-lw-base-key-of-the-project",
    lwqlKey: "lwql-key",
    teamId: "team-1",
    language: "python",
    framework: "langchain",
    kind: "application",
    firstMessage: false,
    integrated: false,
    createdAt: NOW,
    updatedAt: NOW,
    userLinkTemplate: null,
    traceSharingEnabled: false,
    presenceEnabled: false,
    s3Endpoint: null,
    s3AccessKeyId: null,
    s3SecretAccessKey: null,
    s3Bucket: null,
    archivedAt: null,
    isPersonal: false,
    ownerUserId: null,
    personalFeatures: null,
    departmentId: null,
    langyEgressAllowlist: null,
    lastCodingAgentSessionAt: null,
    lastCodingAgentPullRequestAt: null,
    ...overrides,
  };
}

function withTeam(stored: Project): ProjectWithTeam {
  return {
    ...stored,
    team: {
      id: stored.teamId,
      name: stored.teamId,
      slug: stored.teamId,
      organizationId: ORGANIZATION_ID,
      createdAt: NOW,
      updatedAt: NOW,
      archivedAt: null,
      isPersonal: false,
      ownerUserId: null,
      departmentId: null,
    },
  };
}

/** The organisation's grants, as the authz double holds and answers them. */
function grantsLedger() {
  const bindings: AuthzAccessBinding[] = [];
  const grant = ({ apiKeyId, grant: given }: { apiKeyId: string; grant: Grant }) => {
    bindings.push({
      id: `binding-${bindings.length + 1}`,
      organizationId: ORGANIZATION_ID,
      userId: null,
      groupId: null,
      apiKeyId,
      customRoleId: null,
      createdAt: NOW,
      expiresAt: null,
      user: null,
      group: null,
      apiKey: null,
      customRole: null,
      ...given,
    });
  };
  /** What a key's grants confer on one scope, an organisation grant reaching every scope in it. */
  const heldBy = ({ apiKeyId, scopeId }: { apiKeyId: string; scopeId: string }) =>
    bindings
      .filter(
        (binding) =>
          binding.apiKeyId === apiKeyId &&
          (binding.scopeId === scopeId || binding.scopeType === "ORGANIZATION"),
      )
      .flatMap((binding) =>
        permissionsConferred({
          role: binding.role,
          scopeType: binding.scopeType,
          customPermissions: [],
        }),
      );

  return { bindings, grant, heldBy };
}

/** The projects the project double holds, and who asked for each. */
function projectTable(seed: readonly Project[]) {
  const projects = new Map(seed.map((row) => [row.id, row]));
  const requestedBy = new Map<string, string | null>();
  const createInOrganization: ProjectApi["createInOrganization"] = async (input) => {
    if (input.organizationId !== ORGANIZATION_ID) {
      throw new TeamNotInOrganizationError("Team does not belong to this organization");
    }
    const created = project({
      id: `project_${projects.size + 1}`,
      name: input.name,
      slug: input.name.toLowerCase().replaceAll(" ", "-"),
      teamId:
        input.teamId ?? `team-${(input.newTeamName ?? "").toLowerCase().replaceAll(" ", "-")}`,
      language: input.language,
      framework: input.framework,
    });
    projects.set(created.id, created);
    requestedBy.set(created.id, input.userId);
    return created;
  };
  const listByOrganization: ProjectApi["listByOrganization"] = async (input) => {
    const hidden = new Set<string>(input.hiddenKinds ?? []);
    const visible = [...projects.values()].filter(
      (row) =>
        !hidden.has(row.kind) &&
        (input.projectIds === undefined || input.projectIds.includes(row.id)),
    );
    const start = (input.page - 1) * input.limit;
    return {
      data: visible.slice(start, start + input.limit),
      pagination: { page: input.page, limit: input.limit, total: visible.length },
    };
  };
  const listActiveByScopes: ProjectApi["listActiveByScopes"] = async (input) => ({
    data: [...projects.values()].filter(
      (row) =>
        input.organizationWide ||
        input.projectIds.includes(row.id) ||
        input.teamIds.includes(row.teamId),
    ),
    hasMore: false,
  });
  const getWithTeam: ProjectApi["getWithTeam"] = async (id) => {
    const stored = projects.get(id);
    if (!stored) throw new Error(`no project ${id}`);
    return withTeam(stored);
  };

  return {
    projects,
    requestedBy,
    createInOrganization,
    listByOrganization,
    listActiveByScopes,
    getWithTeam,
  };
}

/**
 * The family over the real api-key application and memory repositories, bound to the door
 * token and reached through the same operations-only proxy `transport-mounting` uses at boot.
 */
async function mount(
  options: {
    projects?: readonly Project[];
    createInOrganization?: ProjectApi["createInOrganization"];
    granted?: readonly string[];
    /** The key owner's organisation role; `null` for a non-member. */
    ownerRole?: string | null;
    /** The key's owner; `null` for a service key. */
    ownerUserId?: string | null;
    /** What the presented key itself holds. */
    credentialGrants?: readonly Grant[];
  } = {},
) {
  const ownerRole = options.ownerRole === undefined ? "ADMIN" : options.ownerRole;
  const ownerUserId = options.ownerUserId === undefined ? USER_ID : options.ownerUserId;
  const database = MemoryApiKeyDatabase.create();
  const apiKeys = MemoryApiKeyRepository.create({ memory: database });
  const ledger = grantsLedger();
  const table = projectTable(options.projects ?? []);

  const standing: AuthzApi["getStanding"] = async ({ organizationId }): Promise<AuthzStanding> => ({
    person: true,
    organization: organizationId === ORGANIZATION_ID,
  });
  const authorization = createApiFixture<AuthzApi>(
    {
      getStanding: standing,
      can: async ({ principal, permission, scope }) =>
        principal.type === "apiKey" &&
        ledger
          .heldBy({ apiKeyId: principal.id ?? "", scopeId: "id" in scope ? scope.id : "" })
          .includes(permission),
      canBatchByIds: async ({ principal, permission, projects }) => ({
        teams: new Map(),
        projects: new Map(
          projects.map(({ projectId }) => [
            projectId,
            principal.type === "apiKey" &&
              ledger
                .heldBy({ apiKeyId: principal.id ?? "", scopeId: projectId })
                .includes(permission),
          ]),
        ),
        organizationRole: null,
      }),
      findPermissionsBeyondCaller: async ({ caller, scope, permissions }) => {
        if (caller.type === "user") return caller.id === USER_ID ? [] : permissions;
        if (caller.type !== "apiKey") return permissions;
        const held = ledger.heldBy({ apiKeyId: caller.id ?? "", scopeId: scope.id });
        return permissions.filter((permission) => !held.includes(permission));
      },
      attachBindings: async ({ bindings }) => {
        for (const binding of bindings) {
          if (!("apiKeyId" in binding.principal)) continue;
          ledger.grant({ apiKeyId: binding.principal.apiKeyId, grant: binding });
        }
        return { attached: bindings.map((binding) => binding.bindingId), duplicates: [] };
      },
      listApiKeyBindings: async ({ organizationId, apiKeyIds }) =>
        ledger.bindings.filter(
          (binding) =>
            binding.organizationId === organizationId && apiKeyIds.includes(binding.apiKeyId ?? ""),
        ),
    },
    "AuthzApi",
  );
  const app = await ApiKeyModule.create({
    repositories: {
      apiKeys,
      answers: MemoryApiKeyAnswerCacheRepository.create(),
      sandboxKeys: MemorySharedCredentialStore.create(),
      runKeys: MemorySharedCredentialStore.create(),
      signingKeys: MemorySigningKeyRepository.create(),
      signingKeyUsage: MemorySigningKeyUsageRepository.create(),
    },
    channels: MemoryApiKeyChannels.create(),
    dependencies: {
      authorization,
      organizations: createApiFixture<OrganizationApi>(
        {
          isMember: async ({ organizationId, userId }) =>
            ownerRole !== null && organizationId === ORGANIZATION_ID && userId === USER_ID,
          getMember: async ({ organizationId, userId }) => ({
            userId,
            organizationId,
            role: ownerRole ?? "MEMBER",
            disabledAt: null,
            createdAt: JOINED,
            updatedAt: JOINED,
            user: { id: userId, name: null, email: null },
            teams: [],
          }),
        },
        "OrganizationApi",
      ),
      projects: createApiFixture<ProjectApi>(
        {
          createInOrganization: options.createInOrganization ?? table.createInOrganization,
          listByOrganization: table.listByOrganization,
          listActiveByScopes: table.listActiveByScopes,
          getWithTeam: table.getWithTeam,
          findPersonalWorkspaceOwner: async () => null,
        },
        "ProjectApi",
      ),
    },
    secrets: SecretsResolver.over(
      SecretsChain.start({ environment: { API_KEY_PEPPER: "pepper" } }).withEnv(),
    ).scopeTo("api-key", Object.values(ApiKeyModule.secrets)),
  });

  const generated = ApiKeyTokenService.create("pepper").generate();
  const credential = await apiKeys.create({
    name: "organisation credential",
    description: null,
    lookupId: generated.lookupId,
    hashedSecret: generated.hashedSecret,
    permissionMode: "all",
    userId: ownerUserId,
    createdByUserId: ownerUserId,
    organizationId: ORGANIZATION_ID,
    expiresAt: null,
    ingestSourceType: null,
    ingestionTemplateId: null,
    startsDisabled: false,
    grants: [],
  });
  for (const grant of options.credentialGrants ?? [ORGANIZATION_ADMIN]) {
    ledger.grant({ apiKeyId: credential.id, grant });
  }

  const apis = new LocalFeatureApis();
  apis.declare(ApiKeyProjectsDoorApi);
  apis.bind(ApiKeyProjectsDoorApi, app);
  apis.ready();
  const granted = new Set<string>(options.granted ?? EVERY_PERMISSION);

  const admit = (request: Request) => {
    if (request.headers.get("Authorization") !== `Bearer ${CREDENTIAL}`) {
      throw new UnauthorizedError("Invalid credential");
    }

    return {
      actor: { type: "user", id: USER_ID } as const,
      scope: { tier: "organization", id: ORGANIZATION_ID } as const,
    };
  };

  const runtime = createRestRuntime({
    audit: { record: async () => {} },
    authorization: restTestAuthorization(),
    identity: {
      identify: ({ request }) => admit(request),
      authenticate: ({ request, permission }) => {
        const caller = admit(request);
        if (!granted.has(permission)) throw new ForbiddenError("Missing permission");

        return caller;
      },
    },
  });

  const hono = runtime.mount(apiKeyProjectsRest.router(), {
    app: () => apis.reference(ApiKeyProjectsDoorApi),
    onError: canonicalErrorResponse,
    middlewareContext: [
      bindMiddlewareContext(apiKeyRestCredential, () => ({
        apiKeyId: credential.id,
        userId: ownerUserId,
      })),
    ],
  });

  const send = (
    path: string,
    init: { method?: string; body?: unknown; credential?: string } = {},
  ) =>
    hono.fetch(
      new Request(`http://api.test${path}`, {
        method: init.method ?? "GET",
        headers: {
          Authorization: `Bearer ${init.credential ?? CREDENTIAL}`,
          "Content-Type": "application/json",
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      }),
    );

  return {
    hono,
    send,
    credentialId: credential.id,
    rows: () => database.keys(),
    bindings: ledger.bindings,
    projects: table.projects,
    requestedBy: table.requestedBy,
  };
}

const BODY = {
  name: "My Test Project",
  teamId: "team-1",
  language: "python",
  framework: "langchain",
};

async function listedIds(response: Response): Promise<unknown[]> {
  const body = (await response.json()) as { data: { id: string }[] };
  return body.data.map((row) => row.id);
}

describe("the projects collection, served by api-key", () => {
  describe("given the declaration a process mounts", () => {
    const declaration = apiKeyProjectsRest.router();

    it("keeps project's paths, operation ids, permissions and statuses", () => {
      expect(
        declaration.routes.map((route) => [
          route.method,
          route.path,
          route.operation,
          route.permission ?? route.access?.kind,
          route.status,
          route.sharedPath?.owner,
        ]),
      ).toEqual([
        ["get", "/api/projects", "listProjects", "authenticated", undefined, "project"],
        ["post", "/api/projects", "createProject", "project:create", 201, "project"],
      ]);
      expect([declaration.credential, declaration.addressing, declaration.v1Twin]).toEqual([
        "organization",
        "literal",
        true,
      ]);
    });
  });

  describe("given no credential", () => {
    it("refuses before the request reaches the application, and creates nothing", async () => {
      const { hono, projects, rows } = await mount();

      const response = await hono.request("/api/projects", { method: "POST", body: "{}" });

      expect(response.status).toBe(401);
      expect(projects.size).toBe(0);
      expect(rows()).toHaveLength(1);
    });

    it("refuses a credential it does not recognise", async () => {
      const { send } = await mount();

      expect((await send("/api/projects", { credential: "sk-lw-invalid_token" })).status).toBe(401);
    });
  });

  describe("when the caller uses the /api/v1 path", () => {
    it.each(["/api/projects", "/api/v1/projects"])("lists at %s the same", async (path) => {
      const { send } = await mount({ projects: [project()] });

      const response = await send(path);

      expect(response.status).toBe(200);
      expect(await listedIds(response)).toEqual(["project_1"]);
    });
  });

  describe("when a project is provisioned", () => {
    /** @scenario "provisioning answers with a service key and never the base key" */
    it("answers 201 with a freshly minted service key and no base key", async () => {
      const { send, rows, bindings, requestedBy, credentialId } = await mount();

      const response = await send("/api/projects", { method: "POST", body: BODY });

      expect(response.status).toBe(201);
      const body = (await response.json()) as Record<string, unknown>;
      expect(body).toMatchObject({
        id: "project_1",
        name: "My Test Project",
        slug: "my-test-project",
        teamId: "team-1",
        language: "python",
        framework: "langchain",
        serviceApiKey: expect.stringMatching(/^sk-lw-/),
      });
      expect(body).not.toHaveProperty("apiKey");
      expect(body).not.toHaveProperty("lwqlKey");
      expect(requestedBy.get("project_1")).toBe(USER_ID);
      const minted = rows().find((row) => row.id === body.serviceApiKeyId);
      expect(minted).toMatchObject({
        name: "My Test Project Service Key",
        userId: null,
        createdByUserId: USER_ID,
        organizationId: ORGANIZATION_ID,
        lineageUserId: USER_ID,
        lineageApiKeyId: credentialId,
        revokedAt: null,
      });
      expect(
        bindings
          .filter((binding) => binding.apiKeyId === body.serviceApiKeyId)
          .map(({ role, scopeType, scopeId }) => ({ role, scopeType, scopeId })),
      ).toEqual([{ role: "ADMIN", scopeType: "PROJECT", scopeId: "project_1" }]);
    });

    /** @scenario A project key provisioned through an API key descends from that key */
    it("names the key the request came in on for lineage only, never as the grant ceiling", async () => {
      const { send, rows, credentialId } = await mount({
        credentialGrants: [{ role: "ADMIN", scopeType: "PROJECT", scopeId: "project_9" }],
      });

      const response = await send("/api/projects", { method: "POST", body: BODY });

      expect(response.status).toBe(201);
      const body = (await response.json()) as { serviceApiKeyId: string };
      expect(rows().find((row) => row.id === body.serviceApiKeyId)).toMatchObject({
        userId: null,
        lineageUserId: USER_ID,
        lineageApiKeyId: credentialId,
      });
    });

    it("provisions into a new team when the request names one instead of an id", async () => {
      const { send } = await mount();

      const response = await send("/api/projects", {
        method: "POST",
        body: {
          name: "New",
          newTeamName: "API Team",
          language: "typescript",
          framework: "vercel-ai",
        },
      });

      expect(response.status).toBe(201);
      await expect(response.json()).resolves.toMatchObject({ teamId: "team-api-team" });
    });

    it("answers 422 for a body with no name, or naming no team, and creates nothing", async () => {
      const { send, projects, rows } = await mount();

      const noName = { teamId: "team-1", language: "python", framework: "langchain" };
      const noTeam = { name: "No Team", language: "python", framework: "langchain" };

      expect((await send("/api/projects", { method: "POST", body: noName })).status).toBe(422);
      expect((await send("/api/projects", { method: "POST", body: noTeam })).status).toBe(422);
      expect(projects.size).toBe(0);
      expect(rows()).toHaveLength(1);
    });

    it("answers 400 for a team outside the organization, and mints no key", async () => {
      const { send, rows } = await mount({
        createInOrganization: async () => {
          throw new TeamNotInOrganizationError("Team does not belong to this organization");
        },
      });

      expect((await send("/api/projects", { method: "POST", body: BODY })).status).toBe(400);
      expect(rows()).toHaveLength(1);
    });

    it("answers 403 at a personal-workspace boundary and a flat 409 for a slug clash", async () => {
      const boundary = await mount({
        createInOrganization: async () => {
          throw new PersonalWorkspaceBoundaryError("Not managed here");
        },
      });
      const clash = await mount({
        createInOrganization: async () => {
          throw new ProjectSlugConflictError("Slug already taken");
        },
      });

      expect((await boundary.send("/api/projects", { method: "POST", body: BODY })).status).toBe(
        403,
      );
      const conflict = await clash.send("/api/projects", { method: "POST", body: BODY });
      expect(conflict.status).toBe(409);
      await expect(conflict.json()).resolves.toMatchObject({ code: "conflict" });
    });

    it("answers 403 to a caller without project:create, and creates nothing", async () => {
      const { send, projects, rows } = await mount({ granted: ["project:view"] });

      expect((await send("/api/projects", { method: "POST", body: BODY })).status).toBe(403);
      expect(projects.size).toBe(0);
      expect(rows()).toHaveLength(1);
    });
  });

  describe("when the collection is listed", () => {
    /** @scenario "the management door reaches the application the composition built" */
    /** @scenario Listing projects never discloses base keys */
    it("answers 200 with the page and never discloses a base key", async () => {
      const { send } = await mount({ projects: [project(), project({ id: "project_2" })] });

      const response = await send("/api/projects");

      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        data: Record<string, unknown>[];
        pagination: { page: number; limit: number; total: number };
      };
      expect(body.data.map((row) => row.id)).toEqual(["project_1", "project_2"]);
      expect(body.pagination).toEqual({ page: 1, limit: 50, total: 2 });
      for (const row of body.data) {
        expect(row).not.toHaveProperty("apiKey");
        expect(row).not.toHaveProperty("lwqlKey");
      }
      expect(JSON.stringify(body)).not.toContain(project().apiKey);
    });

    it("passes the requested page and limit through", async () => {
      const { send } = await mount({
        projects: ["project_1", "project_2", "project_3"].map((id) => project({ id })),
      });

      const response = await send("/api/projects?page=2&limit=2");

      await expect(response.json()).resolves.toMatchObject({
        data: [{ id: "project_3" }],
        pagination: { page: 2, limit: 2, total: 3 },
      });
    });

    /** @scenario "project-scoped key gets a filtered list, not a refusal" */
    it("narrows the query to the projects the key reaches and answers 200", async () => {
      const { send } = await mount({
        projects: [project(), project({ id: "project_2" })],
        credentialGrants: [
          { role: "ADMIN", scopeType: "PROJECT", scopeId: "project_1" },
          { role: "ADMIN", scopeType: "PROJECT", scopeId: "project_9" },
        ],
      });

      const response = await send("/api/projects?limit=100");

      expect(response.status).toBe(200);
      expect(await listedIds(response)).toEqual(["project_1"]);
    });

    /** @scenario "a key without project:view gets an empty list, not a refusal" */
    it("answers 200 with an empty list when the key reaches nothing", async () => {
      const { send } = await mount({
        projects: [project()],
        credentialGrants: [],
        granted: [],
      });

      const response = await send("/api/projects");

      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({
        data: [],
        pagination: { page: 1, limit: 50, total: 0 },
      });
    });

    /** @scenario "org-scoped key lists every project in the organization" */
    it("leaves the query unfiltered for a key that reaches the organization", async () => {
      const { send } = await mount({ projects: [project(), project({ id: "project_2" })] });

      expect(await listedIds(await send("/api/projects"))).toEqual(["project_1", "project_2"]);
    });

    describe("when the organization holds an aggregate project", () => {
      const seeded = [
        project(),
        project({ id: "project_aggregate", kind: "aggregate" }),
        project({ id: "project_governance", kind: "internal_governance" }),
      ];

      it.each([
        ["an admin owner", { ownerRole: "ADMIN" }, ["project_1", "project_aggregate"]],
        ["a member owner", { ownerRole: "MEMBER" }, ["project_1"]],
        ["a non-member owner", { ownerRole: null }, ["project_1"]],
        ["a service key", { ownerUserId: null }, ["project_1"]],
      ] as const)(
        "hides aggregates unless the key acts for an admin: %s",
        async (_, owner, listed) => {
          const { send } = await mount({ projects: seeded, ...owner });

          const response = await send("/api/projects");

          expect(response.status).toBe(200);
          expect(await listedIds(response)).toEqual(listed);
        },
      );
    });
  });
});
