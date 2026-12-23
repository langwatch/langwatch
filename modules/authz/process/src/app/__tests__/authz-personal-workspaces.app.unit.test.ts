/**
 * Who reaches a personal workspace, asked through every way authz answers a question, over the
 * real module and its memory rows.
 * @see modules/authz/specs/permission-resolution.feature
 * @vitest-environment node
 */
import { type AuthzPermission, PermissionDeniedError } from "@langwatch/authorization";
import type { AuthzPrincipalRef } from "@langwatch/authz-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { nowInstant } from "@langwatch/time";
import { describe, expect, it } from "vitest";

import { MemoryAuthzChannels } from "../../channels/memory/memory.authz.channels.ts";
import {
  type AuthzMemoryGrantRow,
  AuthzMemoryStore,
} from "../../repositories/memory/authz-memory.store.ts";
import { memoryAuthzRepositoriesOver } from "../../repositories/memory/memory.authz.repositories.ts";
import { PERSONAL_PROJECTS_OVERSEER_FLAG } from "../../services/authz-personal-project-switch.service.ts";
import { AuthzModule, type AuthzSetup } from "../authz.app.ts";

const ORG = "org-1";
const OLIVES = { projectId: "project-olive", teamId: "team-olive" };
/** Its team is personal; the project row does not say so and names no owner. */
const OWNERLESS = { projectId: "project-ownerless", teamId: "team-ownerless" };
const ARCHIVED = { projectId: "project-archived", teamId: OLIVES.teamId };
const SHARED = { projectId: "project-shared", teamId: "team-shared" };
type Place = typeof SHARED;

const permission = "traces:view" as const;
const READS = [
  "traces:view",
  "analytics:view",
  "project:view",
] as const satisfies readonly AuthzPermission[];

const MEMBER_KEEPS = [
  "organization:view",
  "members:view",
  "aiTools:view",
  "subscription:upgrade",
] as const satisfies readonly AuthzPermission[];
/** Each holds the organization's MEMBER grant, and admin on their own personal project's team. */
const STAFF: readonly {
  who: string;
  id: string;
  alsoHolds?: GrantSeed["roleKey"];
  keeps: readonly AuthzPermission[];
}[] = [
  { who: "an ordinary member", id: "mel", keeps: MEMBER_KEEPS },
  {
    who: "a Billing-role holder",
    id: "bill",
    alsoHolds: "billing",
    keeps: [...MEMBER_KEEPS, "subscription:manage", "seatRequests:view", "seatRequests:manage"],
  },
  {
    who: "a non-admin with a custom role",
    id: "cora",
    alsoHolds: "custom:officer",
    keeps: [...MEMBER_KEEPS, "sso:view", "governance:view"],
  },
];
const ownOf = (id: string): Place => ({ projectId: `project-${id}`, teamId: `team-${id}` });

const user = (id: string): AuthzPrincipalRef => ({ type: "user", id });
const key = (id: string): AuthzPrincipalRef => ({ type: "apiKey", id });

type GrantSeed = Pick<
  AuthzMemoryGrantRow,
  "principalType" | "principalId" | "roleKey" | "scopeType" | "scopeId"
>;
const organizationWide = { scopeType: "ORGANIZATION", scopeId: ORG } as const;

