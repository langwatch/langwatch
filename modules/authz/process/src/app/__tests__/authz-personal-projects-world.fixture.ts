/**
 * Olive's personal project, the people and keys around it, and one question asked every way authz
 * can be asked it, over the real module and its memory rows.
 * @see specs/ai-gateway/governance/personal-project-privacy.feature
 */
import { PermissionDeniedError } from "@langwatch/authorization";
import type { AuthzPrincipalRef } from "@langwatch/authz-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";

import { MemoryAuthzChannels } from "../../channels/memory/memory.authz.channels.ts";
import {
  type AuthzMemoryGrantRow,
  AuthzMemoryStore,
} from "../../repositories/memory/authz-memory.store.ts";
import { memoryAuthzRepositoriesOver } from "../../repositories/memory/memory.authz.repositories.ts";
import { PERSONAL_PROJECTS_OVERSEER_FLAG } from "../../services/authz-personal-project-switch.service.ts";
import { AuthzModule, type AuthzSetup } from "../authz.app.ts";

export const ORG = "org-1";
export const BIRCH = "org-2";
export const BIRCHS = { projectId: "project-bea", teamId: "team-bea" };
export const OLIVES = { projectId: "project-olive", teamId: "team-olive" };
export const OWNERLESS = { projectId: "project-ownerless", teamId: "team-ownerless" };
/** Its own row names Olive and its team's row names Otto. */
export const DISPUTED = { projectId: "project-disputed", teamId: "team-disputed" };
export const ARCHIVED = { projectId: "project-archived", teamId: "team-olive" };
export const SHARED = { projectId: "project-shared", teamId: "team-shared" };

export const user = (id: string): AuthzPrincipalRef => ({ type: "user", id });
export const key = (id: string): AuthzPrincipalRef => ({ type: "apiKey", id });

type GrantSeed = Pick<
  AuthzMemoryGrantRow,
  "principalType" | "principalId" | "roleKey" | "scopeType" | "scopeId"
> &
  Partial<AuthzMemoryGrantRow>;

function grantRow(seed: GrantSeed): AuthzMemoryGrantRow {
  const at = nowInstant();
  return {
    id: `grant-${seed.principalId}-${seed.roleKey}-${seed.scopeId}`,
    organizationId: ORG,
    legacyRole: null,
    source: "test",
    token: null,
    permission: null,
    resourceKind: null,
    projectId: null,
    createdByUserId: null,
    expiresAt: null,
    maxViews: null,
    occurredAt: at,
    createdAt: at,
    revokedAt: null,
    revokedReason: null,
    updatedAt: at,
    ...seed,
  };
}

const organizationWide = { scopeType: "ORGANIZATION", scopeId: ORG } as const;
const birchWide = { organizationId: BIRCH, scopeType: "ORGANIZATION", scopeId: BIRCH } as const;
const person = (
  principalId: string,
  roleKey: string,
  at: Pick<GrantSeed, "scopeType" | "scopeId"> & Partial<AuthzMemoryGrantRow> = organizationWide,
): GrantSeed => ({ principalType: "USER", principalId, roleKey, ...at });

const GRANTS: GrantSeed[] = [
  person("olive", "admin", { scopeType: "TEAM", scopeId: OLIVES.teamId }),
  person("otto", "admin", { scopeType: "TEAM", scopeId: OWNERLESS.teamId }),
  person("olive", "admin", { scopeType: "TEAM", scopeId: DISPUTED.teamId }),
  person("otto", "admin", { scopeType: "TEAM", scopeId: DISPUTED.teamId }),
  person("adam", "admin"),
  { principalType: "GROUP", principalId: "group-admins", roleKey: "admin", ...organizationWide },
  {
    principalType: "GROUP",
    principalId: "group-lookers",
    roleKey: "custom:looker",
    ...organizationWide,
  },
  person("dina", "custom:manager"),
  person("mia", "custom:analyst"),
  person("tess", "viewer", { scopeType: "TEAM", scopeId: OLIVES.teamId }),
  person("pip", "viewer", { scopeType: "PROJECT", scopeId: OLIVES.projectId }),
  person("vera", "custom:looker"),
  person("ada", "admin"),
  person("ada", "custom:looker"),
  person("eve", "custom:looker", {
    ...organizationWide,
    expiresAt: nowInstant().subtract({ milliseconds: 1_000 }),
  }),
  person("rex", "custom:looker", { ...organizationWide, revokedAt: nowInstant() }),
  person("bea", "admin", { organizationId: BIRCH, scopeType: "TEAM", scopeId: BIRCHS.teamId }),
  person("bruno", "admin", birchWide),
  person("viv", "custom:looker-birch", birchWide),
];

