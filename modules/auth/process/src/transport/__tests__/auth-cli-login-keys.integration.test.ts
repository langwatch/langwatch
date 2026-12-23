/**
 * @vitest-environment node
 * Ending a login across organizations (ADR-212) over the real API key and authz modules on
 * their memory repositories: a key is live here only if its own module says so.
 * @see specs/ai-gateway/governance/cli-login-organizations.feature
 */
import { ApiKeyApi } from "@langwatch/api-key-contract";
import { apiKeyProcessModule } from "@langwatch/api-key-process";
import {
  bindMiddlewareContext,
  callerAddressContext,
  callerCountryContext,
  createRestRuntime,
} from "@langwatch/api/rest";
import { cliRefreshTokenKey } from "@langwatch/auth-contract";
import { AuthzApi } from "@langwatch/authz-contract";
import { authzProcessModule } from "@langwatch/authz-process";
import { EventSourcing, InMemoryProcessStore } from "@langwatch/eventing";
import { EventStoreMemory } from "@langwatch/eventing/testing";
import { OrganizationApi, OrganizationNotFoundError } from "@langwatch/organization-contract";
import { bootInstalledProcess, createApp } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import { testPeer } from "@langwatch/process/testing";
import { ProjectApi, ProjectNotFoundError } from "@langwatch/project-contract";
import { SecretsChain, SecretsResolver } from "@langwatch/secrets";
import { MemorySharedCredentialStore } from "@langwatch/secrets/shared-credential";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";

import { MemoryCliDeviceSettlementChannel } from "../../channels/memory/memory.cli-device-settlement.channel.ts";
import {
  CliDeviceFlowService,
  type CliDeviceFlowCollaborators,
} from "../../features/cli-device/services/cli-device-flow.service.ts";
import { CliDeviceSessionService } from "../../features/cli-device/services/cli-device-session.service.ts";
import { MemoryCliDeviceSessionRepository } from "../../repositories/memory/memory.cli-device-session.repository.ts";
import { authCliDeviceFlowRest } from "../auth-cli-device-flow.rest.ts";

const USER_ID = "user-sam";
const GLOBEX = { id: "org-globex", name: "Globex", slug: "globex" };
const ACME = { id: "org-acme", name: "ACME", slug: "acme" };
const ORGANIZATIONS = [GLOBEX, ACME];
const PROJECT = {
  id: "project-billing",
  slug: "billing",
  name: "Billing",
  teamId: "team-globex",
  apiKey: "sk-lw-billing",
  isPersonal: false,
  ownerUserId: null,
  kind: "application",
  organizationId: GLOBEX.id,
};

const grantSchema = z.object({ device_code: z.string(), user_code: z.string() });
const sessionSchema = z.object({
  access_token: z.string(),
  refresh_token: z.string(),
  login: z.object({ organizations: z.array(z.object({ id: z.string() })) }).optional(),
});

/** The real authz, where a person's own standing is membership: no table of people sits here. */
function withMembership({
  authz,
  memberOf,
}: {
  authz: AuthzApi;
  memberOf: ReadonlySet<string>;
}): AuthzApi {
  return new Proxy(authz, {
    get(target, property) {
      if (property === "hasPermission") {
        return ({ organizationId }: { organizationId: string }) =>
          Promise.resolve(memberOf.has(organizationId));
      }
      const member: unknown = Reflect.get(target, property);
      return typeof member === "function" ? member.bind(target) : member;
    },
  });
}

