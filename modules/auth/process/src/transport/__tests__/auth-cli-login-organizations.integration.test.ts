/**
 * @vitest-environment node
 * One CLI login reaching every organization a person belongs to (ADR-212), over the real
 * device flow and session service, with the key registry and directory held in memory.
 * @see specs/ai-gateway/governance/cli-login-organizations.feature
 */
import {
  ApiKeyScopeViolationError,
  type ApiKey,
  type CliKeySelection,
} from "@langwatch/api-key-contract";
import {
  bindMiddlewareContext,
  callerAddressContext,
  callerCountryContext,
  createRestRuntime,
} from "@langwatch/api/rest";
import { cliRefreshTokenKey } from "@langwatch/auth-contract";
import { OrganizationSuspendedError } from "@langwatch/authz-contract";
import type { EmailContent } from "@langwatch/mail";
import { OrganizationNotFoundError } from "@langwatch/organization-contract";
import { ProjectNotFoundError } from "@langwatch/project-contract";
import { MemorySharedCredentialStore } from "@langwatch/secrets/shared-credential";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import { MemoryCliDeviceSettlementChannel } from "../../channels/memory/memory.cli-device-settlement.channel.ts";
import { SesCliSignInNoticeMailChannel } from "../../channels/ses/ses.cli-sign-in-notice-mail.channel.ts";
import type { CliDeviceDirectory } from "../../features/cli-device/services/cli-device-directory.service.ts";
import {
  CliDeviceFlowService,
  type CliDeviceFlowCollaborators,
  type CliLoginAuditEntry,
  type CliSignInNotice,
} from "../../features/cli-device/services/cli-device-flow.service.ts";
import { CliDeviceSessionService } from "../../features/cli-device/services/cli-device-session.service.ts";
import { CliSignInNoticeService } from "../../features/cli-device/services/cli-sign-in-notice.service.ts";
import { MemoryCliDeviceSessionRepository } from "../../repositories/memory/memory.cli-device-session.repository.ts";
import { authCliDeviceFlowRest, type AuthCliDeviceFlowApi } from "../auth-cli-device-flow.rest.ts";

const USER_ID = "user-sam";
const LANGWATCH = { id: "org-langwatch", name: "LangWatch", slug: "langwatch" };
const PERSONAL = { id: "org-personal", name: "Sam Rivera Personal", slug: "sam-personal" };
const ACME = { id: "org-acme", name: "ACME", slug: "acme" };
const LATER = { id: "org-later", name: "Later Inc", slug: "later" };
const ORGANIZATIONS = [LANGWATCH, PERSONAL, ACME, LATER];
const DAY_MS = 24 * 60 * 60 * 1000;
const grantSchema = z.object({ device_code: z.string(), user_code: z.string() });

type Organization = (typeof ORGANIZATIONS)[number];
type Project = {
  id: string;
  slug: string;
  name: string;
  teamId: string;
  apiKey: string;
  isPersonal: boolean;
  ownerUserId: string | null;
  kind: string;
  organizationId: string;
};
type ApiKeyPeer = ReturnType<CliDeviceFlowCollaborators["apiKeys"]>;
type FeatureFlagPeer = ReturnType<CliDeviceFlowCollaborators["featureFlags"]>;
type HeldKey = ApiKey & { deviceLabel: string; selection: CliKeySelection; followsOwner: boolean };

function heldKey(
  key: Pick<HeldKey, "id" | "organizationId" | "deviceLabel" | "selection" | "followsOwner">,
): HeldKey {
  const now = new Date();
  return {
    ...key,
    name: `CLI login - ${key.deviceLabel}`,
    description: null,
    userId: USER_ID,
    createdByUserId: USER_ID,
    createdByDeviceLabel: key.deviceLabel,
    lookupId: `lookup-${key.id}`,
    permissionMode: "restricted",
    expiresAt: null,
    revokedAt: null,
    revocationCause: null,
    lastUsedAt: null,
    ingestSourceType: null,
    ingestionTemplateId: null,
    createdAt: now,
    updatedAt: now,
    grants: [],
  };
}

function project(slug: string, organizationId: string, overrides: Partial<Project> = {}): Project {
  return {
    id: `project-${slug}`,
    slug,
    name: slug,
    teamId: `team-${organizationId}`,
    apiKey: `sk-lw-${slug}`,
    isPersonal: false,
    ownerUserId: null,
    kind: "application",
    organizationId,
    ...overrides,
  };
}

const SUPPORT_AGENT = project("support-agent", ACME.id);
const CHECKOUT = project("checkout", ACME.id);
const BILLING = project("billing", LANGWATCH.id);
const SECRET = project("secret", ACME.id);

