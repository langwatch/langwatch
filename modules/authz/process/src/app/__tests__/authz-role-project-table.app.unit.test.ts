/**
 * Who may do what, permanently: every role against its own personal project, a colleague's and a
 * shared one, every way real authz answers, overseer access on and off (ADR-272). These
 * are the recorded answers of the role table. A changed cell is a changed access rule.
 */
import type { AuthzPermission, OrganizationRole } from "@langwatch/authorization";
import type { AuthzDecision, AuthzPrincipalRef } from "@langwatch/authz-contract";
import { createApiFixture } from "@langwatch/test-harness/api-fixture";
import { Temporal } from "@langwatch/time";
import { afterAll, describe, expect, it } from "vitest";

import { MemoryAuthzChannels } from "../../channels/memory/memory.authz.channels.ts";
import {
  type AuthzMemoryGrantRow,
  AuthzMemoryStore,
} from "../../repositories/memory/authz-memory.store.ts";
import { memoryAuthzRepositoriesOver } from "../../repositories/memory/memory.authz.repositories.ts";
import { PERSONAL_PROJECTS_OVERSEER_FLAG } from "../../services/authz-personal-project-switch.service.ts";
import { AuthzModule, type AuthzSetup } from "../authz.app.ts";

const ORG = "org-1";
const COLLEAGUE = "colleague";
const SHARED_TEAM = "team-shared";
const EPOCH = Temporal.Instant.fromEpochMilliseconds(0);

const PROJECT_PERMISSIONS = [
  "traces:view",
  "analytics:view",
  "project:view",
  "virtualKeys:view",
] as const satisfies readonly AuthzPermission[];
/** Only a grant on the whole organisation confers these, whichever project they are asked about. */
const ORGANISATION_PERMISSIONS = [
  "organization:view",
  "members:view",
  "subscription:manage",
  "governance:view",
] as const satisfies readonly AuthzPermission[];
const PERMISSIONS = [...PROJECT_PERMISSIONS, ...ORGANISATION_PERMISSIONS] as const;
type Permission = (typeof PERMISSIONS)[number];

const COLUMNS = ["own personal project", "colleague's personal project", "shared project"] as const;
type Column = (typeof COLUMNS)[number];

const ALL: readonly Permission[] = PERMISSIONS;
const NONE: readonly Permission[] = [];
const PROJECT: readonly Permission[] = PROJECT_PERMISSIONS;
const MEMBER: readonly Permission[] = ["organization:view", "members:view"];
const BILLING: readonly Permission[] = [...MEMBER, "subscription:manage"];
/** The Lite bag carries no gateway permission, and caps every grant a Lite seat holds. */
const LITE: readonly Permission[] = ["traces:view", "analytics:view", "project:view"];
const LITE_ORGANISATION_WIDE: readonly Permission[] = [...LITE, "members:view"];
/** What stays in a colleague's for whoever holds it, on or off: nothing that opens the project. */
const KEPT: ReadonlySet<Permission> = new Set(["virtualKeys:view", ...ORGANISATION_PERMISSIONS]);

const CUSTOM_ROLES: Record<string, readonly AuthzPermission[]> = {
  reader: PERMISSIONS,
  manager: ["organization:manage", ...PERMISSIONS],
};

type Held = { roleKey: string; at: "ORGANIZATION" | "SHARED_TEAM"; throughGroup?: true };
/** What each place answers by grants alone; the rule then takes away what it closes. */
type Expected = Partial<Record<Column, readonly Permission[]>>;

/** Everyone also holds admin on the team of their own personal project, as its creation grants. */
type PersonRow = {
  name: string;
  seat: OrganizationRole;
  holds: readonly Held[];
  ownerNotRecorded?: true;
  /** Looks inside a colleague's while overseer access is on. */
  isOverseer?: true;
  expected: Expected;
};
type KeyRow = {
  name: string;
  /** The person row whose key this is; left out for a key with no user. */
  keyOf?: string;
  isOverseer?: true;
  holds: readonly Held[];
  expected: Expected;
};

const reach = (
  own: readonly Permission[],
  colleague: readonly Permission[],
  shared: readonly Permission[],
): Expected => ({
  "own personal project": own,
  "colleague's personal project": colleague,
  "shared project": shared,
});

const ADMIN_BY_ROLE = "organisation admin by role";
const CUSTOM_DIRECT = "organisation-wide custom role, direct";