async function realModules({ memberOf }: { memberOf: ReadonlySet<string> }) {
  const authz = await createApp({ role: "worker" })
    .withModules([authzProcessModule])
    .withConfig({
      authz: {
        epochCacheEnabled: false,
        demoProjectId: undefined,
        demoProjectUserId: undefined,
        demoProjectSlug: undefined,
        personalProjectsSealedOrganizationIds: [],
      },
    })
    .withStores(memoryStores())
    .withEventing(
      new EventSourcing({
        eventStore: EventStoreMemory.createForTesting(),
        processStore: InMemoryProcessStore.createForTesting(),
      }),
    )
    .provide({})
    .boot();
  const secrets = SecretsResolver.over(
    SecretsChain.start({ environment: { API_KEY_PEPPER: "pepper" } }).withEnv(),
  );
  const apiKeys = await bootInstalledProcess({
    role: "api",
    modules: [apiKeyProcessModule],
    config: {
      "api-key": { docsOrigins: undefined, isSaas: true, publicBaseUrl: "https://app.test" },
    },
    stores: memoryStores(),
    secrets: (owner, declared) => secrets.scopeTo(owner, declared),
    peers: [
      testPeer({
        token: AuthzApi,
        instance: withMembership({ authz: authz.service(AuthzApi), memberOf }),
      }),
      testPeer({ token: OrganizationApi, instance: createApiFixture<OrganizationApi>() }),
      testPeer({ token: ProjectApi, instance: createApiFixture<ProjectApi>() }),
    ],
  });
  return {
    apiKeys: apiKeys.service(ApiKeyApi),
    stop: async () => {
      await apiKeys.stop();
      await authz.stop();
    },
  };
}