type KeySeed = [
  id: string,
  userId: string | null,
  createdByUserId: string | null,
  roleKey: string,
  lineageApiKeyId?: string,
];
const KEYS: KeySeed[] = [
  ["key-olive", "olive", "olive", "admin"],
  ["key-olive-by-adam", "olive", "adam", "admin"],
  ["key-adam", "adam", "adam", "admin"],
  ["key-mia", "mia", "mia", "admin"],
  ["key-tess", "tess", "tess", "admin"],
  ["key-service", null, "adam", "admin"],
  ["key-ada", "ada", "ada", "admin"],
  ["key-ada-by-adam", "ada", "adam", "admin"],
  ["key-ada-unrecorded", "ada", null, "admin"],
  ["key-vera", "vera", "vera", "custom:sender"],
  ["key-staff", null, null, "admin"],
  ["key-olive-through-own", "olive", "olive", "admin", "key-olive"],
  ["key-olive-through-adams", "olive", "olive", "admin", "key-olive-by-adam"],
  ["key-ada-through-own", "ada", "ada", "admin", "key-ada"],
  ["key-ada-through-adams", "ada", "ada", "admin", "key-ada-by-adam"],
  ["key-ada-two-down", "ada", "ada", "admin", "key-ada-through-adams"],
  ["key-ada-through-deleted", "ada", "ada", "admin", "key-gone"],
];

function seededMemory(): AuthzMemoryStore {
  const memory = AuthzMemoryStore.create();
  const at = nowInstant();
  for (const id of [ORG, BIRCH]) memory.organizations.set(id, { name: id, createdAt: at });
  for (const [id, organizationId, isPersonal, ownerUserId] of [
    [OLIVES.teamId, ORG, true, "olive"],
    [OWNERLESS.teamId, ORG, true, null],
    [DISPUTED.teamId, ORG, true, "otto"],
    [SHARED.teamId, ORG, false, null],
    [BIRCHS.teamId, BIRCH, true, "bea"],
  ] as const) {
    memory.teams.push({ id, organizationId, name: id, isPersonal, ownerUserId });
  }
  for (const { projectId, teamId } of [OLIVES, OWNERLESS, DISPUTED, ARCHIVED, SHARED, BIRCHS]) {
    memory.projects.push({
      id: projectId,
      teamId,
      name: projectId,
      isPersonal: teamId !== SHARED.teamId,
      ownerUserId: projectId === DISPUTED.projectId ? "olive" : null,
      apiKey: "",
      createdAt: at,
      archivedAt: projectId === ARCHIVED.projectId ? at : null,
    });
  }
  const people = [
    "olive",
    "otto",
    "adam",
    "gwen",
    "gil",
    "dina",
    "mia",
    "tess",
    "pip",
    "vera",
    "ada",
  ];
  for (const [organizationId, userId] of [
    ...[...people, "eve", "rex"].map((id) => [ORG, id] as const),
    ...["bea", "bruno", "viv"].map((id) => [BIRCH, id] as const),
  ]) {
    memory.memberships.set(memory.membershipKey(organizationId, userId), {
      role: ["adam", "ada", "bruno"].includes(userId) ? "ADMIN" : "MEMBER",
      disabled: false,
      membershipStamp: `stamp-${userId}`,
      pendingSsoGrantId: null,
      createdAt: at,
    });
  }
  for (const [id, organizationId, permissions] of [
    ["analyst", ORG, ["analytics:view", "traces:view", "project:view"]],
    ["manager", ORG, ["organization:manage", "traces:view"]],
    ["sender", ORG, ["traces:create"]],
    ["looker", ORG, ["personalProjects:view"]],
    ["looker-birch", BIRCH, ["personalProjects:view"]],
  ] as const) {
    memory.roleHeads.push({
      id,
      organizationId,
      name: id,
      description: null,
      permissions: [...permissions],
      kind: "custom",
      occurredAt: at,
      deletedAt: null,
      updatedAt: at,
    });
  }
  for (const [userId, groupId] of [
    ["gwen", "group-admins"],
    ["gil", "group-lookers"],
  ] as const) {
    memory.groups.push({
      id: groupId,
      organizationId: ORG,
      name: groupId,
      slug: groupId,
      scimSource: null,
    });
    memory.groupMemberships.push({ userId, groupId });
  }
  for (const [id, userId, createdByUserId, roleKey, lineageApiKeyId = null] of KEYS) {
    memory.apiKeys.push({
      id,
      organizationId: ORG,
      name: id,
      userId,
      createdByUserId,
      lineageApiKeyId,
      isSystemManaged: id === "key-staff",
      revokedAt: null,
    });
    memory.grants.push(
      grantRow({ principalType: "API_KEY", principalId: id, roleKey, ...organizationWide }),
    );
  }
  memory.grants.push(...GRANTS.map(grantRow));
  return memory;
}

/** Overseer access off, as where nobody ever set it, and on. */
export type State = "off" | "on";
export const STATES: readonly State[] = ["off", "on"];