const GRANTS: GrantSeed[] = [
  ...(
    [
      ["olive", "admin", "TEAM", OLIVES.teamId],
      ["otto", "admin", "TEAM", OWNERLESS.teamId],
      ["tess", "viewer", "TEAM", OLIVES.teamId],
      ["adam", "admin", "ORGANIZATION", ORG],
      ["dina", "custom:manager", "ORGANIZATION", ORG],
      ["mia", "custom:analyst", "ORGANIZATION", ORG],
      ...STAFF.flatMap(({ id, alsoHolds }) => [
        [id, "admin", "TEAM", ownOf(id).teamId] as const,
        [id, "member", "ORGANIZATION", ORG] as const,
        ...(alsoHolds ? [[id, alsoHolds, "ORGANIZATION", ORG] as const] : []),
      ]),
    ] as const
  ).map(([principalId, roleKey, scopeType, scopeId]) => ({
    principalType: "USER" as const,
    principalId,
    roleKey,
    scopeType,
    scopeId,
  })),
  {
    principalType: "GROUP",
    principalId: "group-admins",
    roleKey: "admin",
    ...organizationWide,
  },
  {
    principalType: "GROUP",
    principalId: "group-analysts",
    roleKey: "custom:analyst",
    ...organizationWide,
  },
  ...["key-olive", "key-adam", "key-mia", "key-service"].map((principalId) => ({
    principalType: "API_KEY" as const,
    principalId,
    roleKey: "admin" as const,
    ...organizationWide,
  })),
  {
    principalType: "API_KEY",
    principalId: "key-ingest",
    roleKey: "custom:sender",
    scopeType: "PROJECT",
    scopeId: OLIVES.projectId,
  },
];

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

