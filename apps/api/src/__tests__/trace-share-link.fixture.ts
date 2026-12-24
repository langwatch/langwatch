/**
 * The trace module's own share route over the share and authz modules, each real over memory. The
 * door is a fake that resolves a named credential and asks the real authz for each permission.
 */
import { ApiKeyPermissionDeniedError } from "@langwatch/api-key-contract";
import type { RestAuditRow } from "@langwatch/api/hosting";
import {
  canonicalErrorResponse,
  createRestRuntime,
  principalOfCredential,
  projectCredentialOfRequest,
  recordProjectCredential,
} from "@langwatch/api/rest";
import type {
  AuthzPermission,
  RestProjectIdentity,
  RestResolvedProjectCredential,
} from "@langwatch/authorization";
import { AuthzApi, staffAccessPermissions } from "@langwatch/authz-contract";
import { authzOverMemory } from "@langwatch/authz-process/testing";
import { DataRetentionApi, type PinnedTrace } from "@langwatch/data-retention-contract";
import { bootInstalledProcess } from "@langwatch/process";
import { memoryStores } from "@langwatch/process-stores";
import { testPeer } from "@langwatch/process/testing";
import { ProjectApi } from "@langwatch/project-contract";
import { ShareApi, type ShareViewer } from "@langwatch/share-contract";
import { StoredObjectApi } from "@langwatch/stored-object-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { restTestAuthorization } from "@langwatch/test-harness/trpc-members";

import { processModules } from "../process-modules.generated.ts";

export const ORG = "org-acme";
export const TRACE_ID = "trace-1";
export const SHOP = project({ id: "project-shop", teamId: "team-shop", ownerUserId: null });
export const OLIVES = project({ id: "project-olive", teamId: "team-olive", ownerUserId: "olive" });

function project({
  id,
  teamId,
  ownerUserId,
}: Pick<RestProjectIdentity, "id" | "teamId" | "ownerUserId">): RestProjectIdentity {
  return {
    id,
    teamId,
    ownerUserId,
    isPersonal: ownerUserId !== null,
    name: id,
    slug: id,
    organizationId: ORG,
    kind: "application",
  };
}

/** Each key: its user, its maker and the role it holds across the organization. */
const KEYS = {
  "key-olive": ["olive", "olive", "admin"],
  "key-adam": ["adam", "adam", "admin"],
  "key-alice": ["alice", "alice", "custom:sharer"],
  "key-bob": ["bob", "bob", "custom:sharer"],
  "key-share-only": ["alice", "alice", "custom:share-only"],
  "key-service": [null, "adam", "admin"],
  "key-staff": [null, null, "custom:staff"],
} as const;
export type KeyName = keyof typeof KEYS;
/** A key by its name, a person's CLI login, or a project's old key. */
export type Caller = KeyName | `login:${string}` | "old-key";

function credentialOf({
  caller,
  at,
}: {
  caller: Caller;
  at: RestProjectIdentity;
}): RestResolvedProjectCredential {
  if (caller === "old-key") return { type: "legacyProjectKey", project: at };
  if (caller.startsWith("login:")) {
    const userId = caller.slice("login:".length);
    return { type: "cliAccessToken", userId, organizationId: ORG, project: at };
  }
  return {
    type: "apiKey",
    apiKeyId: caller,
    userId: KEYS[caller as KeyName][0],
    organizationId: ORG,
    ingestSourceType: null,
    ingestionTemplateId: null,
    ...(caller === "key-staff" ? { isStaffAccessKey: true } : {}),
    project: at,
  };
}

/** Olive's personal project and the shared Shop, in which Alice and Bob are members. */
function seededAuthz() {
  const memory = authzOverMemory();
  memory.placeProject({ projectId: SHOP.id, teamId: SHOP.teamId, organizationId: ORG });
  memory.placePersonalProject({
    projectId: OLIVES.id,
    teamId: OLIVES.teamId,
    organizationId: ORG,
    ownerUserId: "olive",
  });
  const bind = (userId: string, type: "TEAM" | "ORGANIZATION", id: string, roleKey: string) =>
    memory.bindRole({ organizationId: ORG, userId, roleKey, scope: { type, id } });
  for (const userId of ["olive", "alice", "bob"]) {
    memory.seatMember({ organizationId: ORG, userId, role: "MEMBER" });
  }
  memory.seatMember({ organizationId: ORG, userId: "adam", role: "ADMIN" });
  bind("olive", "TEAM", OLIVES.teamId, "admin");
  bind("adam", "ORGANIZATION", ORG, "admin");
  bind("alice", "TEAM", SHOP.teamId, "admin");
  bind("bob", "TEAM", SHOP.teamId, "admin");
  for (const [roleId, permissions] of [
    ["sharer", ["traces:share", "traces:view"]],
    ["share-only", ["traces:share"]],
    // Everything an operator may approve in one organization (ADR-202).
    ["staff", staffAccessPermissions({ scopes: ["org:metadata", "org:content", "org:support"] })],
  ] as const) {
    memory.defineRole({ organizationId: ORG, roleId, permissions });
  }
  for (const [id, [userId, createdByUserId, roleKey]] of Object.entries(KEYS)) {
    memory.placeApiKey({ id, organizationId: ORG, userId, createdByUserId, roleKey });
  }
  return memory;
}