/** Sam: Admin in LangWatch, Admin of his personal organization, Member in ACME. */
function loginWorld() {
  const world = {
    roles: new Map<string, string>([
      [LANGWATCH.id, "ADMIN"],
      [PERSONAL.id, "ADMIN"],
      [ACME.id, "MEMBER"],
    ]),
    deactivated: false,
    areRolesUnreadable: false,
    ungoverned: new Set<string>(),
    /** Organizations where a rule turns governance off for the acme.test email domain. */
    ungovernedForAcmeEmails: new Set<string>(),
    suspended: new Set<string>(),
    /** Organizations whose keys can be neither read nor revoked. */
    stuckKeyOrganizations: new Set<string>(),
    /** Runs inside a refresh, after its keys are minted and before its tokens are. */
    duringRefresh: () => Promise.resolve(),
    /** Runs once inside a logout, after it read the session and before it retires a key. */
    duringLogout: undefined as (() => Promise<void>) | undefined,
    /** Projects he can open; SECRET is in ACME but on a team he is not in. */
    visible: new Set([SUPPORT_AGENT.id, CHECKOUT.id, BILLING.id]),
    /** Organizations where he holds management permissions. */
    manages: new Set([LANGWATCH.id, PERSONAL.id]),
    maxSessionDays: new Map<string, number>(),
    keys: new Map<string, HeldKey>(),
    audits: [] as CliLoginAuditEntry[],
    notices: [] as CliSignInNotice[],
    /** Every mail the notices sent, rendered from the real template. */
    mails: [] as EmailContent[],
  };
  const noticeService = CliSignInNoticeService.create({
    mail: SesCliSignInNoticeMailChannel.create({
      mailer: { send: async (content) => world.mails.push(content) },
    }),
    publicBaseUrl: () => "https://app.test",
    reportError: (error) => {
      throw error;
    },
  });
  const projects = [SUPPORT_AGENT, CHECKOUT, BILLING, SECRET];
  const organizationOf = (id: string): Organization => {
    const found = ORGANIZATIONS.find((organization) => organization.id === id);
    if (!found) throw new OrganizationNotFoundError();
    return found;
  };
  const isMember = (organizationId: string) =>
    !world.deactivated && world.roles.has(organizationId);

  const directory: CliDeviceDirectory = {
    getOrganizationIdBySsoDomain: () => Promise.reject(new OrganizationNotFoundError()),
    getPerson: () => Promise.resolve({ id: USER_ID, name: "Sam", email: "sam@acme.test" }),
    getOrganization: (id) => Promise.resolve(organizationOf(id)),
    maxSessionDurationDays: (id) => Promise.resolve(world.maxSessionDays.get(id) ?? 0),
    hasActiveMembership: ({ organizationId }) => Promise.resolve(isMember(organizationId)),
    findActiveMemberRole: ({ organizationId }) =>
      world.areRolesUnreadable
        ? Promise.reject(new Error("directory unavailable"))
        : Promise.resolve(
            isMember(organizationId) ? (world.roles.get(organizationId) ?? null) : null,
          ),
    getLiveProject: () => Promise.reject(new ProjectNotFoundError()),
    getLiveProjectByRef: ({ projectRef, organizationId }) => {
      const found = projects.find(
        (candidate) =>
          candidate.organizationId === organizationId &&
          (candidate.id === projectRef || candidate.slug === projectRef),
      );
      return found ? Promise.resolve(found) : Promise.reject(new ProjectNotFoundError());
    },
    listActiveOrganizationIds: () =>
      Promise.resolve(world.deactivated ? [] : [...world.roles.keys()]),
    findLiveProjectAnywhere: (id) =>
      Promise.resolve(projects.find((candidate) => candidate.id === id) ?? null),
    isHeldForReview: () => Promise.resolve(false),
  };

  let minted = 0;
  const revoke = (id: string, cause: string) => {
    const key = world.keys.get(id);
    if (key && key.revokedAt === null) {
      key.revokedAt = new Date();
      key.revocationCause = cause;
    }
  };
  // The API key module's contract: its own suites prove the mint, ceiling and revoke behind it.
  const apiKeys = createApiFixture<ApiKeyPeer>({
    mintCliLoginKey: (input) => {
      if (!isMember(input.organizationId)) {
        return Promise.reject(new ApiKeyScopeViolationError("not a member"));
      }
      if (world.suspended.has(input.organizationId)) {
        return Promise.reject(new OrganizationSuspendedError());
      }
      minted += 1;
      const id = `key-${minted}`;
      world.keys.set(
        id,
        heldKey({
          id,
          organizationId: input.organizationId,
          deviceLabel: input.deviceLabel,
          selection: input.selection,
          followsOwner: input.followsOwner === true,
        }),
      );
      const projectIds = input.selection.bindings
        .filter((binding) => binding.scopeType === "PROJECT")
        .map((binding) => binding.scopeId);
      return Promise.resolve({
        token: `lw_cli_${id}`,
        apiKeyId: id,
        scope: {
          kind: projectIds.length > 0 ? ("projects" as const) : ("organization" as const),
          projectIds,
          permissions: input.selection.permissions,
        },
      });
    },
    validateCliSelection: (input) => {
      const asksManagement = input.selection.permissions.some((permission) =>
        ["organization:manage", "team:manage"].includes(permission),
      );
      if (asksManagement && !world.manages.has(input.organizationId)) {
        return Promise.reject(new ApiKeyScopeViolationError("beyond ceiling"));
      }
      return Promise.resolve(input.selection);
    },
    findDefaultCliSelection: () => Promise.resolve({ bindings: [], permissions: [] }),
    findById: ({ id }) => {
      const key = world.keys.get(id) ?? null;
      return key && world.stuckKeyOrganizations.has(key.organizationId)
        ? Promise.reject(new Error("api-key unavailable"))
        : Promise.resolve(key);
    },
    extendCliLoginKeyExpiry: () => world.duringRefresh(),
    revokeCliLoginKeyForLogout: async ({ apiKeyId, organizationId }) => {
      const { duringLogout } = world;
      world.duringLogout = undefined;
      await duringLogout?.();
      if (world.stuckKeyOrganizations.has(organizationId)) {
        throw new Error("api-key unavailable");
      }
      revoke(apiKeyId, "session");
    },
    revokeCliSessionKey: ({ apiKeyId, cause }) => {
      revoke(apiKeyId, cause ?? "session");
      return Promise.resolve({ loginKeyRevoked: true, ingestKeysRevoked: 0 });
    },
    revokeCliLoginKeysForDevice: (input) => {
      for (const key of world.keys.values()) {
        if (key.organizationId === input.organizationId && key.deviceLabel === input.deviceLabel) {
          revoke(key.id, "session");
        }
      }
      return Promise.resolve();
    },
  });

  const store = MemoryCliDeviceSessionRepository.create();
  const sessions = CliDeviceSessionService.create({
    store,
    settlements: MemoryCliDeviceSettlementChannel.create(),
    rotations: MemorySharedCredentialStore.create(),
  });
  const collaborators: CliDeviceFlowCollaborators = {
    sessions: () => sessions,
    directory: () => directory,
    session: () => Promise.resolve({ id: USER_ID, name: "Sam", email: "sam@acme.test" }),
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
    canViewProject: ({ projectId }) => Promise.resolve(world.visible.has(projectId)),
    featureFlags: () =>
      createApiFixture<FeatureFlagPeer>({
        isEnabled: (_flag, target) =>
          Promise.resolve(
            !(
              target?.kind === "organization" &&
              (world.ungoverned.has(target.organizationId) ||
                (world.ungovernedForAcmeEmails.has(target.organizationId) &&
                  target.userEmail?.endsWith("@acme.test")))
            ),
          ),
      }),
    publicBaseUrl: () => "https://app.test",
    noticeSignIn: (notice) => {
      world.notices.push(notice);
      return noticeService.notice(notice);
    },
    audit: (entry) => {
      world.audits.push(entry);
      return Promise.resolve();
    },
  };
  const flow = CliDeviceFlowService.create({ collaborators });
  const door: AuthCliDeviceFlowApi = {
    startCliDeviceCode: (input) => flow.startDeviceCode(input),
    exchangeCliDeviceCode: (input) => flow.exchangeDeviceCode(input),
    refreshCliDeviceSession: (input) => flow.refreshSession(input),
    lookupCliDeviceCode: (input) => flow.lookupDeviceCode(input),
    approveCliDeviceCode: (input) => flow.approveDeviceCode(input),
    denyCliDeviceCode: (input) => flow.denyDeviceCode(input),
    endCliDeviceSession: (input) => flow.endSession(input),
    watchCliDeviceApproval: (input) => flow.watchDeviceApproval(input),
  };
  const liveKeys = () => [...world.keys.values()].filter((key) => key.revokedAt === null);

  return Object.assign(world, { door, store, sessions, liveKeys, api: mount(door) });
}