const PEOPLE: readonly PersonRow[] = [
  { name: "owner", seat: "MEMBER", holds: [], expected: reach(PROJECT, NONE, NONE) },
  {
    name: "owner, no owner recorded",
    seat: "MEMBER",
    holds: [],
    ownerNotRecorded: true,
    expected: reach(PROJECT, NONE, NONE),
  },
  {
    name: ADMIN_BY_ROLE,
    seat: "ADMIN",
    isOverseer: true,
    holds: [{ roleKey: "admin", at: "ORGANIZATION" }],
    expected: reach(ALL, ALL, ALL),
  },
  {
    name: "organisation admin seat without its grant",
    seat: "ADMIN",
    holds: [],
    expected: reach(PROJECT, NONE, NONE),
  },
  {
    name: "organisation admin by direct grant",
    seat: "MEMBER",
    isOverseer: true,
    holds: [{ roleKey: "admin", at: "ORGANIZATION" }],
    expected: reach(ALL, ALL, ALL),
  },
  {
    name: "organisation admin by group",
    seat: "MEMBER",
    isOverseer: true,
    holds: [{ roleKey: "admin", at: "ORGANIZATION", throughGroup: true }],
    expected: reach(ALL, ALL, ALL),
  },
  {
    name: "plain member of the shared team",
    seat: "MEMBER",
    holds: [{ roleKey: "member", at: "SHARED_TEAM" }],
    expected: reach(PROJECT, NONE, PROJECT),
  },
  {
    name: "Lite seat, viewer of the shared team",
    seat: "EXTERNAL",
    holds: [{ roleKey: "viewer", at: "SHARED_TEAM" }],
    expected: reach(LITE, NONE, LITE),
  },
  ...(
    [
      ["member", MEMBER],
      ["viewer", MEMBER],
      ["billing", BILLING],
      ["lite-member", NONE],
    ] as const
  ).map(([roleKey, everywhere]): PersonRow => ({
    name: `organisation-wide ${roleKey}`,
    seat: "MEMBER",
    holds: [{ roleKey, at: "ORGANIZATION" }],
    expected: reach([...PROJECT, ...everywhere], everywhere, everywhere),
  })),
  {
    name: CUSTOM_DIRECT,
    seat: "MEMBER",
    holds: [{ roleKey: "custom:reader", at: "ORGANIZATION" }],
    expected: reach(ALL, ALL, ALL),
  },
  {
    name: "organisation-wide custom role, through a group",
    seat: "MEMBER",
    holds: [{ roleKey: "custom:reader", at: "ORGANIZATION", throughGroup: true }],
    expected: reach(ALL, ALL, ALL),
  },
  {
    name: "organisation-wide custom role on a Lite seat",
    seat: "EXTERNAL",
    holds: [{ roleKey: "custom:reader", at: "ORGANIZATION" }],
    expected: reach(LITE_ORGANISATION_WIDE, LITE_ORGANISATION_WIDE, LITE_ORGANISATION_WIDE),
  },
  {
    name: "organisation-wide custom role that manages the organisation",
    seat: "MEMBER",
    isOverseer: true,
    holds: [{ roleKey: "custom:manager", at: "ORGANIZATION" }],
    expected: reach(ALL, ALL, ALL),
  },
  {
    name: "custom role on the shared team",
    seat: "MEMBER",
    holds: [{ roleKey: "custom:reader", at: "SHARED_TEAM" }],
    expected: reach(PROJECT, NONE, PROJECT),
  },
];

const KEYS: readonly KeyRow[] = [
  {
    name: "API key of an organisation admin",
    keyOf: ADMIN_BY_ROLE,
    isOverseer: true,
    holds: [{ roleKey: "admin", at: "ORGANIZATION" }],
    expected: reach(ALL, ALL, ALL),
  },
  {
    name: "API key of a member, both organisation-wide custom role",
    keyOf: CUSTOM_DIRECT,
    holds: [{ roleKey: "custom:reader", at: "ORGANIZATION" }],
    expected: reach(ALL, ALL, ALL),
  },
  {
    name: "API key with no user, organisation-wide custom role",
    holds: [{ roleKey: "custom:reader", at: "ORGANIZATION" }],
    // No user, so no personal project of its own.
    expected: { "colleague's personal project": ALL, "shared project": ALL },
  },
];

type Place = { projectId: string; teamId: string };
const SHARED: Place = { projectId: "project-shared", teamId: SHARED_TEAM };
const personalOf = (userId: string): Place => ({
  projectId: `project-of-${userId}`,
  teamId: `team-of-${userId}`,
});