type Memory = ReturnType<typeof seededAuthz>;

/** Whether the credential holds the permission, as the project door asks it. */
function holds({
  authz,
  credential,
  permission,
}: {
  authz: Memory["authz"];
  credential: RestResolvedProjectCredential;
  permission: AuthzPermission;
}): Promise<boolean> {
  const { id, teamId, organizationId } = credential.project;
  const principal = principalOfCredential(credential);
  // The real door asks an old key's scope (legacy-project-key-scope.feature): here it always
  // passes, so what refuses it in a personal project is the share module.
  if (!principal) return Promise.resolve(true);
  return authz.can({
    principal,
    permission,
    scope: { type: "project", id, teamId, organizationId },
  });
}

function pinOf({ projectId, traceId }: { projectId: string; traceId: string }): PinnedTrace {
  const createdAt = new Date(0);
  return {
    id: traceId,
    projectId,
    traceId,
    userId: null,
    source: "share",
    reason: null,
    createdAt,
  };
}

export async function bootShareRoute() {
  const memory = seededAuthz();
  const pins: string[] = [];
  const runtime = await bootInstalledProcess({
    role: "api",
    modules: processModules.filter(({ name }) => name === "share"),
    config: {},
    stores: memoryStores(),
    peers: [
      testPeer({ token: AuthzApi, instance: memory.authz }),
      testPeer({
        token: DataRetentionApi,
        instance: createApiFixture<DataRetentionApi>({
          autoPin: async (input) => {
            pins.push(input.traceId);
            return pinOf(input);
          },
        }),
      }),
      testPeer({
        token: ProjectApi,
        instance: createApiFixture<ProjectApi>({
          findTraceSharingConfig: async () => ({ orgEnabled: true, projectEnabled: true }),
          findOrganizationId: async () => ORG,
        }),
      }),
      testPeer({ token: StoredObjectApi, instance: createApiFixture<StoredObjectApi>() }),
    ],
  });
  const shares = runtime.service(ShareApi);

  const audited: RestAuditRow[] = [];
  let caller: Caller = "old-key";
  let at = SHOP;
  const rest = createRestRuntime({
    audit: {
      record: (row) => {
        audited.push(row);
      },
    },
    authorization: restTestAuthorization(),
    // It admits every staff key, so what refuses one is a permission it lacks.
    staffAccess: {
      admit: async () => ({
        staff: { principal: "agent-1", approverUserId: "operator", reason: null },
        spendApproved: true,
        finish: async () => {},
      }),
      refused: async () => {},
    },
    identity: {
      authenticate: async ({ request, permissions }) => {
        const credential = credentialOf({ caller, at });
        for (const permission of permissions) {
          if (!(await holds({ authz: memory.authz, credential, permission }))) {
            throw new ApiKeyPermissionDeniedError(permission);
          }
        }
        recordProjectCredential(request, credential);
        const principal = principalOfCredential(credential);
        return {
          actor: principal?.type === "user" ? principal : null,
          scope: { tier: "project", id: at.id },
        };
      },
    },
  });
  const family = rest.mount(legacyTraceRouter() as Parameters<typeof rest.mount>[0], {
    app: () => ({ shares: () => shares }),
    onError: canonicalErrorResponse,
    // As modules/trace/process/src/trace.module.ts provides them.
    middlewareContext: [
      {
        middlewareContext: "tracesRestCredential",
        resolve: (request: Request) => ({
          principal: principalOfCredential(projectCredentialOfRequest(request)),
        }),
      },
    ],
  });

  return {
    memory,
    shares,
    pins,
    audited,
    stop: () => runtime.stop(),
    /** `POST /api/trace/{id}/share`, called as the credential named. */
    share: async (as: Caller, project = SHOP, body?: unknown) => {
      caller = as;
      at = project;
      const response = await family.request(`/api/trace/${TRACE_ID}/share`, {
        method: "POST",
        ...(body === undefined
          ? {}
          : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      });
      return { status: response.status, body: (await response.json()) as Record<string, unknown> };
    },
    /** What the share page finds behind a path the API answered. */
    open: (path: unknown, viewer: ShareViewer = { type: "anonymous" }) =>
      shares.resolveForViewer({ token: String(path).replace(/^\/share\//, ""), viewer }),
    links: (project = SHOP) =>
      shares.listForResource({
        projectId: project.id,
        resourceType: "TRACE",
        resourceId: TRACE_ID,
      }),
  };
}

export type ShareRoute = Awaited<ReturnType<typeof bootShareRoute>>;

/** The route family as the installed trace module declares it. */
function legacyTraceRouter(): unknown {
  const trace = processModules.find(({ name }) => name === "trace");
  for (const transport of trace?.transports ?? []) {
    if (transport.protocol !== "rest") continue;
    const router = transport.router() as { namespace?: string };
    if (router.namespace === "trace-legacy") return router;
  }
  throw new Error("the trace module declares no trace-legacy family");
}
