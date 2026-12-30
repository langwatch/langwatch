/**
 * Who reads and who changes what is inside while overseer access is on (ADR-272): the people, the
 * projects and one table of answers. An admin only looks; a direct grant counts with no clear
 * owner.
 */
import type { AuthzPermission } from "@langwatch/authorization";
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

const placeOf = (name: string) => ({ projectId: `project-${name}`, teamId: `team-${name}` });
export const CLEAR = placeOf("clear");
const UNOWNED = placeOf("unowned");
const DISPUTED = placeOf("disputed");
const SHARED = placeOf("shared");

/** Whom each project's own row and its team's row name. */
const OWNERS = [
  { place: CLEAR, project: "olive", team: "olive" },
  { place: UNOWNED, project: null, team: null },
  { place: DISPUTED, project: "olive", team: "otto" },
  { place: SHARED, project: null, team: null },
] as const;
/** The order of a row's marks in the table below. */
export const PLACES = OWNERS.map(({ place }) => place);
export const PERSONAL_PLACES = [CLEAR, UNOWNED, DISPUTED];

const user = (id: string): AuthzPrincipalRef => ({ type: "user", id });
const key = (id: string): AuthzPrincipalRef => ({ type: "apiKey", id });

type Marks = `${"+" | "-"}${"+" | "-"}${"+" | "-"}${"+" | "-"}`;
type Row = { who: string; principal: AuthzPrincipalRef; read: Marks; write: Marks };
export const ASKED = { read: "traces:view", write: "prompts:manage" } as const satisfies Record<
  string,
  AuthzPermission
>;

/** Let in (+) or refused (-): owner clear, no owner, two owners, then the shared project. */
export const ANSWERS: readonly Row[] = [
  { who: "Olive, the owner", principal: user("olive"), read: "+-+-", write: "+-+-" },
  { who: "Otto, whom no record names", principal: user("otto"), read: "-++-", write: "-++-" },
  { who: "an admin by role", principal: user("adam"), read: "++++", write: "---+" },
  { who: "an admin through a group", principal: user("gwen"), read: "++++", write: "---+" },
  { who: "someone given a role on the team", principal: user("tess"), read: "-++-", write: "----" },
  {
    who: "someone given a role on the project",
    principal: user("pip"),
    read: "-++-",
    write: "----",
  },
  {
    who: "a member whose role is organization-wide",
    principal: user("mia"),
    read: "---+",
    write: "---+",
  },
  { who: "Olive's own key", principal: key("key-olive"), read: "+---", write: "+---" },
  { who: "an admin's own key", principal: key("key-adam"), read: "++++", write: "---+" },
  {
    who: "the own key of someone given a role on the team",
    principal: key("key-tess"),
    read: "----",
    write: "----",
  },
  {
    who: "the own key of a member whose role is organization-wide",
    principal: key("key-mia"),
    read: "---+",
    write: "---+",
  },
  {
    who: "a key with no user, granted the organization",
    principal: key("key-service"),
    read: "---+",
    write: "---+",
  },
  {
    who: "a key with no user, granted the shared project",
    principal: key("key-shared"),
    read: "---+",
    write: "---+",
  },
];

type GrantSeed = Pick<
  AuthzMemoryGrantRow,
  "principalType" | "principalId" | "roleKey" | "scopeType" | "scopeId"
>;
const organizationWide = { scopeType: "ORGANIZATION", scopeId: ORG } as const;
const onTeam = (teamId: string) => ({ scopeType: "TEAM", scopeId: teamId }) as const;
const onProject = (projectId: string) => ({ scopeType: "PROJECT", scopeId: projectId }) as const;
const person = (
  principalId: string,
  roleKey: string,
  at: Pick<GrantSeed, "scopeType" | "scopeId">,
): GrantSeed => ({ principalType: "USER", principalId, roleKey, ...at });

const GRANTS: readonly GrantSeed[] = [
  person("olive", "admin", onTeam(CLEAR.teamId)),
  person("olive", "admin", onTeam(DISPUTED.teamId)),
  person("otto", "admin", onTeam(UNOWNED.teamId)),
  person("otto", "admin", onTeam(DISPUTED.teamId)),
  person("adam", "admin", organizationWide),
  person("mia", "custom:editor", organizationWide),
  ...PERSONAL_PLACES.flatMap(({ projectId, teamId }) => [
    person("tess", "viewer", onTeam(teamId)),
    person("pip", "viewer", onProject(projectId)),
  ]),
  { principalType: "GROUP", principalId: "group-admins", roleKey: "admin", ...organizationWide },
  ...["key-olive", "key-adam", "key-tess", "key-mia", "key-service"].map((principalId) => ({
    principalType: "API_KEY" as const,
    principalId,
    roleKey: "admin",
    ...organizationWide,
  })),
  {
    principalType: "API_KEY",
    principalId: "key-shared",
    roleKey: "admin",
    ...onProject(SHARED.projectId),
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
  for (const { place, project, team } of OWNERS) {
    const isPersonal = place !== SHARED;
    const { projectId, teamId } = place;
    memory.teams.push({
      id: teamId,
      organizationId: ORG,
      name: teamId,
      isPersonal,
      ownerUserId: team,
    });
    const row = {
      id: projectId,
      teamId,
      name: projectId,
      isPersonal,
      ownerUserId: project,
      apiKey: "",
      createdAt: at,
    };
    memory.projects.push(row);
  }
  for (const userId of ["olive", "otto", "adam", "gwen", "tess", "pip", "mia"]) {
    memory.memberships.set(memory.membershipKey(ORG, userId), {
      role: userId === "adam" ? "ADMIN" : "MEMBER",
      disabled: false,
      membershipStamp: `stamp-${userId}`,
      pendingSsoGrantId: null,
      createdAt: at,
    });
  }
  memory.roleHeads.push({
    id: "editor",
    organizationId: ORG,
    name: "editor",
    description: null,
    permissions: Object.values(ASKED),
    kind: "custom",
    occurredAt: at,
    deletedAt: null,
    updatedAt: at,
  });
  memory.groups.push({
    id: "group-admins",
    organizationId: ORG,
    name: "Admins",
    slug: "admins",
    scimSource: null,
  });
  memory.groupMemberships.push({ userId: "gwen", groupId: "group-admins" });
  for (const [id, userId] of [
    ["key-olive", "olive"],
    ["key-adam", "adam"],
    ["key-tess", "tess"],
    ["key-mia", "mia"],
    ["key-service", null],
    ["key-shared", null],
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

/** The real module over those rows, with overseer access on, or off. */
export function authzOverPlaces(state: "on" | "off" = "on"): AuthzModule {
  const channels = MemoryAuthzChannels.create();
  if (state === "on") {
    channels.flags.release({ flag: PERSONAL_PROJECTS_OVERSEER_FLAG, organizationId: ORG });
  }
  const config = {
    epochCacheEnabled: false,
    demoProjectId: undefined,
    demoProjectUserId: undefined,
    demoProjectSlug: undefined,
  };
  return AuthzModule.create({
    dependencies: {},
    config,
    resources: { own: () => void 0, ownService: () => void 0 },
    secrets: createApiFixture<AuthzSetup["secrets"]>({}, "AuthzSecrets"),
    channels,
    repositories: memoryAuthzRepositoriesOver({ memory: seededMemory() }),
  });
}