type World = ReturnType<typeof loginWorld>;

function mount(door: AuthCliDeviceFlowApi) {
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
    app: () => door,
    credential: "public",
    middlewareContext: [
      bindMiddlewareContext(callerAddressContext, () => null),
      bindMiddlewareContext(callerCountryContext, () => null),
    ],
    onError: (error, context) => {
      const code = Reflect.get(error as object, "code");
      const status = Reflect.get(error as object, "httpStatus");
      return typeof code === "string"
        ? context.json({ error: code, message: (error as Error).message }, status ?? 500)
        : context.json({ error: "server_error" }, 500);
    },
  });
  const post = (path: string, body: unknown) =>
    hono.fetch(
      new Request(`http://api.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  return {
    post,
    get: (path: string) => hono.fetch(new Request(`http://api.test${path}`)),
  };
}

type Reach =
  | { kind: "all" }
  | { kind: "organizations"; organization_ids: string[] }
  | { kind: "projects"; project_ids: string[] };

type LoginAnswer = {
  reach: Reach;
  default_organization_id: string;
  organizations: {
    id: string;
    name: string;
    slug: string;
    role: string | null;
    cli_api_key?: string;
    cli_api_key_scope?: { kind: string; project_ids: string[]; permissions: string[] };
    personal_project?: { id: string };
  }[];
  removed: { id: string; reason: string }[];
};
type SessionAnswer = {
  access_token: string;
  refresh_token: string;
  organization: { id: string };
  cli_api_key?: string;
  login?: LoginAnswer;
};

async function startGrant(
  world: World,
  body: Record<string, unknown> = { multi_organization: true },
) {
  return grantSchema.parse(await (await world.api.post("/api/auth/cli/device-code", body)).json());
}

/** Starts a multi-organization login, approves it with a reach and exchanges it. */
async function logIn(
  world: World,
  { reach = { kind: "all" }, management = false }: { reach?: Reach; management?: boolean } = {},
) {
  const grant = await startGrant(world, {
    multi_organization: true,
    ...(management ? { management: true } : {}),
  });
  const approved = await world.api.post("/api/auth/cli/approve", {
    user_code: grant.user_code,
    organization_id: LANGWATCH.id,
    reach,
  });
  expect(approved.status).toBe(200);
  const exchanged = await world.api.post("/api/auth/cli/exchange", {
    device_code: grant.device_code,
    client_info: { hostname: "box", device_label: "box" },
  });
  expect(exchanged.status).toBe(200);
  return (await exchanged.json()) as SessionAnswer;
}

async function refresh(world: World, refreshToken: string, projectId?: string) {
  const response = await world.api.post("/api/auth/cli/refresh", {
    refresh_token: refreshToken,
    ...(projectId ? { project_id: projectId } : {}),
  });
  return {
    status: response.status,
    body: (await response.json()) as SessionAnswer & { error?: string; message?: string },
  };
}

const reached = (login: LoginAnswer | undefined) =>
  (login?.organizations ?? []).map((organization) => organization.id).toSorted();

afterEach(() => {
  vi.useRealTimers();
});