function seedPlace({
  memory,
  place,
  personal,
  ownerUserId,
}: {
  memory: AuthzMemoryStore;
  place: Place;
  personal: boolean;
  ownerUserId: string | null;
}): void {
  const { projectId, teamId } = place;
  memory.teams.push({
    id: teamId,
    organizationId: ORG,
    name: teamId,
    isPersonal: personal,
    ownerUserId,
  });
  memory.projects.push({
    id: projectId,
    teamId,
    name: projectId,
    isPersonal: personal,
    apiKey: "",
    createdAt: EPOCH,
  });
}

function seedGrant({
  memory,
  ...held
}: { memory: AuthzMemoryStore } & Pick<
  AuthzMemoryGrantRow,
  "principalType" | "principalId" | "roleKey" | "scopeType" | "scopeId"
>): void {
  memory.grants.push({
    id: `grant-${memory.grants.length + 1}`,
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
    occurredAt: EPOCH,
    createdAt: EPOCH,
    revokedAt: null,
    revokedReason: null,
    updatedAt: EPOCH,
    ...held,
  });
}

const scopeOf = ({ at }: Held) =>
  at === "ORGANIZATION"
    ? { scopeType: "ORGANIZATION" as const, scopeId: ORG }
    : { scopeType: "TEAM" as const, scopeId: SHARED_TEAM };

function seedPerson({
  memory,
  userId,
  seat,
  holds,
  ownerNotRecorded,
}: Pick<PersonRow, "seat" | "holds" | "ownerNotRecorded"> & {
  memory: AuthzMemoryStore;
  userId: string;
}): void {
  const own = personalOf(userId);
  memory.memberships.set(memory.membershipKey(ORG, userId), {
    role: seat,
    disabled: false,
    membershipStamp: `stamp-${userId}`,
    pendingSsoGrantId: null,
    createdAt: EPOCH,
  });
  seedPlace({ memory, place: own, personal: true, ownerUserId: ownerNotRecorded ? null : userId });
  seedGrant({
    memory,
    principalType: "USER",
    principalId: userId,
    roleKey: "admin",
    scopeType: "TEAM",
    scopeId: own.teamId,
  });
  for (const held of holds) {
    const groupId = `group-of-${userId}`;
    if (held.throughGroup) {
      memory.groups.push({
        id: groupId,
        name: groupId,
        slug: groupId,
        scimSource: null,
        organizationId: ORG,
      });
      memory.groupMemberships.push({ userId, groupId });
    }
    seedGrant({
      memory,
      principalType: held.throughGroup ? "GROUP" : "USER",
      principalId: held.throughGroup ? groupId : userId,
      roleKey: held.roleKey,
      ...scopeOf(held),
    });
  }
}

function seededMemory(): AuthzMemoryStore {
  const memory = AuthzMemoryStore.create();
  memory.organizations.set(ORG, { name: ORG, createdAt: EPOCH });
  seedPlace({ memory, place: SHARED, personal: false, ownerUserId: null });
  for (const [id, permissions] of Object.entries(CUSTOM_ROLES)) {
    memory.roleHeads.push({
      id,
      organizationId: ORG,
      name: id,
      description: null,
      permissions: [...permissions],
      kind: "custom",
      occurredAt: EPOCH,
      deletedAt: null,
      updatedAt: EPOCH,
    });
  }
  seedPerson({ memory, userId: COLLEAGUE, seat: "MEMBER", holds: [] });
  for (const { name, ...person } of PEOPLE) seedPerson({ memory, userId: name, ...person });
  for (const { name, keyOf, holds } of KEYS) {
    memory.apiKeys.push({
      id: name,
      organizationId: ORG,
      name,
      userId: keyOf ?? null,
      createdByUserId: keyOf ?? null,
      revokedAt: null,
    });
    for (const held of holds) {
      seedGrant({
        memory,
        principalType: "API_KEY",
        principalId: name,
        roleKey: held.roleKey,
        ...scopeOf(held),
      });
    }
  }
  return memory;
}

const STATES = ["on", "off"] as const;
type State = (typeof STATES)[number];

function authzWith(state: State): AuthzModule {
  const channels = MemoryAuthzChannels.create();
  if (state === "on") {
    channels.flags.release({ flag: PERSONAL_PROJECTS_OVERSEER_FLAG, organizationId: ORG });
  }
  return AuthzModule.create({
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
    repositories: memoryAuthzRepositoriesOver({ memory: seededMemory() }),
  });
}
const AUTHZ: Record<State, AuthzModule> = { on: authzWith("on"), off: authzWith("off") };