/** Sam, an admin of Globex and ACME, whose login opens the Globex project "billing". */
async function loginWorld() {
  const memberOf = new Set(ORGANIZATIONS.map(({ id }) => id));
  const { apiKeys, stop } = await realModules({ memberOf });
  const store = MemoryCliDeviceSessionRepository.create();
  const sessions = CliDeviceSessionService.create({
    store,
    settlements: MemoryCliDeviceSettlementChannel.create(),
    rotations: MemorySharedCredentialStore.create(),
  });
  const person = { id: USER_ID, name: "Sam", email: "sam@acme.test" };
  const collaborators: CliDeviceFlowCollaborators = {
    sessions: () => sessions,
    directory: () => ({
      getOrganizationIdBySsoDomain: () => Promise.reject(new OrganizationNotFoundError()),
      getPerson: () => Promise.resolve(person),
      getOrganization: (id) => {
        const found = ORGANIZATIONS.find((organization) => organization.id === id);
        return found ? Promise.resolve(found) : Promise.reject(new OrganizationNotFoundError());
      },
      maxSessionDurationDays: () => Promise.resolve(0),
      hasActiveMembership: ({ organizationId }) => Promise.resolve(memberOf.has(organizationId)),
      findActiveMemberRole: ({ organizationId }) =>
        Promise.resolve(memberOf.has(organizationId) ? "ADMIN" : null),
      getLiveProject: () => Promise.reject(new ProjectNotFoundError()),
      getLiveProjectByRef: ({ projectRef }) =>
        projectRef === PROJECT.id
          ? Promise.resolve(PROJECT)
          : Promise.reject(new ProjectNotFoundError()),
      listActiveOrganizationIds: () => Promise.resolve([...memberOf]),
      findLiveProjectAnywhere: () => Promise.resolve(null),
      isHeldForReview: () => Promise.resolve(false),
    }),
    session: () => Promise.resolve(person),
    apiKeys: () => apiKeys,
    ensurePersonalWorkspace: () =>
      Promise.resolve({
        kind: "ready",
        workspace: {
          team: { id: "team-personal", name: "Personal", slug: "personal", createdAtMs: 0 },
          project: {
            id: "project-personal",
            slug: "sam-personal",
            name: "Sam",
            apiKey: "key-personal",
            createdAtMs: 0,
          },
        },
      }),
    canViewProject: () => Promise.resolve(true),
    featureFlags: () => createApiFixture({ isEnabled: () => Promise.resolve(true) }),
    publicBaseUrl: () => "https://app.test",
    noticeSignIn: () => Promise.resolve(),
    audit: () => Promise.resolve(),
  };
  const flow = CliDeviceFlowService.create({ collaborators });
  const runtime = createRestRuntime({
    audit: { record: () => {} },
    authorization: restTestAuthorization(),
    identity: {
      authenticate: () => {
        throw new Error("the device grant resolves its own credential.");
      },
    },
  });
  const hono = runtime.mount(authCliDeviceFlowRest.router(), {
    app: () => ({
      startCliDeviceCode: (input) => flow.startDeviceCode(input),
      exchangeCliDeviceCode: (input) => flow.exchangeDeviceCode(input),
      refreshCliDeviceSession: (input) => flow.refreshSession(input),
      lookupCliDeviceCode: (input) => flow.lookupDeviceCode(input),
      approveCliDeviceCode: (input) => flow.approveDeviceCode(input),
      denyCliDeviceCode: (input) => flow.denyDeviceCode(input),
      endCliDeviceSession: (input) => flow.endSession(input),
      watchCliDeviceApproval: (input) => flow.watchDeviceApproval(input),
    }),
    credential: "public",
    middlewareContext: [
      bindMiddlewareContext(callerAddressContext, () => null),
      bindMiddlewareContext(callerCountryContext, () => null),
    ],
    onError: (error, context) =>
      context.json({ error: "refused" }, Reflect.get(error, "httpStatus") ?? 500),
  });
  const post = (path: string, body: unknown) =>
    hono.fetch(
      new Request(`http://api.test/api/auth/cli/${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );

  const grant = grantSchema.parse(
    await (await post("device-code", { multi_organization: true })).json(),
  );
  await post("approve", {
    user_code: grant.user_code,
    organization_id: GLOBEX.id,
    reach: { kind: "all" },
  });
  const session = sessionSchema.parse(
    await (
      await post("exchange", {
        device_code: grant.device_code,
        client_info: { hostname: "box", device_label: "box" },
      })
    ).json(),
  );
  const record = await sessions.getRefreshToken(session.refresh_token);
  const parts = record.login?.parts ?? [];

  return {
    memberOf,
    session,
    post,
    stop,
    /** Organizations whose login key its own module still holds live. */
    liveIn: async () => {
      const live: string[] = [];
      for (const part of parts) {
        const key = await apiKeys.findById({ id: part.api_key_id });
        if (key?.revokedAt === null) live.push(part.organization_id);
      }
      return live;
    },
    expireLogin: () =>
      store.set({
        key: cliRefreshTokenKey(session.refresh_token),
        value: JSON.stringify({ ...record, expires_at: Date.now() - 1 }),
        ttlSeconds: 60,
      }),
  };
}

describe("given a login with a key in Globex and one in ACME", () => {
  let world: Awaited<ReturnType<typeof loginWorld>>;

  beforeEach(async () => {
    world = await loginWorld();
  });
  afterEach(() => world.stop());

  it("holds a live key in both", async () => {
    expect(await world.liveIn()).toEqual([GLOBEX.id, ACME.id]);
  });

  describe("when he left Globex and a refresh names a Globex project", () => {
    /** @scenario "A refused project refresh leaves the login in place" */
    it("refuses the project, keeps the ACME key and refreshes the login for ACME", async () => {
      world.memberOf.delete(GLOBEX.id);
      const { refresh_token } = world.session;

      const named = await world.post("refresh", { refresh_token, project_id: PROJECT.id });
      expect(named.status).toBe(403);
      expect(await world.liveIn()).toContain(ACME.id);

      const plain = await world.post("refresh", { refresh_token });
      expect(plain.status).toBe(200);
      const { login } = sessionSchema.parse(await plain.json());
      expect(login?.organizations.map(({ id }) => id)).toEqual([ACME.id]);
      expect(await world.liveIn()).toEqual([ACME.id]);
    });
  });

  describe("when the login has expired and a refresh names a project", () => {
    /** @scenario "An expired login ends in every organization whatever the refresh names" */
    it("revokes the key in every organization", async () => {
      await world.expireLogin();

      const named = await world.post("refresh", {
        refresh_token: world.session.refresh_token,
        project_id: PROJECT.id,
      });

      expect(named.status).toBe(401);
      expect(await world.liveIn()).toEqual([]);
    });
  });

  describe("when he left every organization", () => {
    it("revokes the key in every organization at the next refresh", async () => {
      world.memberOf.clear();

      const refreshed = await world.post("refresh", {
        refresh_token: world.session.refresh_token,
      });

      expect(refreshed.status).toBe(401);
      expect(await world.liveIn()).toEqual([]);
    });
  });

  describe("when he logs out", () => {
    it("revokes the key in every organization", async () => {
      const out = await world.post("logout", {
        refresh_token: world.session.refresh_token,
        access_token: world.session.access_token,
      });

      expect(out.status).toBe(200);
      expect(await world.liveIn()).toEqual([]);
    });
  });
});