function seededMemory(): AuthzMemoryStore {
  const memory = AuthzMemoryStore.create();
  const at = nowInstant();
  memory.organizations.set(ORG, { name: ORG, createdAt: at });
  for (const [id, isPersonal, ownerUserId] of [
    [OLIVES.teamId, true, "olive"],
    [OWNERLESS.teamId, true, null],
    [SHARED.teamId, false, null],
    ...STAFF.map(({ id }) => [ownOf(id).teamId, true, id] as const),
  ] as const) {
    memory.teams.push({ id, organizationId: ORG, name: id, isPersonal, ownerUserId });
  }
  for (const { projectId, teamId } of [
    OLIVES,
    OWNERLESS,
    ARCHIVED,
    SHARED,
    ...STAFF.map(({ id }) => ownOf(id)),
  ]) {
    memory.projects.push({
      id: projectId,
      teamId,
      name: projectId,
      isPersonal: teamId !== OWNERLESS.teamId && teamId !== SHARED.teamId,
      apiKey: "",
      createdAt: at,
      archivedAt: projectId === ARCHIVED.projectId ? at : null,
    });
  }
  const people = ["olive", "otto", "tess", "adam", "dina", "gwen", "mia", "gus"];
  for (const userId of [...people, ...STAFF.map(({ id }) => id)]) {
    memory.memberships.set(memory.membershipKey(ORG, userId), {
      role: userId === "adam" ? "ADMIN" : "MEMBER",
      disabled: false,
      membershipStamp: `stamp-${userId}`,
      pendingSsoGrantId: null,
      createdAt: at,
    });
  }
  for (const [id, permissions] of [
    ["analyst", ["analytics:view", "traces:view", "project:view"]],
    ["manager", ["organization:manage", "traces:view"]],
    ["sender", ["traces:create"]],
    ["officer", ["sso:view", "governance:view", ...READS]],
  ] as const) {
    memory.roleHeads.push({
      id,
      organizationId: ORG,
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
    ["gus", "group-analysts"],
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
  for (const [id, userId] of [
    ["key-olive", "olive"],
    ["key-adam", "adam"],
    ["key-mia", "mia"],
    ["key-service", null],
    ["key-ingest", null],
  ] as const) {
    memory.apiKeys.push({
      id,
      organizationId: ORG,
      name: id,
      userId,
      createdByUserId: userId,
      revokedAt: null,
    });
  }
  memory.grants.push(...GRANTS.map(grantRow));
  return memory;
}

/** Overseer access, off unless a test turns it on. */
type State = "off" | "on";
const STATES: readonly State[] = ["off", "on"];

function world(state: State = "off") {
  const channels = MemoryAuthzChannels.create();
  if (state === "on") {
    channels.flags.release({ flag: PERSONAL_PROJECTS_OVERSEER_FLAG, organizationId: ORG });
  }
  const repositories = memoryAuthzRepositoriesOver({ memory: seededMemory() });
  const lineageReads: string[] = [];
  const read = new Proxy(repositories.read, {
    get(target, name, receiver) {
      const member: unknown = Reflect.get(target, name, receiver);
      if (
        typeof member !== "function" ||
        !/Lineage|Ownership|TeamOrganization/.test(String(name))
      ) {
        return member;
      }
      return (...args: unknown[]) => {
        lineageReads.push(String(name));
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
    },
    resources: { own: () => void 0, ownService: () => void 0 },
    secrets: createApiFixture<AuthzSetup["secrets"]>({}, "AuthzSecrets"),
    channels,
    repositories: { ...repositories, read },
  });
  return { authz, lineageReads };
}

const PURPOSE = { kind: "route", route: "traces.list" } as const;
const byHand = ({ projectId, teamId }: Place) =>
  ({ type: "project", id: projectId, teamId, organizationId: ORG }) as const;

const isGranted = (asked: Promise<unknown>) =>
  asked.then(
    () => true,
    (error: unknown) => {
      if (error instanceof PermissionDeniedError) return false;
      throw error;
    },
  );

/** One question, asked every way authz can be asked it. */
async function askEveryWay({
  authz,
  principal,
  at,
  permission,
}: {
  authz: AuthzModule;
  principal: AuthzPrincipalRef;
  at: Place;
  permission: AuthzPermission;
}): Promise<Record<string, boolean>> {
  const { projectId, teamId } = at;
  const scope = byHand(at);
  const resolved = await authz.getScope({ projectId });
  const batch = { principal, permission, organizationId: ORG };
  const withTeams = await authz.canBatchByIds({
    ...batch,
    teams: [{ teamId }],
    projects: [at, SHARED],
  });
  const withoutTeams = await authz.canBatchByIds({
    ...batch,
    teams: [],
    projects: [{ projectId }],
  });
  const many = await authz.canBatchPermissionsByIds({
    principal,
    permissions: ["datasets:manage", permission],
    organizationId: ORG,
    teams: [],
    projects: [at],
  });
  const actor = { type: "user", id: "door" } as const;
  const answers: Record<string, boolean> = {
    can: await authz.can({ principal, permission, scope }),
    canResolved: await authz.can({ principal, permission, scope: resolved }),
    canTeam: await authz.can({
      principal,
      permission,
      scope: { type: "team", id: teamId, organizationId: ORG },
    }),
    canResource: await authz.can({
      principal,
      permission,
      scope: { type: "resource", kind: "trace", id: "t", projectId, teamId, organizationId: ORG },
    }),
    effective: (await authz.effectivePermissions({ principal, scope })).includes(permission),
    checkByIds: (await authz.checkByIds({ principal, permission, projectId })).allowed,
    checkTeamById: (await authz.checkByIds({ principal, permission, teamId })).allowed,
    canAnyByIds: (await authz.canAnyByIds({ principal, permissions: [permission], projectId }))
      .allowed,
    batchProject: withTeams.projects.get(projectId) ?? false,
    batchTeam: withTeams.teams.get(teamId) ?? false,
    batchProjectAlone: withoutTeams.projects.get(projectId) ?? false,
    batchPermissions: many.byPermission.get(permission)?.projects.get(projectId) ?? false,
    authorize: await isGranted(authz.authorize({ principal, permission, scope })),
    proof: await isGranted(
      authz.authorize({ principal, permission, scope, proof: { actor, purpose: PURPOSE } }),
    ),
  };
  if (principal.type === "user") {
    const { id: userId } = principal;
    const door = { tier: "project", id: projectId } as const;
    answers.door = (await authz.getDecision({ userId, permission, scope: door })).permitted;
    answers.hasPermission = await authz.hasPermission({ userId, permission, projectId });
  }
  if (principal.type === "apiKey") {
    answers.hasApiKeyPermission = await authz.hasApiKeyPermission({
      apiKeyId: principal.id,
      userId: null,
      organizationId: ORG,
      scope: { type: "project", id: projectId, teamId },
      permission,
    });
  }
  return answers;
}

async function answersOf({
  principal,
  at,
  asked = permission,
  state = "off",
}: {
  principal: AuthzPrincipalRef;
  at: Place;
  asked?: AuthzPermission;
  state?: State;
}): Promise<boolean[]> {
  const { authz } = world(state);
  return [
    ...new Set(Object.values(await askEveryWay({ authz, principal, at, permission: asked }))),
  ];
}

describe("given Olive's personal project", () => {
  /** @scenario "An organization-wide role stops at a personal workspace" */
  /** @scenario "Every way of asking gives the same answer about a personal workspace" */
  it.each([
    ["directly", user("mia")],
    ["through a group", user("gus")],
  ])("refuses a non-admin whose role is organization-wide %s, every way", async (_how, who) => {
    expect(await answersOf({ principal: who, at: OLIVES })).toEqual([false]);
    expect(await answersOf({ principal: who, at: OLIVES, state: "on" })).toEqual([false]);
    expect(await answersOf({ principal: who, at: SHARED })).toEqual([true]);
  });

  /** @scenario "An organization admin's grants reach a personal workspace" */
  it.each([
    ["by role", user("adam")],
    ["by a direct organization:manage grant", user("dina")],
    ["through a group", user("gwen")],
  ])("allows an admin %s only with overseer access on, every way", async (_how, who) => {
    expect(await answersOf({ principal: who, at: OLIVES })).toEqual([false]);
    expect(await answersOf({ principal: who, at: OLIVES, state: "on" })).toEqual([true]);
  });

  /** @scenario "A grant on a personal workspace itself keeps its reach" */
  it.each([
    ["its owner", user("olive"), OLIVES],
    ["the owner of one with no owner on record", user("otto"), OWNERLESS],
  ])("allows %s whatever overseer access says, every way", async (_who, principal, at) => {
    for (const state of STATES) expect(await answersOf({ principal, at, state })).toEqual([true]);
  });

  /** @scenario "A grant on a personal workspace itself keeps its reach" */
  it("refuses someone granted a role on its team, with overseer access on or off", async () => {
    const principal = user("tess");

    expect(await answersOf({ principal, at: OLIVES })).toEqual([false]);
    expect(await answersOf({ principal, at: OLIVES, state: "on" })).toEqual([false]);
  });

  /** @scenario "An API key reaches a personal workspace only as far as its user does" */
  it.each([
    ["an admin's key", "key-adam", false, true],
    ["the owner's key", "key-olive", true, true],
    ["a key with no user", "key-service", false, false],
    ["a non-admin's key", "key-mia", false, false],
  ])("answers %s the same way everywhere", async (_whose, id, whileOff, whileOn) => {
    const principal = key(id);

    expect(await answersOf({ principal, at: OLIVES })).toEqual([whileOff]);
    expect(await answersOf({ principal, at: OLIVES, state: "on" })).toEqual([whileOn]);
  });

  /** @scenario "An organization-wide role stops at a personal workspace" */
  it("refuses the role where only the team row says it is personal", async () => {
    expect(await answersOf({ principal: user("mia"), at: OWNERLESS })).toEqual([false]);
  });

  /** @scenario "A scope that leaves out whether it is personal is never taken as shared" */
  it("refuses the role on an archived project, and on one nothing knows", async () => {
    const { authz } = world();
    const ask = (scope: Place) =>
      authz.can({ principal: user("mia"), permission, scope: byHand(scope) });

    expect(await ask(ARCHIVED)).toBe(false);
    expect(await ask({ projectId: "project-unknown", teamId: "team-unknown" })).toBe(false);
  });

  /** @scenario "PP01d A scope nothing answers for is never taken as shared" */
  it("refuses the role on both in a batch, beside a shared project it reaches", async () => {
    const unknown = { projectId: "project-unknown", teamId: "team-unknown" };
    const { projects, teams } = await world().authz.canBatchByIds({
      principal: user("mia"),
      permission,
      organizationId: ORG,
      teams: [{ teamId: unknown.teamId }, { teamId: SHARED.teamId }],
      projects: [ARCHIVED, unknown, SHARED],
    });

    expect([...projects.values()]).toEqual([false, false, true]);
    expect([...teams.values()]).toEqual([false, true]);
  });

  it("takes traces sent with a key granted on the project, reading nothing more", async () => {
    const { authz, lineageReads } = world();

    await expect(
      authz.hasApiKeyPermission({
        apiKeyId: "key-ingest",
        userId: null,
        organizationId: ORG,
        scope: { type: "project", id: OLIVES.projectId, teamId: OLIVES.teamId },
        permission: "traces:create",
      }),
    ).resolves.toBe(true);
    expect(lineageReads).toEqual([]);
  });
});

describe.each(STAFF)("given $who, with a personal project of their own", ({ id, keeps }) => {
  const effectiveAt = ({ projectId }: Place) =>
    world().authz.effectivePermissionsFor({ projectId }, { id });

  /** @scenario "A permission only the organization confers is kept in a personal workspace" */
  it("keeps them in the set the browser reads there, as at the organization", async () => {
    const { permissions, organizationPermissions } = await effectiveAt(ownOf(id));

    expect(permissions).toEqual(expect.arrayContaining([...keeps, ...READS]));
    expect(organizationPermissions).toEqual(expect.arrayContaining([...keeps]));
  });

  /** @scenario "A permission only the organization confers is kept in a personal workspace" */
  it.each(keeps)("keeps %s on it, however it is asked", async (kept) => {
    const own = { principal: user(id), at: ownOf(id), asked: kept };
    expect(await answersOf(own)).toEqual([true]);
  });

  /** @scenario "A permission only the organization confers is kept in a personal workspace" */
  it("holds those and nothing else in a colleague's", async () => {
    const { permissions } = await effectiveAt(OLIVES);

    expect(new Set(permissions)).toEqual(new Set(keeps));
  });

  /** @scenario "A permission only the organization confers is kept in a personal workspace" */
  it.each(READS)("is refused %s in a colleague's, however it is asked", async (read) => {
    const colleagues = { principal: user(id), at: OLIVES, asked: read };
    expect(await answersOf(colleagues)).toEqual([false]);
  });
});

describe("what a decision on a shared project looks up", () => {
  const batch = { permission, organizationId: ORG, teams: [], projects: [SHARED] };

  it("by id: the one lineage read it always made", async () => {
    const { authz, lineageReads } = world();
    await authz.checkByIds({ principal: user("mia"), permission, projectId: SHARED.projectId });

    expect(lineageReads).toEqual(["findProjectLineage"]);
  });

  it("in a batch: one read for all its projects, and the aggregate gate's per project", async () => {
    const { authz, lineageReads } = world();
    await authz.canBatchByIds({ ...batch, principal: user("mia") });

    expect(lineageReads).toEqual(["findProjectOwnerships", "findProjectLineage"]);
  });

  /** @scenario "A scope that leaves out whether it is personal is never taken as shared" */
  it.each(["adam", "gwen", "olive", "mia"])(
    "with a scope built by hand, asked by %s: one read, and none for a kept permission",
    async (who) => {
      const { authz, lineageReads } = world();
      const scope = byHand(SHARED);
      for (const kept of ["project:manage", "organization:view"] as const) {
        await authz.can({ principal: user(who), permission: kept, scope });
      }
      expect(lineageReads).toEqual([]);

      await authz.can({ principal: user(who), permission, scope });
      expect(lineageReads).toEqual(["findProjectLineage"]);
    },
  );
});