export function world({ sealed = [] }: { sealed?: readonly string[] } = {}) {
  const channels = MemoryAuthzChannels.create();
  const memory = seededMemory();
  const repositories = memoryAuthzRepositoriesOver({ memory });
  const reads: string[] = [];
  const read = new Proxy(repositories.read, {
    get(target, name, receiver) {
      const member: unknown = Reflect.get(target, name, receiver);
      if (typeof member !== "function" || !String(name).startsWith("find")) return member;
      return (...args: unknown[]) => {
        reads.push(String(name));
        return Reflect.apply(member, target, args);
      };
    },
  });
  const authz = AuthzModule.create({
    dependencies: {},
    config: {
      epochCacheEnabled: false,
      demoProjectId: undefined,
      demoProjectUserId: undefined,
      demoProjectSlug: undefined,
      personalProjectsSealedOrganizationIds: sealed,
    },
    resources: { own: () => void 0, ownService: () => void 0 },
    secrets: createApiFixture<AuthzSetup["secrets"]>({}, "AuthzSecrets"),
    channels,
    repositories: { ...repositories, read },
  });
  return {
    authz,
    reads,
    /** What deleting the account leaves behind: rows that name nobody. */
    eraseOlive: () => {
      for (const row of [...memory.teams, ...memory.projects]) {
        if (row.ownerUserId === "olive") row.ownerUserId = null;
      }
    },
    /** A suspension, or its end: the person's grants stay on record throughout. */
    suspend: (userId: string, disabled = true) => {
      const member = memory.memberships.get(memory.membershipKey(ORG, userId));
      if (member) member.disabled = disabled;
    },
    takeRight: (userId: string) => {
      for (const row of memory.grants) {
        if (row.principalId === userId && row.roleKey === "custom:looker") {
          row.revokedAt = nowInstant();
        }
      }
    },
    turn: (state: State, organizationId = ORG) => {
      const target = { flag: PERSONAL_PROJECTS_OVERSEER_FLAG, organizationId } as const;
      if (state === "on") channels.flags.release(target);
      else channels.flags.withhold(target);
    },
    breakFlag: () => {
      channels.flags.makeUnreadable({ flag: PERSONAL_PROJECTS_OVERSEER_FLAG, organizationId: ORG });
    },
  };
}

/** A world in one state; off leaves the flag as nobody ever set it. */
export function worldIn(state: State, options: { sealed?: readonly string[] } = {}) {
  const made = world(options);
  if (state === "on") made.turn(state);
  return made;
}

export const permission = "traces:view" as const;
export const PURPOSE = { kind: "route", route: "traces.list" } as const;

/** One question, asked every way authz can be asked it. */
export async function askEveryWay({
  authz,
  principal,
  at,
}: {
  authz: AuthzModule;
  principal: AuthzPrincipalRef;
  at: { projectId: string; teamId: string };
}): Promise<Record<string, boolean>> {
  const byHand = {
    type: "project",
    id: at.projectId,
    teamId: at.teamId,
    organizationId: ORG,
  } as const;
  const batch = { principal, permission, organizationId: ORG };
  const [resolved, held, any, byIds] = await Promise.all([
    authz.getScope({ projectId: at.projectId }),
    authz.effectivePermissions({ principal, scope: byHand }),
    authz.canAnyByIds({
      principal,
      permissions: ["traces:update", permission],
      projectId: at.projectId,
    }),
    authz.checkByIds({ principal, permission, projectId: at.projectId }),
  ]);
  const withTeams = await authz.canBatchByIds({
    ...batch,
    teams: [{ teamId: at.teamId }],
    projects: [at, SHARED],
  });
  const withoutTeams = await authz.canBatchByIds({
    ...batch,
    teams: [],
    projects: [{ projectId: at.projectId }],
  });
  const minted = await authz
    .authorize({
      principal,
      permission,
      scope: byHand,
      proof: { actor: { type: "user", id: "door" }, purpose: PURPOSE },
    })
    .then(
      () => true,
      (error: unknown) => {
        if (error instanceof PermissionDeniedError) return false;
        throw error;
      },
    );
  const forKey =
    principal.type === "apiKey"
      ? {
          hasApiKeyPermission: await authz.hasApiKeyPermission({
            apiKeyId: principal.id,
            userId: null,
            organizationId: ORG,
            scope: { type: "project", id: at.projectId, teamId: at.teamId },
            permission,
          }),
        }
      : {};
  return {
    canByHand: await authz.can({ principal, permission, scope: byHand }),
    canResolved: await authz.can({ principal, permission, scope: resolved }),
    effectivePermissions: held.includes(permission),
    canAnyByIds: any.allowed,
    checkByIds: byIds.allowed,
    batchWithTeam: withTeams.projects.get(at.projectId) ?? false,
    batchTeam: withTeams.teams.get(at.teamId) ?? false,
    batchWithoutTeam: withoutTeams.projects.get(at.projectId) ?? false,
    proof: minted,
    ...forKey,
  };
}