describe("given Sam in LangWatch, his personal organization and ACME", () => {
  describe("when he approves a login with the default reach", () => {
    /** @scenario "The default login reaches every organization he belongs to" */
    it("mints one key per organization, each following his live access", async () => {
      const world = loginWorld();

      const session = await logIn(world);

      expect(reached(session.login)).toEqual([ACME.id, LANGWATCH.id, PERSONAL.id].toSorted());
      expect(session.login?.reach).toEqual({ kind: "all" });
      expect(session.organization.id).toBe(LANGWATCH.id);
      expect(session.cli_api_key).toBeDefined();
      expect(world.liveKeys()).toHaveLength(3);
      expect(world.liveKeys().every((key) => key.followsOwner)).toBe(true);
      const acme = session.login?.organizations.find(({ id }) => id === ACME.id);
      expect(acme?.role).toBe("MEMBER");
      expect(acme?.cli_api_key_scope?.kind).toBe("organization");
    });

    /** @scenario "Approval is in each reached organization's audit log" */
    /** @scenario approving a login for every organization says it also reaches organizations joined later */
    it("writes an approval row in each organization when he approves, then a started row naming the device", async () => {
      const world = loginWorld();
      const grant = await startGrant(world);

      await world.api.post("/api/auth/cli/approve", {
        user_code: grant.user_code,
        organization_id: LANGWATCH.id,
        reach: { kind: "all" },
      });

      const approvals = world.audits.filter(({ action }) => action === "auth.cli_login.approved");
      expect(world.notices).toHaveLength(1);
      expect(world.notices[0]?.reaches.toSorted()).toEqual(
        [ACME.name, LANGWATCH.name, PERSONAL.name].toSorted(),
      );
      expect(world.notices[0]?.reachesLaterOrganizations).toBe(true);
      await vi.waitFor(() => expect(world.mails).toHaveLength(1));
      for (const name of [ACME.name, LANGWATCH.name, PERSONAL.name]) {
        expect(world.mails[0]?.html).toContain(name);
      }
      expect(approvals.map(({ organizationId }) => organizationId).toSorted()).toEqual(
        [ACME.id, LANGWATCH.id, PERSONAL.id].toSorted(),
      );
      expect(approvals.every(({ details }) => details.reach === "all")).toBe(true);

      await world.api.post("/api/auth/cli/exchange", {
        device_code: grant.device_code,
        client_info: { hostname: "box", device_label: "box" },
      });

      const started = world.audits.filter(({ action }) => action === "auth.cli_login.started");
      expect(started).toHaveLength(3);
      expect(
        started.every(({ details, apiKeyId }) => details.deviceLabel === "box" && apiKeyId),
      ).toBe(true);
    });
  });

  describe("when he is removed from the approving organization before the CLI exchanges", () => {
    let world: World;
    let grant: Awaited<ReturnType<typeof startGrant>>;

    beforeEach(async () => {
      world = loginWorld();
      grant = await startGrant(world);
      await world.api.post("/api/auth/cli/approve", {
        user_code: grant.user_code,
        organization_id: LANGWATCH.id,
        reach: { kind: "all" },
      });
    });

    /** @scenario "Losing the approving organization before the exchange keeps the others" */
    it("logs in to the organizations he still belongs to", async () => {
      world.roles.delete(LANGWATCH.id);

      const exchanged = await world.api.post("/api/auth/cli/exchange", {
        device_code: grant.device_code,
        client_info: { hostname: "box", device_label: "box" },
      });

      expect(exchanged.status).toBe(200);
      const session = (await exchanged.json()) as SessionAnswer;
      expect(reached(session.login)).toEqual([ACME.id, PERSONAL.id].toSorted());
      expect(session.organization.id).not.toBe(LANGWATCH.id);
      expect(world.liveKeys().map(({ organizationId }) => organizationId)).not.toContain(
        LANGWATCH.id,
      );
    });

    it("is refused when he belongs to none of them any more", async () => {
      world.roles.clear();

      const exchanged = await world.api.post("/api/auth/cli/exchange", {
        device_code: grant.device_code,
        client_info: { hostname: "box", device_label: "box" },
      });

      expect(exchanged.status).toBe(410);
      expect(world.keys.size).toBe(0);
    });
  });

  describe("when a new login on the same device reaches nothing by the time it is exchanged", () => {
    /** @scenario "A login that reaches nothing leaves the device's earlier login alone" */
    it("keeps the keys of the login already there", async () => {
      const world = loginWorld();
      await logIn(world, {
        reach: { kind: "organizations", organization_ids: [LANGWATCH.id] },
      });
      const grant = await startGrant(world);
      await world.api.post("/api/auth/cli/approve", {
        user_code: grant.user_code,
        organization_id: ACME.id,
        reach: { kind: "organizations", organization_ids: [ACME.id] },
      });
      world.roles.delete(ACME.id);

      const exchanged = await world.api.post("/api/auth/cli/exchange", {
        device_code: grant.device_code,
        client_info: { hostname: "box", device_label: "box" },
      });

      expect(exchanged.status).toBe(410);
      expect(world.liveKeys().map(({ organizationId }) => organizationId)).toEqual([LANGWATCH.id]);
    });
  });

  describe("when a new CLI starts the login", () => {
    /** @scenario "The approval page says what the login will reach" */
    it("tells the approval page the login can reach more than one organization", async () => {
      const world = loginWorld();
      const grant = await startGrant(world);

      const looked = await world.api.get(`/api/auth/cli/lookup?user_code=${grant.user_code}`);

      await expect(looked.json()).resolves.toMatchObject({ multi_organization: true });
    });
  });

  describe("when an older CLI starts the login", () => {
    /** @scenario "An older CLI gets the one-organization approval page" */
    it("is a one-organization login, and a reach on its approval is refused", async () => {
      const world = loginWorld();
      const grant = await startGrant(world, {});

      const looked = await world.api.get(`/api/auth/cli/lookup?user_code=${grant.user_code}`);
      await expect(looked.json()).resolves.toMatchObject({ multi_organization: false });

      const approved = await world.api.post("/api/auth/cli/approve", {
        user_code: grant.user_code,
        reach: { kind: "all" },
      });
      expect(approved.status).toBe(400);
      await expect(approved.json()).resolves.toMatchObject({ error: "invalid_request" });
    });
  });

  describe("when he narrows the login to organizations", () => {
    /** @scenario "The approval page lets him narrow the login to organizations or projects" */
    /** @scenario "A login narrowed to organizations reaches only those" */
    it("reaches only the organizations he picked", async () => {
      const world = loginWorld();

      const session = await logIn(world, {
        reach: { kind: "organizations", organization_ids: [ACME.id] },
      });

      expect(reached(session.login)).toEqual([ACME.id]);
      expect(session.organization.id).toBe(ACME.id);
      expect(world.liveKeys().map(({ organizationId }) => organizationId)).toEqual([ACME.id]);
    });
  });

  describe("when he narrows the login to projects", () => {
    /** @scenario "A login narrowed to projects reaches only those projects" */
    it("mints project-bound keys, one per organization holding a picked project", async () => {
      const world = loginWorld();

      const session = await logIn(world, {
        reach: { kind: "projects", project_ids: [SUPPORT_AGENT.id, BILLING.id] },
      });

      expect(session.login?.reach).toMatchObject({ kind: "projects" });
      expect(reached(session.login)).toEqual([ACME.id, LANGWATCH.id].toSorted());
      const acme = session.login?.organizations.find(({ id }) => id === ACME.id);
      expect(acme?.cli_api_key_scope).toMatchObject({
        kind: "projects",
        project_ids: [SUPPORT_AGENT.id],
      });
    });

    /** @scenario "Approving a project he cannot open is refused" */
    it("refuses a project he cannot open and mints nothing", async () => {
      const world = loginWorld();
      const grant = await startGrant(world);

      const approved = await world.api.post("/api/auth/cli/approve", {
        user_code: grant.user_code,
        reach: { kind: "projects", project_ids: [SUPPORT_AGENT.id, SECRET.id] },
      });

      expect(approved.status).toBe(403);
      await expect(approved.json()).resolves.toMatchObject({
        error: "forbidden",
        error_description: "You do not have access to project secret.",
      });
      expect(world.keys.size).toBe(0);
    });
  });

  describe("when a login narrowed to one project refreshes for another project", () => {
    /** @scenario "A refresh for another project can't widen a login narrowed to projects" */
    it("refuses the other project and keeps the picked one", async () => {
      const world = loginWorld();
      const session = await logIn(world, {
        reach: { kind: "projects", project_ids: [SUPPORT_AGENT.id] },
      });

      const widened = await world.api.post("/api/auth/cli/refresh", {
        refresh_token: session.refresh_token,
        project_id: CHECKOUT.id,
      });
      expect(widened.status).toBe(403);

      const picked = await world.api.post("/api/auth/cli/refresh", {
        refresh_token: session.refresh_token,
        project_id: SUPPORT_AGENT.id,
      });
      expect(picked.status).toBe(200);
    });
  });

  describe("when ACME has governance turned off", () => {
    /** @scenario "A login reaches only organizations with governance" */
    it("leaves ACME out of a login for all, and refuses a login that picks it", async () => {
      const world = loginWorld();
      world.ungoverned.add(ACME.id);

      const session = await logIn(world);
      expect(reached(session.login)).not.toContain(ACME.id);
      expect(reached(session.login).length).toBeGreaterThan(0);

      const grant = await startGrant(world);
      const picked = await world.api.post("/api/auth/cli/approve", {
        user_code: grant.user_code,
        reach: { kind: "organizations", organization_ids: [ACME.id] },
      });
      expect(picked.status).toBe(403);
      await expect(picked.json()).resolves.toMatchObject({ error: "governance_required" });
    });
  });

  describe("when ACME is suspended", () => {
    /** @scenario "A suspended organization is left out of the login" */
    it("logs in and refreshes everywhere else", async () => {
      const world = loginWorld();
      world.suspended.add(ACME.id);

      const session = await logIn(world);
      const refreshed = await refresh(world, session.refresh_token);

      expect(reached(session.login)).toEqual([LANGWATCH.id, PERSONAL.id].toSorted());
      expect(refreshed.status).toBe(200);
      expect(reached(refreshed.body.login)).toEqual([LANGWATCH.id, PERSONAL.id].toSorted());
    });
  });

  describe("when he approves an organization he is not a member of", () => {
    /** @scenario "Approving an organization he is not a member of is refused" */
    it("is refused and mints nothing", async () => {
      const world = loginWorld();
      const grant = await startGrant(world);

      const approved = await world.api.post("/api/auth/cli/approve", {
        user_code: grant.user_code,
        reach: { kind: "organizations", organization_ids: [ACME.id, LATER.id] },
      });

      expect(approved.status).toBe(403);
      expect(world.keys.size).toBe(0);
    });
  });

  describe("when he joins an organization after logging in", () => {
    /** @scenario "An organization joined later is reached by a login for all organizations" */
    it("a login for all organizations mints a key there at the next refresh", async () => {
      const world = loginWorld();
      const session = await logIn(world);
      world.roles.set(LATER.id, "MEMBER");

      const refreshed = await refresh(world, session.refresh_token);

      expect(refreshed.status).toBe(200);
      const later = refreshed.body.login?.organizations.find(({ id }) => id === LATER.id);
      expect(later?.cli_api_key).toBeDefined();
      expect(world.liveKeys().map(({ organizationId }) => organizationId)).toContain(LATER.id);
    });

    /** @scenario "A login older than a joined organization's session limit gets no key there" */
    it("mints nothing in an organization whose session limit the login has passed", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const world = loginWorld();
      world.maxSessionDays.set(LATER.id, 1);
      const session = await logIn(world);
      vi.setSystemTime(Date.now() + 2 * DAY_MS);
      world.roles.set(LATER.id, "MEMBER");

      const refreshed = await refresh(world, session.refresh_token);

      expect(refreshed.status).toBe(200);
      expect(reached(refreshed.body.login)).not.toContain(LATER.id);
      expect(world.liveKeys().map(({ organizationId }) => organizationId)).not.toContain(LATER.id);
    });

    /** @scenario "A login reaches only organizations with governance" */
    it("mints nothing in a joined organization with governance off", async () => {
      const world = loginWorld();
      const session = await logIn(world);
      world.ungoverned.add(LATER.id);
      world.roles.set(LATER.id, "MEMBER");

      const refreshed = await refresh(world, session.refresh_token);

      expect(refreshed.status).toBe(200);
      expect(reached(refreshed.body.login)).not.toContain(LATER.id);
    });

    it("mints nothing where a rule on his email domain turns governance off", async () => {
      const world = loginWorld();
      const session = await logIn(world);
      world.ungovernedForAcmeEmails.add(LATER.id);
      world.roles.set(LATER.id, "MEMBER");

      const refreshed = await refresh(world, session.refresh_token);

      expect(refreshed.status).toBe(200);
      expect(reached(refreshed.body.login)).not.toContain(LATER.id);
    });

    /** @scenario "An organization joined later is not reached by a narrowed login" */
    /** @scenario "A token refresh never adds reach to a narrowed login" */
    it("a narrowed login stays as approved", async () => {
      const world = loginWorld();
      const session = await logIn(world, {
        reach: { kind: "organizations", organization_ids: [ACME.id] },
      });
      world.roles.set(LATER.id, "MEMBER");

      const refreshed = await refresh(world, session.refresh_token);

      expect(refreshed.status).toBe(200);
      expect(reached(refreshed.body.login)).toEqual([ACME.id]);
      expect(world.liveKeys().map(({ organizationId }) => organizationId)).toEqual([ACME.id]);
    });
  });

  describe("when he asks for management", () => {
    /** @scenario "Management stays opt-in and applies to organization-wide parts only" */
    it("adds management only where he holds it, and never to a project-narrowed login", async () => {
      const world = loginWorld();

      await logIn(world, { management: true });

      const byOrganization = new Map(
        world.liveKeys().map((key) => [key.organizationId, key.selection.permissions]),
      );
      expect(byOrganization.get(LANGWATCH.id)).toContain("organization:manage");
      expect(byOrganization.get(ACME.id)).not.toContain("organization:manage");

      const plain = loginWorld();
      await logIn(plain);
      expect(
        plain.liveKeys().some((key) => key.selection.permissions.includes("organization:manage")),
      ).toBe(false);

      const narrowed = loginWorld();
      const grant = await startGrant(narrowed, { multi_organization: true, management: true });
      const approved = await narrowed.api.post("/api/auth/cli/approve", {
        user_code: grant.user_code,
        reach: { kind: "projects", project_ids: [SUPPORT_AGENT.id] },
      });
      expect(approved.status).toBe(400);
      await expect(approved.json()).resolves.toMatchObject({
        error: "management_needs_organization",
      });
    });
  });

  describe("when he is removed from ACME", () => {
    /** @scenario "Removal from an organization ends the login there only" */
    it("retires the ACME key and the login goes on elsewhere, saying why", async () => {
      const world = loginWorld();
      const session = await logIn(world);
      world.roles.delete(ACME.id);

      const refreshed = await refresh(world, session.refresh_token);

      expect(refreshed.status).toBe(200);
      expect(reached(refreshed.body.login)).toEqual([LANGWATCH.id, PERSONAL.id].toSorted());
      expect(refreshed.body.login?.removed).toEqual([
        expect.objectContaining({ id: ACME.id, reason: "offboarded" }),
      ]);
      const acmeKey = [...world.keys.values()].find(
        ({ organizationId }) => organizationId === ACME.id,
      );
      expect(acmeKey?.revocationCause).toBe("offboarded");
    });
  });

  describe("when his account is deactivated", () => {
    /** @scenario "A deactivated person's login is refused everywhere" */
    it("refuses the next refresh and retires every key", async () => {
      const world = loginWorld();
      const session = await logIn(world);
      world.deactivated = true;

      const refreshed = await refresh(world, session.refresh_token);

      expect(refreshed.status).toBe(401);
      expect(refreshed.body.error).toBe("invalid_grant");
      expect(world.liveKeys()).toEqual([]);
    });
  });

  describe("when he logs out", () => {
    /** @scenario "Logging out ends the login in every organization" */
    it("revokes every key of the login and notes it in each audit log", async () => {
      const world = loginWorld();
      const session = await logIn(world);

      const out = await world.api.post("/api/auth/cli/logout", {
        refresh_token: session.refresh_token,
        access_token: session.access_token,
      });

      expect(out.status).toBe(200);
      expect(world.liveKeys()).toEqual([]);
      const ended = world.audits.filter(({ action }) => action === "auth.cli_login.ended");
      expect(ended).toHaveLength(3);
      expect((await refresh(world, session.refresh_token)).status).toBe(401);
    });

    /** @scenario "A logout that cannot retire every key keeps the session to try again" */
    it("keeps the session when the ACME key cannot be retired, and a retry finishes", async () => {
      const world = loginWorld();
      const session = await logIn(world);
      world.stuckKeyOrganizations.add(ACME.id);
      const tokens = { refresh_token: session.refresh_token, access_token: session.access_token };

      const stuck = await world.api.post("/api/auth/cli/logout", tokens);
      expect(stuck.status).toBe(503);
      expect(world.liveKeys().map(({ organizationId }) => organizationId)).toEqual([ACME.id]);

      world.stuckKeyOrganizations.clear();
      const retried = await world.api.post("/api/auth/cli/logout", tokens);
      expect(retried.status).toBe(200);
      expect(world.liveKeys()).toEqual([]);
      const ended = world.audits.filter(({ action }) => action === "auth.cli_login.ended");
      expect(ended).toHaveLength(3);
    });

    it("keeps the session when only the access token is sent and a key cannot be retired", async () => {
      const world = loginWorld();
      const session = await logIn(world);
      world.stuckKeyOrganizations.add(ACME.id);

      const stuck = await world.api.post("/api/auth/cli/logout", {
        access_token: session.access_token,
      });
      expect(stuck.status).toBe(503);

      world.stuckKeyOrganizations.clear();
      const retried = await world.api.post("/api/auth/cli/logout", {
        access_token: session.access_token,
      });
      expect(retried.status).toBe(200);
      expect(world.liveKeys()).toEqual([]);
    });
  });

  describe("when he logs out while a refresh is under way", () => {
    /** @scenario "A logout ends what an overlapping refresh added" */
    it("ends the pair and the key the refresh added", async () => {
      const world = loginWorld();
      const session = await logIn(world);
      world.roles.set(LATER.id, "MEMBER");
      let refreshed = 0;
      world.duringLogout = async () => {
        refreshed = (await refresh(world, session.refresh_token)).status;
      };

      const out = await world.api.post("/api/auth/cli/logout", {
        refresh_token: session.refresh_token,
        access_token: session.access_token,
      });

      expect(out.status).toBe(200);
      expect(refreshed).toBe(200);
      expect(world.keys.size).toBe(4);
      expect(world.liveKeys()).toEqual([]);
      await expect(world.sessions.findTokenRecordsForUser({ userId: USER_ID })).resolves.toEqual(
        [],
      );
    });
  });

  describe("when a logout names the tokens of two logins", () => {
    it("keeps both sessions while a key of the second cannot be retired", async () => {
      const world = loginWorld();
      const first = await logIn(world, {
        reach: { kind: "organizations", organization_ids: [LANGWATCH.id] },
      });
      const second = await logIn(world, {
        reach: { kind: "organizations", organization_ids: [ACME.id] },
      });
      world.stuckKeyOrganizations.add(ACME.id);
      const tokens = { refresh_token: first.refresh_token, access_token: second.access_token };

      const stuck = await world.api.post("/api/auth/cli/logout", tokens);
      expect(stuck.status).toBe(503);

      world.stuckKeyOrganizations.clear();
      const retried = await world.api.post("/api/auth/cli/logout", tokens);
      expect(retried.status).toBe(200);
      expect(world.liveKeys()).toEqual([]);
    });
  });

  describe("when an expired login is refreshed and a key cannot be retired", () => {
    /** @scenario "An expired login is kept until every key is retired" */
    it("answers 503 and keeps the record, and the next refresh ends it", async () => {
      const world = loginWorld();
      const session = await logIn(world);
      const key = cliRefreshTokenKey(session.refresh_token);
      const record = JSON.parse(await world.store.get(key)) as Record<string, unknown>;
      await world.store.set({
        key,
        value: JSON.stringify({ ...record, expires_at: Date.now() - 1 }),
        ttlSeconds: 60,
      });
      world.stuckKeyOrganizations.add(ACME.id);

      expect((await refresh(world, session.refresh_token)).status).toBe(503);

      world.stuckKeyOrganizations.clear();
      expect((await refresh(world, session.refresh_token)).status).toBe(401);
      expect(world.liveKeys()).toEqual([]);
    });
  });

  describe("when the login is revoked from devices while a refresh is under way", () => {
    /** @scenario "A refresh that outlasts a revoke from devices undoes itself" */
    it("refuses the refresh and leaves no token and no key it minted", async () => {
      const world = loginWorld();
      const session = await logIn(world);
      world.roles.set(LATER.id, "MEMBER");
      const loginKeys = world.liveKeys();
      world.duringRefresh = async () => {
        for (const key of loginKeys) key.revokedAt = new Date();
        await world.sessions.revokeTokens({ userId: USER_ID });
      };

      const refreshed = await refresh(world, session.refresh_token);

      expect(refreshed.status).toBe(401);
      expect(world.keys.size).toBe(4);
      expect(world.liveKeys()).toEqual([]);
      await expect(world.sessions.findTokenRecordsForUser({ userId: USER_ID })).resolves.toEqual(
        [],
      );
    });
  });

  describe("when an ACME admin revokes his ACME key", () => {
    /** @scenario "An organization admin revokes only their part" */
    it("drops ACME at the next refresh, never mints it again, and keeps the rest", async () => {
      const world = loginWorld();
      const session = await logIn(world);
      const acmeKey = world.liveKeys().find(({ organizationId }) => organizationId === ACME.id);
      acmeKey!.revokedAt = new Date();
      acmeKey!.revocationCause = "user";

      const first = await refresh(world, session.refresh_token);
      const second = await refresh(world, first.body.refresh_token);

      expect(reached(first.body.login)).toEqual([LANGWATCH.id, PERSONAL.id].toSorted());
      expect(first.body.login?.removed).toEqual([
        expect.objectContaining({ id: ACME.id, reason: "revoked" }),
      ]);
      expect(reached(second.body.login)).toEqual([LANGWATCH.id, PERSONAL.id].toSorted());
      expect(world.liveKeys().some(({ organizationId }) => organizationId === ACME.id)).toBe(false);
    });
  });

  describe("when an admin revokes the key of the project's organization", () => {
    /** @scenario "A project session cannot be opened from a revoked part" */
    it("refuses a refresh that names the project", async () => {
      const world = loginWorld();
      const session = await logIn(world);
      const homeKey = world
        .liveKeys()
        .find(({ organizationId }) => organizationId === LANGWATCH.id);
      homeKey!.revokedAt = new Date();

      const forked = await world.api.post("/api/auth/cli/refresh", {
        refresh_token: session.refresh_token,
        project_id: BILLING.id,
      });

      expect(forked.status).toBe(403);
    });

    /** @scenario "A project session ends with the login's key in its organization" */
    it("refuses the next refresh of a project session already open, and keeps the login", async () => {
      const world = loginWorld();
      const session = await logIn(world);
      const child = await refresh(world, session.refresh_token, BILLING.id);
      expect(child.status).toBe(200);
      const homeKey = world
        .liveKeys()
        .find(({ organizationId }) => organizationId === LANGWATCH.id);
      homeKey!.revokedAt = new Date();

      expect((await refresh(world, child.body.refresh_token)).status).toBe(401);
      expect((await refresh(world, session.refresh_token)).status).toBe(200);
    });

    it("refuses a project session whose login key ran out", async () => {
      const world = loginWorld();
      const session = await logIn(world);
      const child = await refresh(world, session.refresh_token, BILLING.id);
      for (const key of world.liveKeys()) key.expiresAt = new Date(Date.now() - 1);

      expect((await refresh(world, child.body.refresh_token)).status).toBe(401);
    });

    it("refuses to open a project whose login key ran out, and keeps the login elsewhere", async () => {
      const world = loginWorld();
      const session = await logIn(world);
      for (const key of world.liveKeys()) {
        if (key.organizationId === LANGWATCH.id) key.expiresAt = new Date(Date.now() - 1);
      }

      expect((await refresh(world, session.refresh_token, BILLING.id)).status).toBe(403);

      const plain = await refresh(world, session.refresh_token);
      expect(plain.status).toBe(200);
      expect(reached(plain.body.login)).toEqual([PERSONAL.id, ACME.id].toSorted());
      expect(world.liveKeys().map(({ organizationId }) => organizationId)).not.toContain(
        LANGWATCH.id,
      );
    });
  });

  describe("when he left the project's organization and a refresh names the project", () => {
    /** @scenario "A refused project refresh leaves the login in place" */
    it("refuses the project and keeps the login in the other organizations", async () => {
      const world = loginWorld();
      const session = await logIn(world);
      world.roles.delete(LANGWATCH.id);

      expect((await refresh(world, session.refresh_token, BILLING.id)).status).toBe(403);

      const plain = await refresh(world, session.refresh_token);
      expect(plain.status).toBe(200);
      expect(reached(plain.body.login)).toEqual([PERSONAL.id, ACME.id].toSorted());
    });
  });

  describe("when a refresh that added an organization fails before it answers", () => {
    let world: ReturnType<typeof loginWorld>;
    let session: Awaited<ReturnType<typeof logIn>>;
    const tokensOnFile = () => world.sessions.findTokenRecordsForUser({ userId: USER_ID });

    beforeEach(async () => {
      world = loginWorld();
      session = await logIn(world);
      world.roles.set(LATER.id, "MEMBER");
      world.areRolesUnreadable = true;
    });

    /** @scenario "A refresh that fails leaves no key it added" */
    it("retires the key and pair it added and keeps the login to refresh again", async () => {
      const before = await tokensOnFile();

      expect((await refresh(world, session.refresh_token)).status).toBe(500);
      expect(world.keys.size).toBe(4);
      expect(world.liveKeys().map(({ organizationId }) => organizationId)).not.toContain(LATER.id);
      await expect(tokensOnFile()).resolves.toEqual(before);

      world.areRolesUnreadable = false;
      const retried = await refresh(world, session.refresh_token);
      expect(retried.status).toBe(200);
      expect(reached(retried.body.login)).toContain(LATER.id);
    });

    it("keeps its pair on file when the key it added cannot be retired", async () => {
      world.stuckKeyOrganizations.add(LATER.id);

      expect((await refresh(world, session.refresh_token)).status).toBe(500);

      const added = world.liveKeys().find(({ organizationId }) => organizationId === LATER.id);
      expect(added).toBeDefined();
      const listed = await tokensOnFile();
      expect(listed.flatMap(({ login }) => login?.parts ?? [])).toContainEqual(
        expect.objectContaining({ organizationId: LATER.id, apiKeyId: added?.id }),
      );
    });
  });

  describe("when ACME limits sessions to one day", () => {
    /** @scenario "Each organization's session limit applies to its part" */
    it("ends the ACME part once its limit passes, the others go on", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const world = loginWorld();
      world.maxSessionDays.set(ACME.id, 1);
      const session = await logIn(world);
      vi.setSystemTime(Date.now() + 2 * DAY_MS);

      const refreshed = await refresh(world, session.refresh_token);

      expect(refreshed.status).toBe(200);
      expect(reached(refreshed.body.login)).toEqual([LANGWATCH.id, PERSONAL.id].toSorted());
      expect(refreshed.body.login?.removed).toEqual([
        expect.objectContaining({ id: ACME.id, reason: "expired", session_limit_days: 1 }),
      ]);
    });
  });

  describe("when the CLI sent no device details and ACME limits sessions to one day", () => {
    it("counts the limit from the login, not from the last refresh", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const world = loginWorld();
      world.maxSessionDays.set(ACME.id, 1);
      const grant = await startGrant(world);
      await world.api.post("/api/auth/cli/approve", {
        user_code: grant.user_code,
        organization_id: LANGWATCH.id,
        reach: { kind: "all" },
      });
      const exchanged = await world.api.post("/api/auth/cli/exchange", {
        device_code: grant.device_code,
      });
      const session = (await exchanged.json()) as SessionAnswer;

      vi.setSystemTime(Date.now() + 0.75 * DAY_MS);
      const first = await refresh(world, session.refresh_token);
      expect(reached(first.body.login)).toContain(ACME.id);
      vi.setSystemTime(Date.now() + 0.75 * DAY_MS);
      const second = await refresh(world, first.body.refresh_token);

      expect(second.status).toBe(200);
      expect(reached(second.body.login)).not.toContain(ACME.id);
    });
  });

  describe("when the CLI holds a login from before this change", () => {
    /** @scenario "A login from before this change keeps working" */
    it("approves, exchanges and refreshes as one organization with no login list", async () => {
      const world = loginWorld();
      const grant = await startGrant(world, {});
      await world.api.post("/api/auth/cli/approve", {
        user_code: grant.user_code,
        organization_id: LANGWATCH.id,
      });
      const exchanged = (await (
        await world.api.post("/api/auth/cli/exchange", { device_code: grant.device_code })
      ).json()) as SessionAnswer;

      const refreshed = await refresh(world, exchanged.refresh_token);

      expect(exchanged.organization.id).toBe(LANGWATCH.id);
      expect(exchanged.login).toBeUndefined();
      expect(refreshed.status).toBe(200);
      expect(refreshed.body.login).toBeUndefined();
    });
  });

  describe("when a stored login record is read back", () => {
    it("keeps every part in the refresh record", async () => {
      const world = loginWorld();
      const session = await logIn(world);

      const record = JSON.parse(await world.store.get(cliRefreshTokenKey(session.refresh_token)));

      expect(record.login.parts).toHaveLength(3);
    });
  });
});