type Subject = {
  row: string;
  isOverseer: boolean;
  principal: AuthzPrincipalRef;
  places: Partial<Record<Column, Place>>;
};
type Cell = Subject & {
  state: State;
  column: Column;
  place: Place;
  permission: Permission;
  expected: "allowed" | "denied";
};

const SUBJECTS: readonly (Subject & { expects: Expected })[] = [
  ...PEOPLE.map(({ name, expected, isOverseer = false }) => ({
    row: name,
    isOverseer,
    principal: { type: "user" as const, id: name },
    ownedBy: name,
    expects: expected,
  })),
  ...KEYS.map(({ name, keyOf, expected, isOverseer = false }) => ({
    row: name,
    isOverseer,
    principal: { type: "apiKey" as const, id: name },
    ownedBy: keyOf,
    expects: expected,
  })),
].map(({ ownedBy, ...subject }) => ({
  ...subject,
  places: {
    ...(ownedBy ? { "own personal project": personalOf(ownedBy) } : {}),
    "colleague's personal project": personalOf(COLLEAGUE),
    "shared project": SHARED,
  },
}));

const isOpenTo = ({
  state,
  column,
  permission,
  isOverseer,
}: Pick<Cell, "state" | "column" | "permission" | "isOverseer">): boolean =>
  (state === "on" && isOverseer) ||
  column !== "colleague's personal project" ||
  KEPT.has(permission);

const CELLS: readonly Cell[] = STATES.flatMap((state) =>
  SUBJECTS.flatMap(({ expects, ...subject }) =>
    COLUMNS.flatMap((column) => {
      const place = subject.places[column];
      const held = expects[column];
      if (!place || !held) return [];
      return PERMISSIONS.map((permission) => ({
        ...subject,
        state,
        column,
        place,
        permission,
        expected:
          held.includes(permission) && isOpenTo({ ...subject, state, column, permission })
            ? ("allowed" as const)
            : ("denied" as const),
      }));
    }),
  ),
);

const verdict = (allowed: boolean | undefined) => (allowed ? "allowed" : "denied");

/** The grant that answered, or why none did. */
function viaOf({ allowed, matchedBinding, via, denialReason }: AuthzDecision): string {
  if (!allowed) return denialReason ?? "no reason";
  if (!matchedBinding) return via ?? "no grant named";
  const { roleKey, scopeType, viaGroupId } = matchedBinding;
  return `${roleKey} on ${scopeType.toLowerCase()}${viaGroupId ? " through a group" : ""}`;
}

/** One cell asked every way; a batch asks for all of the row's projects at once. */
async function ask({ state, principal, permission, place, places }: Cell) {
  const authz = AUTHZ[state];
  const scope = await authz.getScope({ projectId: place.projectId });
  const decision = await authz.check({ principal, permission, scope });
  const byId = await authz.checkByIds({ principal, permission, projectId: place.projectId });
  const projects = Object.values(places);
  const batch = (asked: { projectId: string; teamId?: string }[]) =>
    authz.canBatchByIds({
      principal,
      permission,
      organizationId: ORG,
      teams: [],
      projects: asked,
    });
  const byProject = await batch(projects.map(({ projectId }) => ({ projectId })));
  const byProjectAndTeam = await batch(projects);

  return {
    via: viaOf(decision),
    answers: {
      single: verdict(decision.allowed),
      byId: verdict(byId.allowed),
      batch: verdict(byProject.projects.get(place.projectId)),
      batchNamingTeams: verdict(byProjectAndTeam.projects.get(place.projectId)),
    },
  };
}

describe("the role and project table", () => {
  const lines: string[] = [];

  afterAll(() => {
    process.stdout.write(
      `\n--- table start ---\n${lines.join("\n")}\n--- table end: ${lines.length} cells ---\n`,
    );
  });

  /** @scenario "PP14d With overseer access on, an overseer is given the views and nothing more" */
  it.each(CELLS)("$state | $row | $column | $permission is $expected", async (cell) => {
    const { answers, via } = await ask(cell);
    const agreed = new Set(Object.values(answers)).size === 1;
    // Recorded before the assertions, so a changed answer is printed as well as failed.
    lines.push(
      [
        `overseer access ${cell.state}`,
        cell.row,
        cell.column,
        cell.permission,
        agreed ? answers.single : `DISAGREE ${JSON.stringify(answers)}`,
        via,
      ].join(" | "),
    );

    expect(agreed, `the ways of asking disagree: ${JSON.stringify(answers)}`).toBe(true);
    expect(answers.single).toBe(cell.expected);
  });
});
